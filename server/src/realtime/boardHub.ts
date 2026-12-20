import { WS_CLOSE, type ServerEvent } from '@quadro/shared';
import type { Connection, ConnectionRegistry } from './connections';

/**
 * Quadro → conexões inscritas, em memória (Fase 3a). As conexões em si (tetos,
 * revogação por sessão ou por pessoa, desligamento) ficam no registro.
 *
 * Se um dia houver mais de um processo, só esta implementação muda (por
 * exemplo, para um LISTEN/NOTIFY); as rotas e o repositório só veem `publish`.
 */
export interface BoardHub {
  /**
   * Assina um quadro, trocando o anterior. false = o quadro chegou ao teto de
   * inscritos, ou a conexão já saiu do registro (está fechando). `cursors`
   * (o ponteiro e o arraste dos outros) é gravado mesmo quando o quadro é o mesmo.
   */
  subscribe(connection: Connection, boardId: number, cursors?: boolean): boolean;
  unsubscribe(connection: Connection): void;
  /**
   * Manda o evento aos inscritos no quadro e devolve quantos ficaram sem ele
   * (só com `droppable`). Os eventos de tarefa vão sem opções.
   */
  publish(boardId: number, event: ServerEvent, options?: PublishOptions): number;
  /** Manda o evento a uma conexão só (o `ready` e a foto da presença). */
  send(connection: Connection, event: ServerEvent): void;
  /**
   * Manda a foto da presença a quem perdeu um `presence` e já tem a fila livre.
   * `build` só roda se alguém precisar. Devolve true se ainda falta alguém.
   */
  resync(boardId: number, build: () => ServerEvent): boolean;
  /** Avisa quando uma conexão entra num quadro ou sai dele (uma vez por mudança de fato). */
  onRoomChange(listener: RoomChangeListener): void;
  /** As pessoas com o quadro aberto (com ao menos uma conexão inscrita). */
  usersIn(boardId: number): Set<number>;
  /** Alguém além de `userId` desenha o ponteiro dos outros neste quadro. */
  hasCursorViewer(boardId: number, exceptUserId: number): boolean;
  /** A pessoa saiu ou foi removida do quadro: fecha com 4003. */
  evict(boardId: number, userId: number): void;
  /** O quadro deixou de existir: fecha com 4004. */
  evictBoard(boardId: number): void;
  /** A sessão acabou (logout, troca de sessão): fecha com 4001, inclusive quem ainda não assinou nada. */
  evictSession(tokenHash: string): void;
  /** A conta foi desativada ou apagada: fecha com 4001 todas as conexões dela. */
  evictUser(userId: number): void;
  /** Quantos estão inscritos no quadro. */
  subscribers(boardId: number): number;
}

export interface BoardHubOptions {
  /** Teto de inscritos por quadro. */
  maxPerBoard: number;
  /**
   * Acima disso na fila de saída, o socket é derrubado (B2 da revisão): um
   * cliente que não lê não pode prender a memória do processo. O cliente
   * reconecta, refaz o GET e converge.
   */
  maxBufferedBytes: number;
  /**
   * Acima disso na fila, um evento `droppable` (o `presence`) é pulado, sem
   * derrubar o socket (O1 da revisão da 3b.1). A foto vem quando a fila esvaziar.
   */
  maxDroppableBufferedBytes: number;
}

export interface PublishOptions {
  /** Só para quem pediu os cursores no `sub`. */
  only?: 'cursors';
  /** Pode ser pulado para quem está com a fila cheia. */
  droppable?: boolean;
}

export type RoomChangeListener = (boardId: number, connection: Connection, change: 'join' | 'leave') => void;

/** Os eventos são JSON: vão como frame de texto. */
const TEXT_FRAME = Object.freeze({ binary: false as const });

export const DEFAULT_BOARD_HUB_OPTIONS: Readonly<BoardHubOptions> = Object.freeze({
  maxPerBoard: 200,
  maxBufferedBytes: 1024 * 1024,
  maxDroppableBufferedBytes: 64 * 1024,
});

