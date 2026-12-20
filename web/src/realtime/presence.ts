import type { CursorPoint, DragState, PresenceEvent, PresenceMessage } from '@quadro/shared';

/**
 * A presença do quadro aberto no cliente (Fase 3b.1), sem React.
 *
 * - O store guarda quem mais está no quadro (`online`) e, no desktop, o
 *   ponteiro e o arraste de cada pessoa (`peers`). Nunca a própria pessoa.
 *   Fica fora do estado do React: um cursor andando redesenha só quem lê o
 *   store (a camada dos cursores), nunca o App, o quadro nem as consultas.
 * - O emissor é o único caminho do ponteiro e do arraste para o socket (B1 da
 *   revisão): no máximo uma mensagem a cada 66 ms, somando os dois, com o
 *   último valor de cada um garantido no fim da janela.
 */

export interface PresencePeer {
  userId: number;
  cursor: CursorPoint | null;
  drag: DragState | null;
}

const NO_ONLINE: readonly number[] = Object.freeze([]);
const NO_PEERS: readonly PresencePeer[] = Object.freeze([]);

export interface PresenceStore {
  /** As outras pessoas com o quadro aberto, em ordem de id. A mesma lista enquanto não muda. */
  getOnline(): readonly number[];
  /** O ponteiro e o arraste de cada outra pessoa que tem algum dos dois. A mesma lista enquanto não muda. */
  getPeers(): readonly PresencePeer[];
  subscribe(listener: () => void): () => void;
}

export interface WritablePresenceStore extends PresenceStore {
  apply(event: PresenceEvent): void;
  /** Esquece tudo (a conexão não está aberta: R8 da revisão). */
  reset(): void;
  /**
   * Esquece os ponteiros e os arrastes, mas não quem está online. Vai a cada
   * `ready`: a foto que vem logo depois é a verdade, e um `null` perdido
   * enquanto o layout não pedia cursores não deixa fantasma (O3 da revisão do código).
   */
  clearPeers(): void;
}

/**
 * O toque nunca manda presença: só o mouse, o trackpad e a caneta (R1 da
 * revisão do código). Vale para o `pointermove` e para o evento que começou
 * um arraste do dnd-kit.
 */
export function isTouch(event: Event | null | undefined): boolean {
  if (!event) return false;
  if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) return true;
  return typeof PointerEvent !== 'undefined' && event instanceof PointerEvent && event.pointerType === 'touch';
}

function samePoint(a: CursorPoint | null, b: CursorPoint | null): boolean {
  if (a === null || b === null) return a === b;
  return a.day === b.day && a.slot === b.slot && a.fx === b.fx && a.fy === b.fy;
}

function sameDrag(a: DragState | null, b: DragState | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.taskId !== b.taskId) return false;
  if (a.over === null || b.over === null) return a.over === b.over;
  return a.over.day === b.over.day && a.over.slot === b.over.slot;
}

/** `selfId` é lido a cada evento: a própria pessoa nunca entra no store. */
export function createPresenceStore(selfId: () => number | null): WritablePresenceStore {
  let online: readonly number[] = NO_ONLINE;
  const peers = new Map<number, PresencePeer>();
  let peerList: readonly PresencePeer[] = NO_PEERS;
  const listeners = new Set<() => void>();

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  function rebuildPeers(): void {
    peerList = peers.size === 0 ? NO_PEERS : [...peers.values()].sort((a, b) => a.userId - b.userId);
  }

  return {
    getOnline: () => online,
    getPeers: () => peerList,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    apply(event) {
      const self = selfId();
      if (event.t === 'online') {
        const next = [...new Set(event.userIds)].filter((id) => id !== self).sort((a, b) => a - b);
        let changed = next.length !== online.length || next.some((id, i) => id !== online[i]);
        if (changed) online = next.length === 0 ? NO_ONLINE : Object.freeze(next);
        // Quem saiu do online leva junto o ponteiro e o arraste.
        const present = new Set(next);
        let peersChanged = false;
        for (const userId of [...peers.keys()]) {
          if (!present.has(userId)) {
            peers.delete(userId);
            peersChanged = true;
          }
        }
        if (peersChanged) rebuildPeers();
        changed ||= peersChanged;
        if (changed) emit();
        return;
      }
      const present = new Set(online);
      let changed = false;
      for (const user of event.users) {
        // O próprio eco e quem não está no online (O6) são ignorados.
        if (user.userId === self || !present.has(user.userId)) continue;
        const old = peers.get(user.userId);
        if (user.cursor === null && user.drag === null) {
          if (old) {
            peers.delete(user.userId);
            changed = true;
          }
          continue;
        }
        if (old && samePoint(old.cursor, user.cursor) && sameDrag(old.drag, user.drag)) continue;
        peers.set(user.userId, { userId: user.userId, cursor: user.cursor, drag: user.drag });
        changed = true;
      }
      if (changed) {
        rebuildPeers();
        emit();
      }
    },

    reset() {
      if (online === NO_ONLINE && peers.size === 0) return;
      online = NO_ONLINE;
      peers.clear();
      peerList = NO_PEERS;
      emit();
    },

    clearPeers() {
      if (peers.size === 0) return;
      peers.clear();
      peerList = NO_PEERS;
      emit();
    },
  };
}

