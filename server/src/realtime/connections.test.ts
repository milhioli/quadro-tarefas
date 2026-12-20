import { describe, expect, it } from 'vitest';
import { FakeRealtimeSocket } from '../../test/helpers/fakeRealtimeSocket';
import {
  DEFAULT_CONNECTION_LIMITS,
  createConnectionRegistry,
  type Connection,
  type ConnectionIdentity,
  type ConnectionRegistry,
  type Reservation,
} from './connections';

const ana: ConnectionIdentity = { userId: 1, tokenHash: 'h-ana-1', ipKey: null };
const anaPhone: ConnectionIdentity = { userId: 1, tokenHash: 'h-ana-2', ipKey: null };
const bia: ConnectionIdentity = { userId: 2, tokenHash: 'h-bia-1', ipKey: null };

function reserve(registry: ConnectionRegistry, identity: ConnectionIdentity): Reservation {
  const result = registry.reserve(identity);
  if (typeof result === 'string') throw new Error(`teto inesperado: ${result}`);
  return result;
}

function connect(registry: ConnectionRegistry, identity: ConnectionIdentity): Connection {
  const connection = reserve(registry, identity).open(new FakeRealtimeSocket());
  if (!connection) throw new Error('vaga não abriu');
  return connection;
}

describe('createConnectionRegistry', () => {
  it('has: verdadeiro só enquanto a conexão está no registro (close, terminate e remove a tiram)', () => {
    const registry = createConnectionRegistry();
    const closed = connect(registry, ana);
    const terminated = connect(registry, anaPhone);
    const removed = connect(registry, bia);
    expect([closed, terminated, removed].every((c) => registry.has(c))).toBe(true);
    registry.close(closed, 4400);
    registry.terminate(terminated);
    registry.remove(removed);
    expect([closed, terminated, removed].some((c) => registry.has(c))).toBe(false);
  });

  it('os tetos padrão são os do plano', () => {
    expect(DEFAULT_CONNECTION_LIMITS).toEqual({ perSession: 20, perUser: 50, perIp: 100, total: 5000 });
  });

  it('abre a conexão com a identidade, sem quadro, viva, e a acha por sessão e por pessoa', () => {
    const registry = createConnectionRegistry();
    const a = connect(registry, ana);
    const b = connect(registry, anaPhone);
    const c = connect(registry, bia);
    expect(a).toMatchObject({
      userId: 1,
      tokenHash: 'h-ana-1',
      ipKey: null,
      boardId: null,
      cursors: false,
      missedPresence: false,
      alive: true,
    });
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect(registry.forSession('h-ana-1')).toEqual([a]);
    expect(registry.forUser(1)).toEqual([a, b]);
    expect(registry.connections()).toEqual([a, b, c]);
    expect(registry.size()).toBe(3);
  });

  it('a vaga reservada já conta: um socket que ainda não assinou nada ocupa o teto', () => {
    const registry = createConnectionRegistry({ perSession: 2 });
    reserve(registry, ana);
    connect(registry, ana);
    expect(registry.reserve(ana)).toBe('session');
    expect(registry.size()).toBe(2);
  });

  it('teto por pessoa soma as sessões dela', () => {
    const registry = createConnectionRegistry({ perUser: 3 });
    connect(registry, ana);
    connect(registry, ana);
    connect(registry, anaPhone);
    expect(registry.reserve(anaPhone)).toBe('user');
    expect(typeof registry.reserve(bia)).toBe('object');
  });

  it('teto por IP só vale com ipKey (atrás do proxy)', () => {
    const registry = createConnectionRegistry({ perIp: 1 });
    connect(registry, { ...ana, ipKey: '1.2.3.4' });
    expect(registry.reserve({ ...bia, ipKey: '1.2.3.4' })).toBe('ip');
    expect(typeof registry.reserve({ ...bia, ipKey: '5.6.7.8' })).toBe('object');
    expect(typeof registry.reserve(bia)).toBe('object');
  });

  it('teto total', () => {
    const registry = createConnectionRegistry({ total: 2 });
    connect(registry, ana);
    reserve(registry, bia);
    expect(registry.reserve(anaPhone)).toBe('total');
  });

  it('release devolve a vaga uma vez só, e não faz nada depois de open', () => {
    const registry = createConnectionRegistry({ perSession: 1 });
    const reservation = reserve(registry, ana);
    reservation.release();
    reservation.release();
    expect(registry.size()).toBe(0);
    const opened = reserve(registry, ana);
    const connection = opened.open(new FakeRealtimeSocket());
    opened.release();
    expect(registry.size()).toBe(1);
    expect(registry.connections()).toEqual([connection]);
  });

  it('open depois de release derruba o socket e não ocupa vaga', () => {
    const registry = createConnectionRegistry();
    const reservation = reserve(registry, ana);
    reservation.release();
    const socket = new FakeRealtimeSocket();
    expect(reservation.open(socket)).toBeNull();
    expect(socket.terminated).toBe(true);
    expect(registry.size()).toBe(0);
  });

  it('close tira do registro antes de fechar, uma vez só, e avisa os ouvintes', () => {
    const registry = createConnectionRegistry();
    const removed: number[] = [];
    registry.onRemove((connection) => {
      removed.push(connection.id);
      // Quando o ouvinte roda, a conexão já saiu do registro.
      expect(registry.connections()).not.toContain(connection);
    });
    const connection = connect(registry, ana);
    const socket = connection.socket as FakeRealtimeSocket;
    registry.close(connection, 4001);
    registry.close(connection, 4003);
    registry.remove(connection);
    expect(socket.closedWith).toBe(4001);
    expect(socket.closeCalls).toBe(1);
    expect(removed).toEqual([connection.id]);
    expect(registry.size()).toBe(0);
    expect(registry.forSession('h-ana-1')).toEqual([]);
    expect(registry.forUser(1)).toEqual([]);
  });

  it('terminate derruba sem frame de fechamento e devolve a vaga', () => {
    const registry = createConnectionRegistry({ perSession: 1 });
    const connection = connect(registry, ana);
    registry.terminate(connection);
    registry.terminate(connection);
    expect((connection.socket as FakeRealtimeSocket).terminated).toBe(true);
    expect((connection.socket as FakeRealtimeSocket).closeCalls).toBe(0);
    expect(typeof registry.reserve(ana)).toBe('object');
  });

  it('remove (o socket fechou sozinho) é idempotente e zera os contadores', () => {
    const registry = createConnectionRegistry({ perSession: 1, perUser: 1, perIp: 1, total: 1 });
    const connection = connect(registry, { ...ana, ipKey: '1.2.3.4' });
    registry.remove(connection);
    registry.remove(connection);
    expect(registry.size()).toBe(0);
    expect(typeof registry.reserve({ ...ana, ipKey: '1.2.3.4' })).toBe('object');
  });

  it('um close que lança ainda tira do registro; um ouvinte com defeito não impede os outros', () => {
    const registry = createConnectionRegistry();
    const calls: string[] = [];
    registry.onRemove(() => {
      throw new Error('defeito');
    });
    registry.onRemove(() => calls.push('segundo'));
    const connection = connect(registry, ana);
    (connection.socket as FakeRealtimeSocket).failClose = true;
    expect(() => registry.close(connection, 4001)).not.toThrow();
    expect(registry.size()).toBe(0);
    expect(calls).toEqual(['segundo']);
  });
});
