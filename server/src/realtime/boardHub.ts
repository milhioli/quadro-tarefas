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
   * inscritos, ou a conexão já saiu do registro (está fechando).
   */
  subscribe(connection: Connection, boardId: number): boolean;
  unsubscribe(connection: Connection): void;
  /** Manda o evento a todos os inscritos no quadro. */
  publish(boardId: number, event: ServerEvent): void;
  /** Manda o evento a uma conexão só (o `ready`). */
  send(connection: Connection, event: ServerEvent): void;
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
}

/** Os eventos são JSON: vão como frame de texto. */
const TEXT_FRAME = Object.freeze({ binary: false as const });

export const DEFAULT_BOARD_HUB_OPTIONS: Readonly<BoardHubOptions> = Object.freeze({
  maxPerBoard: 200,
  maxBufferedBytes: 1024 * 1024,
});

export function createBoardHub(registry: ConnectionRegistry, overrides: Partial<BoardHubOptions> = {}): BoardHub {
  const options: BoardHubOptions = { ...DEFAULT_BOARD_HUB_OPTIONS, ...overrides };
  const boards = new Map<number, Set<Connection>>();

  function unsubscribe(connection: Connection): void {
    const boardId = connection.boardId;
    if (boardId === null) return;
    connection.boardId = null;
    const set = boards.get(boardId);
    if (!set) return;
    set.delete(connection);
    if (set.size === 0) boards.delete(boardId);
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

  function closeAll(connections: Iterable<Connection>, code: number): void {
    for (const connection of [...connections]) registry.close(connection, code);
  }

  return {
    subscribe(connection, boardId) {
      // Fora do registro, ninguém a tiraria do quadro depois: ela ocuparia a vaga para sempre.
      if (!registry.has(connection)) return false;
      if (connection.boardId === boardId) return true;
      const set = boards.get(boardId);
      if (set && set.size >= options.maxPerBoard) return false;
      unsubscribe(connection);
      const target = set ?? new Set<Connection>();
      if (!set) boards.set(boardId, target);
      target.add(connection);
      connection.boardId = boardId;
      return true;
    },

    unsubscribe,

    publish(boardId, event) {
      const set = boards.get(boardId);
      if (!set || set.size === 0) return;
      // Serializa uma vez: o mesmo Buffer vai a todos (o `ws` não copia Buffer em frame do servidor).
      const data = Buffer.from(JSON.stringify(event));
      for (const connection of [...set]) deliver(connection, data);
    },

    send(connection, event) {
      deliver(connection, Buffer.from(JSON.stringify(event)));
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