/** Intervalo mínimo entre duas mensagens de presença (cerca de 15 por segundo). */
export const PRESENCE_SEND_INTERVAL_MS = 66;

export interface PresenceEmitter {
  /** Onde está o ponteiro (`null` = saiu do quadro). Ignorado durante o próprio arraste. */
  cursor(at: CursorPoint | null): void;
  /** O arraste em andamento (`null` = terminou). */
  drag(drag: DragState | null): void;
  /** A conexão caiu ou trocou: o servidor esqueceu o que tinha de nós. */
  reset(): void;
  dispose(): void;
}

export interface PresenceEmitterOptions {
  /** Manda pelo socket. false = não mandou (a conexão não está pronta). */
  send(message: PresenceMessage): boolean;
  /** Tem outra pessoa no quadro. Sem ninguém, nada sai (salvo apagar o que já foi). */
  hasAudience(): boolean;
  now?(): number;
}

export function createPresenceEmitter(options: PresenceEmitterOptions): PresenceEmitter {
  const now = options.now ?? (() => performance.now());
  // O último valor que o servidor tem de nós (null = nada).
  let sentCursor: CursorPoint | null = null;
  let sentDrag: DragState | null = null;
  // O que espera a próxima janela (undefined = nada).
  let pendingCursor: CursorPoint | null | undefined;
  let pendingDrag: DragState | null | undefined;
  let dragging = false;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function transmit(message: PresenceMessage): void {
    if (!options.send(message)) return;
    lastSentAt = now();
    if (message.t === 'cursor') sentCursor = message.at;
    else sentDrag = message.drag;
  }

  /** Manda um pendente: o arraste antes do ponteiro. */
  function sendOne(): void {
    if (pendingDrag !== undefined) {
      const drag = pendingDrag;
      pendingDrag = undefined;
      if (!sameDrag(drag, sentDrag)) transmit({ t: 'drag', drag });
      return;
    }
    if (pendingCursor !== undefined) {
      const at = pendingCursor;
      pendingCursor = undefined;
      if (!samePoint(at, sentCursor)) transmit({ t: 'cursor', at });
    }
  }

  const hasPending = () => pendingCursor !== undefined || pendingDrag !== undefined;

  function schedule(): void {
    if (disposed || timer !== null || !hasPending()) return;
    const wait = lastSentAt + PRESENCE_SEND_INTERVAL_MS - now();
    if (wait <= 0) {
      sendOne();
      // O que sobrou (o ponteiro depois do arraste) vai na janela seguinte.
      if (hasPending()) schedule();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      schedule();
    }, wait);
  }

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  return {
    cursor(at) {
      if (disposed || (dragging && at !== null)) return;
      if (at === null) {
        // O fim sai na hora (e conta no intervalo), se o servidor tem algo nosso.
        pendingCursor = undefined;
        if (sentCursor !== null) transmit({ t: 'cursor', at: null });
        return;
      }
      // Sem outra pessoa no quadro, nada sai.
      if (!options.hasAudience()) {
        pendingCursor = undefined;
        return;
      }
      pendingCursor = at;
      schedule();
    },

    drag(drag) {
      if (disposed) return;
      dragging = drag !== null;
      if (drag === null) {
        pendingDrag = undefined;
        if (sentDrag !== null) transmit({ t: 'drag', drag: null });
        return;
      }
      // Durante o próprio arraste, o fantasma faz o papel do ponteiro: o ponteiro
      // que o servidor tem de nós sai, na janela seguinte à do arraste.
      pendingCursor = sentCursor === null ? undefined : null;
      pendingDrag = options.hasAudience() ? drag : undefined;
      schedule();
    },

    reset() {
      sentCursor = null;
      sentDrag = null;
      pendingCursor = undefined;
      pendingDrag = undefined;
      lastSentAt = Number.NEGATIVE_INFINITY;
      clearTimer();
    },

    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
