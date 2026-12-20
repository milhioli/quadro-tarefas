import {
  PRESENCE_MAX_USERS,
  roundFraction,
  type CursorPoint,
  type DragState,
  type PresenceUser,
  type ServerEvent,
} from '@quadro/shared';
import type { BoardHub } from './boardHub';
import type { Connection } from './connections';

/**
 * Presença (Fase 3b.1): quem está com o quadro aberto e, no desktop, o ponteiro
 * e o arraste de cada pessoa. Efêmera: só na memória, nunca no banco nem no log.
 *
 * - A identidade vem só da conexão (o `userId` da sessão). O que sai daqui é
 *   reconstruído campo a campo, nunca o objeto que o cliente mandou.
 * - Na tela, uma presença por pessoa. Aqui, cada campo guarda a conexão que o
 *   escreveu (R2): quando ela sai, o campo volta a null, sem fantasma congelado.
 * - O envio junta tudo (coalescência): no máximo um frame a cada `flushMs`, só
 *   com quem mudou, serializado uma vez para todos os destinatários.
 * - Só é marcado para envio o que alguém desenha (R6): o ponteiro de uma pessoa
 *   só vale o frame se outra pessoa da sala pediu os cursores. O estado é
 *   guardado mesmo assim, para a foto de quem entrar depois.
 * - Entrar e sair da sala só marca o quadro (R1). O `online` sai no envio, e só
 *   se o conjunto de pessoas mudou: uma remoção que fecha 50 sockets gera no
 *   máximo um `online`, para quem ficou.
 */

export interface PresencePatch {
  cursor?: CursorPoint | null;
  drag?: DragState | null;
}

export interface PresenceStats {
  /** Quadros com estado na memória. */
  rooms: number;
  /** Pessoas com estado, somando os quadros. */
  users: number;
  /** Quadros esperando o próximo envio. */
  pending: number;
}

export interface PresenceService {
  /** Grava o ponteiro ou o arraste da conexão no quadro que ela assina. */
  update(connection: Connection, patch: PresencePatch): void;
  /** A foto para quem acabou de assinar: o `online` e, se pediu os cursores, o `presence`. */
  sendSnapshot(connection: Connection): void;
  /** Manda o que estiver pendente. Com `flushMs` 0, só quem chama (os testes) manda. */
  flush(): void;
  /** Para o timer (desligamento). */
  close(): void;
  stats(): PresenceStats;
}

/**
 * Quem perdeu um `presence` com a fila cheia ganha a foto quando a fila
 * esvazia. Sem nenhuma outra mudança na sala, a nova tentativa espera isto,
 * e não os 50 ms do envio: um leitor lento não mantém um timer a 20 Hz (O2 da
 * revisão do código).
 */
export const DEFAULT_PRESENCE_RESYNC_MS = 1000;

export interface PresenceOptions {
  /** Intervalo do envio. 0 = sem timer. */
  flushMs: number;
  /** Espera da nova tentativa da foto, sem outra mudança na sala (padrão: 1 s). Só com o timer. */
  resyncMs?: number;
  /** Erro no envio: vai para o log, só com o tipo. */
  onError(error: unknown): void;
}

export const DEFAULT_PRESENCE_FLUSH_MS = 50;

interface UserState {
  cursor: CursorPoint | null;
  /** Id da conexão que escreveu o `cursor`. */
  cursorWriter: number | null;
  drag: DragState | null;
  dragWriter: number | null;
}

interface Room {
  users: Map<number, UserState>;
  /** Pessoas cujo estado mudou desde o último envio. */
  changed: Set<number>;
  /** Alguém entrou ou saiu: o `online` é recalculado no envio. */
  roster: boolean;
  /** O último `online` mandado à sala (os ids em ordem, como texto) e quantas pessoas tinha. */
  lastOnline: string;
  lastOnlineSize: number;
  /** Alguém perdeu um `presence` com a fila cheia: recebe a foto quando ela esvaziar. */
  resync: boolean;
}

function sameCursor(a: CursorPoint | null, b: CursorPoint | null): boolean {
  if (a === null || b === null) return a === b;
  return a.day === b.day && a.slot === b.slot && a.fx === b.fx && a.fy === b.fy;
}

