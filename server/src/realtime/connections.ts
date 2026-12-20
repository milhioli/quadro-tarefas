/**
 * Registro das conexões de tempo real (Fase 3a, B1 da revisão).
 *
 * A vaga é reservada no upgrade, antes do `handleUpgrade`, e não só quando o
 * socket assina um quadro: assim um socket que nunca manda `sub` também conta
 * nos tetos, é alcançado pela revogação (logout, conta desativada) e é fechado
 * no desligamento. O hub (boardHub.ts) só mapeia quadro → conexões.
 *
 * Cada conexão guarda o `userId` e o sha256 do token (`tokenHash`), nunca o
 * token cru.
 */

/** O que o registro e o hub usam do socket. O `WebSocket` do `ws` atende. */
export interface RealtimeSocket {
  readonly bufferedAmount: number;
  /** Sempre com `binary: false`: o navegador recebe texto (um Buffer sozinho iria como frame binário, um Blob). */
  send(data: Buffer, options: { binary: false }): void;
  ping(): void;
  close(code: number): void;
  terminate(): void;
}

export interface ConnectionIdentity {
  readonly userId: number;
  readonly tokenHash: string;
  /** Chave do IP (`ipRateKey`), só atrás do proxy. No 127.0.0.1 todo mundo tem o mesmo IP. */
  readonly ipKey: string | null;
}

export interface Connection extends ConnectionIdentity {
  readonly id: number;
  readonly socket: RealtimeSocket;
  /** Quadro assinado (null até o primeiro `sub`). Só o hub muda. */
  boardId: number | null;
  /** Pediu o ponteiro e o arraste dos outros no `sub` (o desktop). Só o hub muda. */
  cursors: boolean;
  /**
   * Perdeu um `presence` porque a fila de saída estava cheia: recebe a foto da
   * presença quando a fila esvaziar. Só o hub muda.
   */
  missedPresence: boolean;
  /** Respondeu ao último ping. */
  alive: boolean;
}

export interface ConnectionLimits {
  perSession: number;
  perUser: number;
  /** Só vale atrás do proxy (com `ipKey`). */
  perIp: number;
  total: number;
}

export const DEFAULT_CONNECTION_LIMITS: Readonly<ConnectionLimits> = Object.freeze({
  perSession: 20,
  perUser: 50,
  perIp: 100,
  total: 5000,
});

/** Qual teto barrou a reserva. */
export type ConnectionCap = 'session' | 'user' | 'ip' | 'total';

export interface Reservation {
  /** Ocupa a vaga com o socket aberto. Depois de `release`, derruba o socket e devolve null. */
  open(socket: RealtimeSocket): Connection | null;
  /** Devolve a vaga (o upgrade falhou). Idempotente; sem efeito depois de `open`. */
  release(): void;
}

export interface ConnectionRegistry {
  /** Reserva uma vaga, ou diz qual teto barrou. */
  reserve(identity: ConnectionIdentity): Reservation | ConnectionCap;
  /**
   * A conexão ainda está no registro. Fora dele, ela já está fechando: o `ws`
   * ainda entrega mensagens até o fechamento terminar, e elas são ignoradas
   * (uma conexão fora do registro nunca entra no hub).
   */
  has(connection: Connection): boolean;
  /** Cópia das conexões abertas (pode ser percorrida enquanto se fecha alguma). */
  connections(): Connection[];
  forSession(tokenHash: string): Connection[];
  forUser(userId: number): Connection[];
  /** Tira do registro e fecha com o código. Idempotente. */
  close(connection: Connection, code: number): void;
  /** Tira do registro e derruba o socket na hora, sem frame de fechamento. Idempotente. */
  terminate(connection: Connection): void;
  /** O socket fechou sozinho (evento `close`). Idempotente. */
  remove(connection: Connection): void;
  /** Chamado uma vez por conexão, quando ela sai do registro. */
  onRemove(listener: (connection: Connection) => void): void;
  /** Vagas ocupadas: reservadas + abertas. */
  size(): number;
}

