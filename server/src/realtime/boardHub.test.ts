import { WS_CLOSE, type ServerEvent } from '@quadro/shared';
import { describe, expect, it } from 'vitest';
import { FakeRealtimeSocket } from '../../test/helpers/fakeRealtimeSocket';
import { DEFAULT_BOARD_HUB_OPTIONS, createBoardHub, type BoardHubOptions } from './boardHub';
import { createConnectionRegistry, type Connection } from './connections';

function setup(options: Partial<BoardHubOptions> = {}) {
  const registry = createConnectionRegistry();
  const hub = createBoardHub(registry, options);
  let session = 0;
  const connect = (userId: number, tokenHash = `h-${userId}-${++session}`): Connection => {
    const reservation = registry.reserve({ userId, tokenHash, ipKey: null });
    if (typeof reservation === 'string') throw new Error(reservation);
    return reservation.open(new FakeRealtimeSocket()) as Connection;
  };
  return { registry, hub, connect };
}

const socketOf = (connection: Connection) => connection.socket as FakeRealtimeSocket;
const event = (version: number): ServerEvent => ({ t: 'task.deleted', boardId: 1, id: 9, version });

describe('createBoardHub', () => {
  it('as opções padrão são as do plano', () => {
    expect(DEFAULT_BOARD_HUB_OPTIONS).toEqual({ maxPerBoard: 200, maxBufferedBytes: 1024 * 1024 });
  });

  it('publish chega só aos inscritos no quadro, com a mesma instância de Buffer para todos', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    const b = connect(2);
    const other = connect(3);
    const idle = connect(4);
    hub.subscribe(a, 1);
    hub.subscribe(b, 1);
    hub.subscribe(other, 2);

    hub.publish(1, event(5));
    expect(socketOf(a).events()).toEqual([event(5)]);
    expect(socketOf(b).events()).toEqual([event(5)]);
    expect(socketOf(a).sent[0]).toBe(socketOf(b).sent[0]);
    // Frame de texto: o navegador recebe string, e não um Blob.
    expect(socketOf(a).sendOptions).toEqual([{ binary: false }]);
    expect(socketOf(other).sent).toEqual([]);
    expect(socketOf(idle).sent).toEqual([]);
    expect(() => hub.publish(99, event(1))).not.toThrow();
  });

  it('subscribe troca o quadro anterior; assinar o mesmo de novo não muda nada', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    expect(hub.subscribe(a, 1)).toBe(true);
    expect(hub.subscribe(a, 2)).toBe(true);
    expect(a.boardId).toBe(2);
    expect(hub.subscribers(1)).toBe(0);
    expect(hub.subscribers(2)).toBe(1);
    expect(hub.subscribe(a, 2)).toBe(true);
    expect(hub.subscribers(2)).toBe(1);
    hub.unsubscribe(a);
    expect(a.boardId).toBeNull();
    expect(hub.subscribers(2)).toBe(0);
  });

  it('teto de inscritos por quadro: o próximo não entra e continua onde estava', () => {
    const { hub, connect } = setup({ maxPerBoard: 2 });
    const [a, b, c] = [connect(1), connect(2), connect(3)];
    hub.subscribe(a, 1);
    hub.subscribe(b, 1);
    hub.subscribe(c, 2);
    expect(hub.subscribe(c, 1)).toBe(false);
    expect(c.boardId).toBe(2);
    expect(hub.subscribe(a, 1)).toBe(true);
  });

  it('fila de saída acima do limite: o socket é derrubado (terminate) e os outros recebem', () => {
    const { registry, hub, connect } = setup({ maxBufferedBytes: 1000 });
    const slow = connect(1);
    const fast = connect(2);
    hub.subscribe(slow, 1);
    hub.subscribe(fast, 1);
    socketOf(slow).bufferedAmount = 1001;

    hub.publish(1, event(2));
    expect(socketOf(slow).terminated).toBe(true);
    expect(socketOf(slow).closeCalls).toBe(0);
    expect(socketOf(slow).sent).toEqual([]);
    expect(socketOf(fast).events()).toEqual([event(2)]);
    expect(registry.connections()).toEqual([fast]);
    expect(hub.subscribers(1)).toBe(1);
  });

  it('um send que lança derruba só aquele socket', () => {
    const { hub, connect } = setup();
    const broken = connect(1);
    const ok = connect(2);
    hub.subscribe(broken, 1);
    hub.subscribe(ok, 1);
    socketOf(broken).failSend = true;
    expect(() => hub.publish(1, event(3))).not.toThrow();
    expect(socketOf(broken).terminated).toBe(true);
    expect(socketOf(ok).events()).toEqual([event(3)]);
  });

  it('send manda a uma conexão só, com o mesmo corte de fila', () => {
    const { hub, connect } = setup({ maxBufferedBytes: 10 });
    const a = connect(1);
    hub.send(a, { t: 'ready', boardId: 1, version: 4 });
    expect(socketOf(a).events()).toEqual([{ t: 'ready', boardId: 1, version: 4 }]);
    socketOf(a).bufferedAmount = 11;
    hub.send(a, { t: 'ready', boardId: 1, version: 5 });
    expect(socketOf(a).terminated).toBe(true);
  });

  it('a conexão que sai do registro sai do quadro', () => {
    const { registry, hub, connect } = setup();
    const a = connect(1);
    hub.subscribe(a, 1);
    registry.remove(a);
    expect(hub.subscribers(1)).toBe(0);
    hub.publish(1, event(2));
    expect(socketOf(a).sent).toEqual([]);
  });

  it('evict fecha com 4003 só as conexões daquela pessoa naquele quadro', () => {
    const { hub, connect } = setup();
    const anaHere = connect(1);
    const anaElsewhere = connect(1);
    const bia = connect(2);
    hub.subscribe(anaHere, 1);
    hub.subscribe(anaElsewhere, 2);
    hub.subscribe(bia, 1);

    hub.evict(1, 1);
    expect(socketOf(anaHere).closedWith).toBe(WS_CLOSE.REMOVED);
    expect(socketOf(anaElsewhere).closedWith).toBeNull();
    expect(socketOf(bia).closedWith).toBeNull();
    hub.publish(1, event(2));
    expect(socketOf(anaHere).sent).toEqual([]);
    expect(socketOf(bia).events()).toEqual([event(2)]);
    expect(() => hub.evict(99, 1)).not.toThrow();
  });

  it('evictBoard fecha com 4004 todos os inscritos do quadro', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    const b = connect(2);
    const c = connect(3);
    hub.subscribe(a, 1);
    hub.subscribe(b, 1);
    hub.subscribe(c, 2);
    hub.evictBoard(1);
    expect([socketOf(a).closedWith, socketOf(b).closedWith, socketOf(c).closedWith]).toEqual([
      WS_CLOSE.NO_ACCESS,
      WS_CLOSE.NO_ACCESS,
      null,
    ]);
    expect(hub.subscribers(1)).toBe(0);
  });

  it('evictSession fecha com 4001 as conexões da sessão, inclusive as que não assinaram nada', () => {
    const { registry, hub, connect } = setup();
    const subscribed = connect(1, 'h-ana-pc');
    const idle = connect(1, 'h-ana-pc');
    const phone = connect(1, 'h-ana-phone');
    hub.subscribe(subscribed, 1);
    hub.subscribe(phone, 1);

    hub.evictSession('h-ana-pc');
    expect(socketOf(subscribed).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(socketOf(idle).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(socketOf(phone).closedWith).toBeNull();
    expect(registry.connections()).toEqual([phone]);
  });

  it('evictUser fecha com 4001 todas as conexões da pessoa', () => {
    const { registry, hub, connect } = setup();
    const a = connect(1, 'h-1');
    const b = connect(1, 'h-2');
    const other = connect(2);
    hub.subscribe(a, 1);
    hub.evictUser(1);
    expect(socketOf(a).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(socketOf(b).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(registry.connections()).toEqual([other]);
  });

  it('conexão que já saiu do registro não assina nada (B1 da revisão do código)', () => {
    const { registry, hub, connect } = setup();
    const gone = connect(1);
    registry.close(gone, WS_CLOSE.INVALID_MESSAGE);
    expect(hub.subscribe(gone, 1)).toBe(false);
    expect(hub.subscribers(1)).toBe(0);
    expect(gone.boardId).toBeNull();
  });
});