function sameDrag(a: DragState | null, b: DragState | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.taskId !== b.taskId) return false;
  if (a.over === null || b.over === null) return a.over === b.over;
  return a.over.day === b.over.day && a.over.slot === b.over.slot;
}

/** Cópia campo a campo: nada do objeto que veio do cliente sai daqui. */
function copyCursor(cursor: CursorPoint | null): CursorPoint | null {
  if (cursor === null) return null;
  return { day: cursor.day, slot: cursor.slot, fx: roundFraction(cursor.fx), fy: roundFraction(cursor.fy) };
}

function copyDrag(drag: DragState | null): DragState | null {
  if (drag === null) return null;
  return { taskId: drag.taskId, over: drag.over === null ? null : { day: drag.over.day, slot: drag.over.slot } };
}

function toWire(userId: number, state: UserState | undefined): PresenceUser {
  return { userId, cursor: state?.cursor ?? null, drag: state?.drag ?? null };
}

function sortedIds(users: Set<number>): number[] {
  return [...users].sort((a, b) => a - b);
}

export function createPresence(hub: BoardHub, options: PresenceOptions): PresenceService {
  const rooms = new Map<number, Room>();
  /** Quadros com algo a mandar no próximo envio. */
  const pending = new Set<number>();
  /** Quadros que só esperam a fila de alguém esvaziar para mandar a foto (O2). */
  const waiting = new Set<number>();
  let timer: NodeJS.Timeout | null = null;
  let resyncTimer: NodeJS.Timeout | null = null;
  let closed = false;
  const resyncMs = options.resyncMs ?? DEFAULT_PRESENCE_RESYNC_MS;

  function roomFor(boardId: number): Room {
    let room = rooms.get(boardId);
    if (!room) {
      room = { users: new Map(), changed: new Set(), roster: false, lastOnline: '', lastOnlineSize: 0, resync: false };
      rooms.set(boardId, room);
    }
    return room;
  }

  function schedule(boardId: number): void {
    pending.add(boardId);
    if (closed || options.flushMs <= 0 || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      const boardIds = [...pending];
      pending.clear();
      // Esses quadros tentam a foto agora: não precisam da espera longa.
      for (const boardId of boardIds) waiting.delete(boardId);
      flushBoards(boardIds);
    }, options.flushMs);
    timer.unref();
  }

  /** Só falta a foto de quem estava com a fila cheia: tenta de novo daqui a `resyncMs`. */
  function waitResync(boardId: number): void {
    waiting.add(boardId);
    if (closed || options.flushMs <= 0 || resyncTimer !== null) return;
    resyncTimer = setTimeout(() => {
      resyncTimer = null;
      const boardIds = [...waiting];
      waiting.clear();
      flushBoards(boardIds);
    }, resyncMs);
    resyncTimer.unref();
  }

  /** Marca a pessoa para o próximo envio, se alguém além dela desenha o ponteiro (R6). */
  function markChanged(boardId: number, room: Room, userId: number): void {
    if (!hub.hasCursorViewer(boardId, userId)) return;
    room.changed.add(userId);
    schedule(boardId);
  }

  /** O estado de quem está na sala, inclusive os nulls: a foto corrige quem perdeu um `null`. */
  function snapshotUsers(room: Room, present: Set<number>): PresenceUser[] {
    const users: PresenceUser[] = [];
    for (const [userId, state] of room.users) {
      if (users.length >= PRESENCE_MAX_USERS) break;
      if (present.has(userId)) users.push(toWire(userId, state));
    }
    return users;
  }

  function onRoomChange(boardId: number, connection: Connection, change: 'join' | 'leave'): void {
    const room = change === 'join' ? roomFor(boardId) : rooms.get(boardId);
    if (!room) return;
    room.roster = true;
    if (change === 'leave') {
      const state = room.users.get(connection.userId);
      if (state) {
        let changed = false;
        if (state.cursorWriter === connection.id) {
          changed ||= state.cursor !== null;
          state.cursor = null;
          state.cursorWriter = null;
        }
        if (state.dragWriter === connection.id) {
          changed ||= state.drag !== null;
          state.drag = null;
          state.dragWriter = null;
        }
        if (changed) markChanged(boardId, room, connection.userId);
      }
    }
    schedule(boardId);
  }

  hub.onRoomChange(onRoomChange);

  function flushRoom(boardId: number, room: Room): void {
    const present = hub.usersIn(boardId);
    if (room.roster) {
      room.roster = false;
      const ids = sortedIds(present);
      const key = ids.join(',');
      if (key !== room.lastOnline) {
        // Uma sala de uma pessoa só (o quadro pessoal, as abas dela) não precisa saber de si mesma.
        if (ids.length > 1 || room.lastOnlineSize > 1) {
          hub.publish(boardId, { t: 'online', boardId, userIds: ids.slice(0, PRESENCE_MAX_USERS) });
        }
        room.lastOnline = key;
        room.lastOnlineSize = ids.length;
      }
    }
    if (room.resync) {
      room.resync = hub.resync(boardId, () => ({ t: 'presence', boardId, users: snapshotUsers(room, present) }));
    }
    if (room.changed.size > 0) {
      const ids: number[] = [];
      for (const userId of room.changed) {
        if (ids.length >= PRESENCE_MAX_USERS) break;
        ids.push(userId);
      }
      for (const userId of ids) room.changed.delete(userId);
      const event: ServerEvent = {
        t: 'presence',
        boardId,
        users: ids.map((userId) => toWire(userId, present.has(userId) ? room.users.get(userId) : undefined)),
      };
      if (hub.publish(boardId, event, { only: 'cursors', droppable: true }) > 0) room.resync = true;
    }
    // Quem saiu da sala (e já levou o seu null) sai da memória (R5).
    for (const userId of [...room.users.keys()]) {
      if (!present.has(userId) && !room.changed.has(userId)) room.users.delete(userId);
    }
    if (present.size === 0) {
      rooms.delete(boardId);
      return;
    }
    if (room.changed.size > 0) schedule(boardId);
    else if (room.resync) waitResync(boardId);
  }

  function flushBoards(boardIds: readonly number[]): void {
    for (const boardId of boardIds) {
      const room = rooms.get(boardId);
      if (!room) continue;
      try {
        flushRoom(boardId, room);
      } catch (error) {
        // Um quadro com defeito não impede os outros nem o próximo envio.
        options.onError(error);
      }
    }
  }

  /** Manda tudo o que está pendente agora, inclusive as fotos que esperavam (os testes chamam). */
  function flush(): void {
    if (timer !== null) clearTimeout(timer);
    if (resyncTimer !== null) clearTimeout(resyncTimer);
    timer = null;
    resyncTimer = null;
    const boardIds = [...new Set([...pending, ...waiting])];
    pending.clear();
    waiting.clear();
    flushBoards(boardIds);
  }

  return {
    update(connection, patch) {
      const boardId = connection.boardId;
      if (boardId === null) return;
      const room = roomFor(boardId);
      let state = room.users.get(connection.userId);
      if (!state) {
        state = { cursor: null, cursorWriter: null, drag: null, dragWriter: null };
        room.users.set(connection.userId, state);
      }
      let changed = false;
      if (patch.cursor !== undefined) {
        const cursor = copyCursor(patch.cursor);
        changed ||= !sameCursor(state.cursor, cursor);
        state.cursor = cursor;
        state.cursorWriter = cursor === null ? null : connection.id;
      }
      if (patch.drag !== undefined) {
        const drag = copyDrag(patch.drag);
        changed ||= !sameDrag(state.drag, drag);
        state.drag = drag;
        state.dragWriter = drag === null ? null : connection.id;
      }
      if (changed) markChanged(boardId, room, connection.userId);
    },

    sendSnapshot(connection) {
      const boardId = connection.boardId;
      if (boardId === null) return;
      const present = hub.usersIn(boardId);
      hub.send(connection, { t: 'online', boardId, userIds: sortedIds(present).slice(0, PRESENCE_MAX_USERS) });
      if (!connection.cursors) return;
      const room = rooms.get(boardId);
      const users = room ? snapshotUsers(room, present).filter((user) => user.cursor !== null || user.drag !== null) : [];
      if (users.length > 0) hub.send(connection, { t: 'presence', boardId, users });
    },

    flush,

    close() {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      if (resyncTimer !== null) clearTimeout(resyncTimer);
      timer = null;
      resyncTimer = null;
    },

    stats() {
      let users = 0;
      for (const room of rooms.values()) users += room.users.size;
      return { rooms: rooms.size, users, pending: new Set([...pending, ...waiting]).size };
    },
  };
}