export function createBoardHub(registry: ConnectionRegistry, overrides: Partial<BoardHubOptions> = {}): BoardHub {
  const options: BoardHubOptions = { ...DEFAULT_BOARD_HUB_OPTIONS, ...overrides };
  const boards = new Map<number, Set<Connection>>();
  const roomListeners: RoomChangeListener[] = [];

  function roomChanged(boardId: number, connection: Connection, change: 'join' | 'leave'): void {
    for (const listener of roomListeners) {
      try {
        listener(boardId, connection, change);
      } catch {
        // A presença não pode impedir a entrada nem a saída do quadro.
      }
    }
  }

  function unsubscribe(connection: Connection): void {
    const boardId = connection.boardId;
    if (boardId === null) return;
    connection.boardId = null;
    connection.missedPresence = false;
    const set = boards.get(boardId);
    if (!set) return;
    set.delete(connection);
    if (set.size === 0) boards.delete(boardId);
    roomChanged(boardId, connection, 'leave');
  }

  // Saiu do registro (fechou, caiu, foi derrubada): sai do quadro também.
  registry.onRemove(unsubscribe);

  /**
   * Um envio. `terminate` e não `close`: o frame de fechamento entraria atrás
   * da mesma fila cheia. Um `send` que lança derruba só aquele socket.
   */
  function deliver(connection: Connection, data: Buffer): void {
    if (connection.socket.bufferedAmount > options.maxBufferedBytes) {
      registry.terminate(connection);
      return;
    }
    try {
      connection.socket.send(data, TEXT_FRAME);
    } catch {
      registry.terminate(connection);
    }
  }

  /** Serializa só na primeira vez que alguém precisa. */
  function lazyBuffer(build: () => ServerEvent): () => Buffer {
    let data: Buffer | null = null;
    return () => (data ??= Buffer.from(JSON.stringify(build())));
  }

  function closeAll(connections: Iterable<Connection>, code: number): void {
    for (const connection of [...connections]) registry.close(connection, code);
  }

  return {
    subscribe(connection, boardId, cursors = false) {
      // Fora do registro, ninguém a tiraria do quadro depois: ela ocuparia a vaga para sempre.
      if (!registry.has(connection)) return false;
      if (connection.boardId === boardId) {
        // O mesmo quadro (o layout mudou entre desktop e celular): só o pedido de cursores muda.
        connection.cursors = cursors;
        // Quem deixou de desenhar os cursores não espera mais a foto (O1 da revisão do código).
        if (!cursors) connection.missedPresence = false;
        return true;
      }
      const set = boards.get(boardId);
      if (set && set.size >= options.maxPerBoard) return false;
      unsubscribe(connection);
      const target = set ?? new Set<Connection>();
      if (!set) boards.set(boardId, target);
      target.add(connection);
      connection.boardId = boardId;
      connection.cursors = cursors;
      roomChanged(boardId, connection, 'join');
      return true;
    },

    unsubscribe,

    publish(boardId, event, publishOptions = {}) {
      const set = boards.get(boardId);
      if (!set || set.size === 0) return 0;
      // Serializa uma vez: o mesmo Buffer vai a todos (o `ws` não copia Buffer em frame do servidor).
      const data = Buffer.from(JSON.stringify(event));
      let dropped = 0;
      for (const connection of [...set]) {
        if (publishOptions.only === 'cursors' && !connection.cursors) continue;
        if (publishOptions.droppable && connection.socket.bufferedAmount > options.maxDroppableBufferedBytes) {
          connection.missedPresence = true;
          dropped += 1;
          continue;
        }
        deliver(connection, data);
      }
      return dropped;
    },

    send(connection, event) {
      deliver(connection, Buffer.from(JSON.stringify(event)));
    },

    resync(boardId, build) {
      const set = boards.get(boardId);
      if (!set) return false;
      const data = lazyBuffer(build);
      let pending = false;
      for (const connection of [...set]) {
        if (!connection.missedPresence) continue;
        if (!connection.cursors) {
          connection.missedPresence = false;
          continue;
        }
        if (connection.socket.bufferedAmount > options.maxDroppableBufferedBytes) {
          pending = true;
          continue;
        }
        connection.missedPresence = false;
        deliver(connection, data());
      }
      return pending;
    },

    onRoomChange(listener) {
      roomListeners.push(listener);
    },

    usersIn(boardId) {
      const users = new Set<number>();
      for (const connection of boards.get(boardId) ?? []) users.add(connection.userId);
      return users;
    },

    hasCursorViewer(boardId, exceptUserId) {
      for (const connection of boards.get(boardId) ?? []) {
        if (connection.cursors && connection.userId !== exceptUserId) return true;
      }
      return false;
    },

    evict(boardId, userId) {
      const set = boards.get(boardId);
      if (!set) return;
      closeAll(
        [...set].filter((connection) => connection.userId === userId),
        WS_CLOSE.REMOVED,
      );
    },

    evictBoard(boardId) {
      const set = boards.get(boardId);
      if (!set) return;
      closeAll(set, WS_CLOSE.NO_ACCESS);
      boards.delete(boardId);
    },

    evictSession(tokenHash) {
      closeAll(registry.forSession(tokenHash), WS_CLOSE.SESSION_ENDED);
    },

    evictUser(userId) {
      closeAll(registry.forUser(userId), WS_CLOSE.SESSION_ENDED);
    },

    subscribers: (boardId) => boards.get(boardId)?.size ?? 0,
  };
}