export function createConnectionRegistry(overrides: Partial<ConnectionLimits> = {}): ConnectionRegistry {
  const limits: ConnectionLimits = { ...DEFAULT_CONNECTION_LIMITS, ...overrides };
  const open = new Set<Connection>();
  const bySession = new Map<string, Set<Connection>>();
  const byUser = new Map<number, Set<Connection>>();
  // Contadores das vagas (reservadas ou abertas), por chave.
  const sessionSlots = new Map<string, number>();
  const userSlots = new Map<number, number>();
  const ipSlots = new Map<string, number>();
  let totalSlots = 0;
  let nextId = 1;
  const listeners: Array<(connection: Connection) => void> = [];

  function bump<K>(map: Map<K, number>, key: K, delta: number): void {
    const value = (map.get(key) ?? 0) + delta;
    if (value <= 0) map.delete(key);
    else map.set(key, value);
  }

  function take(identity: ConnectionIdentity): void {
    bump(sessionSlots, identity.tokenHash, 1);
    bump(userSlots, identity.userId, 1);
    if (identity.ipKey !== null) bump(ipSlots, identity.ipKey, 1);
    totalSlots += 1;
  }

  function give(identity: ConnectionIdentity): void {
    bump(sessionSlots, identity.tokenHash, -1);
    bump(userSlots, identity.userId, -1);
    if (identity.ipKey !== null) bump(ipSlots, identity.ipKey, -1);
    totalSlots -= 1;
  }

  function index<K>(map: Map<K, Set<Connection>>, key: K, connection: Connection, add: boolean): void {
    let set = map.get(key);
    if (add) {
      if (!set) map.set(key, (set = new Set()));
      set.add(connection);
    } else if (set) {
      set.delete(connection);
      if (set.size === 0) map.delete(key);
    }
  }

  function remove(connection: Connection): void {
    if (!open.delete(connection)) return;
    index(bySession, connection.tokenHash, connection, false);
    index(byUser, connection.userId, connection, false);
    give(connection);
    for (const listener of listeners) {
      try {
        listener(connection);
      } catch {
        // Um ouvinte com defeito não impede os outros nem a saída do registro.
      }
    }
  }

  return {
    reserve(identity) {
      if (totalSlots >= limits.total) return 'total';
      if ((sessionSlots.get(identity.tokenHash) ?? 0) >= limits.perSession) return 'session';
      if ((userSlots.get(identity.userId) ?? 0) >= limits.perUser) return 'user';
      if (identity.ipKey !== null && (ipSlots.get(identity.ipKey) ?? 0) >= limits.perIp) return 'ip';
      take(identity);
      let state: 'reserved' | 'open' | 'released' = 'reserved';
      return {
        open(socket) {
          if (state !== 'reserved') {
            try {
              socket.terminate();
            } catch {
              // Já estava fechado.
            }
            return null;
          }
          state = 'open';
          const connection: Connection = {
            id: nextId++,
            userId: identity.userId,
            tokenHash: identity.tokenHash,
            ipKey: identity.ipKey,
            socket,
            boardId: null,
            cursors: false,
            missedPresence: false,
            alive: true,
          };
          open.add(connection);
          index(bySession, connection.tokenHash, connection, true);
          index(byUser, connection.userId, connection, true);
          return connection;
        },
        release() {
          if (state !== 'reserved') return;
          state = 'released';
          give(identity);
        },
      };
    },

    has: (connection) => open.has(connection),
    connections: () => [...open],
    forSession: (tokenHash) => [...(bySession.get(tokenHash) ?? [])],
    forUser: (userId) => [...(byUser.get(userId) ?? [])],

    close(connection, code) {
      if (!open.has(connection)) return;
      remove(connection);
      try {
        connection.socket.close(code);
      } catch {
        // O socket já tinha caído: fora do registro, nada mais a fazer.
      }
    },

    terminate(connection) {
      if (!open.has(connection)) return;
      remove(connection);
      try {
        connection.socket.terminate();
      } catch {
        // Idem.
      }
    },

    remove,

    onRemove(listener) {
      listeners.push(listener);
    },

    size: () => totalSlots,
  };
}
