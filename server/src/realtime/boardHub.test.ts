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
    expect(DEFAULT_BOARD_HUB_OPTIONS).toEqual({
      maxPerBoard: 200,
      maxBufferedBytes: 1024 * 1024,
      maxDroppableBufferedBytes: 64 * 1024,
    });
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

describe('createBoardHub: presença (Fase 3b.1)', () => {
  const online: ServerEvent = { t: 'online', boardId: 1, userIds: [1, 2] };
  const presence: ServerEvent = { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: null, drag: null }] };

  it('o pedido de cursores fica na conexão, e é regravado num sub ao mesmo quadro', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    expect(a.cursors).toBe(false);
    hub.subscribe(a, 1, true);
    expect(a.cursors).toBe(true);
    // O layout mudou para o celular: o mesmo quadro, sem cursores.
    expect(hub.subscribe(a, 1, false)).toBe(true);
    expect(a.cursors).toBe(false);
    hub.subscribe(a, 2);
    expect(a.cursors).toBe(false);
  });

  it('avisa a entrada e a saída da sala uma vez por mudança de fato', () => {
    const { registry, hub, connect } = setup();
    const changes: string[] = [];
    hub.onRoomChange((boardId, connection, change) => changes.push(`${change}:${boardId}:${connection.userId}`));
    const a = connect(1);
    hub.subscribe(a, 1, true);
    hub.subscribe(a, 1, false);
    hub.subscribe(a, 2);
    registry.close(a, WS_CLOSE.GOING_AWAY);
    // O `close` do socket roda o unsubscribe de novo: não vira um segundo aviso.
    hub.unsubscribe(a);
    expect(changes).toEqual(['join:1:1', 'leave:1:1', 'join:2:1', 'leave:2:1']);
  });

  it('um ouvinte da sala que lança não impede a entrada, a saída nem os outros ouvintes', () => {
    const { registry, hub, connect } = setup();
    const seen: string[] = [];
    hub.onRoomChange(() => {
      throw new Error('defeito');
    });
    hub.onRoomChange((_boardId, _connection, change) => seen.push(change));
    const a = connect(1);
    expect(hub.subscribe(a, 1)).toBe(true);
    expect(hub.subscribers(1)).toBe(1);
    registry.close(a, WS_CLOSE.GOING_AWAY);
    expect(hub.subscribers(1)).toBe(0);
    expect(seen).toEqual(['join', 'leave']);
  });

  it('usersIn conta cada pessoa uma vez; hasCursorViewer ignora a própria pessoa e quem não pediu cursores', () => {
    const { hub, connect } = setup();
    const a1 = connect(1);
    const a2 = connect(1);
    const b = connect(2);
    hub.subscribe(a1, 1, true);
    hub.subscribe(a2, 1, true);
    expect(hub.usersIn(1)).toEqual(new Set([1]));
    expect(hub.hasCursorViewer(1, 1)).toBe(false);
    hub.subscribe(b, 1, false);
    expect(hub.usersIn(1)).toEqual(new Set([1, 2]));
    expect(hub.hasCursorViewer(1, 1)).toBe(false);
    expect(hub.hasCursorViewer(1, 2)).toBe(true);
    hub.subscribe(b, 1, true);
    expect(hub.hasCursorViewer(1, 1)).toBe(true);
    expect(hub.usersIn(9)).toEqual(new Set());
    expect(hub.hasCursorViewer(9, 1)).toBe(false);
  });

  it("publish com only: 'cursors' vai só a quem pediu, com o mesmo Buffer", () => {
    const { hub, connect } = setup();
    const desk = connect(1);
    const phone = connect(2);
    const other = connect(3);
    hub.subscribe(desk, 1, true);
    hub.subscribe(phone, 1, false);
    hub.subscribe(other, 1, true);
    expect(hub.publish(1, presence, { only: 'cursors' })).toBe(0);
    expect(socketOf(desk).sent).toHaveLength(1);
    expect(socketOf(phone).sent).toHaveLength(0);
    expect(socketOf(desk).sent[0]).toBe(socketOf(other).sent[0]);
    // Sem opções, vai a todos.
    hub.publish(1, online);
    expect(socketOf(phone).events()).toEqual([online]);
  });

  it('droppable: fila acima de 64 KiB pula o evento sem derrubar o socket e marca a foto pendente (O1)', () => {
    const { registry, hub, connect } = setup();
    const slow = connect(1);
    const ok = connect(2);
    hub.subscribe(slow, 1, true);
    hub.subscribe(ok, 1, true);
    socketOf(slow).bufferedAmount = 64 * 1024 + 1;
    expect(hub.publish(1, presence, { only: 'cursors', droppable: true })).toBe(1);
    expect(socketOf(slow).sent).toHaveLength(0);
    expect(socketOf(slow).terminated).toBe(false);
    expect(slow.missedPresence).toBe(true);
    expect(registry.has(slow)).toBe(true);
    expect(socketOf(ok).sent).toHaveLength(1);
    // No limite exato, ainda recebe.
    socketOf(slow).bufferedAmount = 64 * 1024;
    expect(hub.publish(1, presence, { droppable: true })).toBe(0);
    expect(socketOf(slow).sent).toHaveLength(1);
    // Um evento que não pode ser pulado segue a regra de sempre (o corte de 1 MiB).
    socketOf(slow).bufferedAmount = 1024 * 1024 + 1;
    hub.publish(1, online);
    expect(socketOf(slow).terminated).toBe(true);
  });

  it('resync manda a foto só a quem perdeu e já tem a fila livre, e só monta o evento se precisar', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    const b = connect(2);
    const c = connect(3);
    for (const connection of [a, b, c]) hub.subscribe(connection, 1, true);
    let builds = 0;
    const build = (): ServerEvent => {
      builds += 1;
      return presence;
    };
    expect(hub.resync(1, build)).toBe(false);
    expect(builds).toBe(0);

    socketOf(a).bufferedAmount = 100_000;
    socketOf(b).bufferedAmount = 100_000;
    hub.publish(1, presence, { droppable: true });
    expect([a.missedPresence, b.missedPresence, c.missedPresence]).toEqual([true, true, false]);
    socketOf(a).bufferedAmount = 0;
    // `b` continua cheio: ainda falta alguém.
    expect(hub.resync(1, build)).toBe(true);
    expect(builds).toBe(1);
    expect(socketOf(a).events()).toEqual([presence]);
    expect(socketOf(b).sent).toHaveLength(0);
    expect(socketOf(c).sent).toHaveLength(1);
    expect(a.missedPresence).toBe(false);

    socketOf(b).bufferedAmount = 0;
    expect(hub.resync(1, build)).toBe(false);
    expect(socketOf(b).events()).toEqual([presence]);
    expect(hub.resync(9, build)).toBe(false);
  });

  it('quem deixa de pedir cursores no mesmo quadro não recebe a foto pendente (O1 da revisão do código)', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    const b = connect(2);
    hub.subscribe(a, 1, true);
    hub.subscribe(b, 1, true);
    socketOf(a).bufferedAmount = 100_000;
    socketOf(b).bufferedAmount = 100_000;
    hub.publish(1, presence, { droppable: true });
    expect([a.missedPresence, b.missedPresence]).toEqual([true, true]);
    // `a` virou celular no mesmo quadro: a marca sai no sub.
    hub.subscribe(a, 1, false);
    expect(a.missedPresence).toBe(false);
    // `b` perde o pedido sem passar pelo subscribe: o resync também não manda.
    b.cursors = false;
    socketOf(a).bufferedAmount = 0;
    socketOf(b).bufferedAmount = 0;
    expect(hub.resync(1, () => presence)).toBe(false);
    expect(socketOf(a).sent).toHaveLength(0);
    expect(socketOf(b).sent).toHaveLength(0);
    expect(b.missedPresence).toBe(false);
  });

  it('sair do quadro zera a marca de foto pendente', () => {
    const { hub, connect } = setup();
    const a = connect(1);
    hub.subscribe(a, 1, true);
    socketOf(a).bufferedAmount = 100_000;
    hub.publish(1, presence, { droppable: true });
    expect(a.missedPresence).toBe(true);
    hub.subscribe(a, 2, true);
    expect(a.missedPresence).toBe(false);
  });
});
