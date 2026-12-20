import { WS_CLOSE, type CursorPoint, type DragState, type ServerEvent } from '@quadro/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeRealtimeSocket } from '../../test/helpers/fakeRealtimeSocket';
import { createBoardHub, type BoardHubOptions } from './boardHub';
import { createConnectionRegistry, type Connection } from './connections';
import { DEFAULT_PRESENCE_FLUSH_MS, DEFAULT_PRESENCE_RESYNC_MS, createPresence } from './presence';

function setup(hubOptions: Partial<BoardHubOptions> = {}, flushMs = 0) {
  const registry = createConnectionRegistry({ perUser: 500, perSession: 500, total: 5000 });
  const hub = createBoardHub(registry, hubOptions);
  const errors: unknown[] = [];
  const presence = createPresence(hub, { flushMs, onError: (error) => errors.push(error) });
  let session = 0;
  const connect = (userId: number): Connection => {
    const reservation = registry.reserve({ userId, tokenHash: `h-${userId}-${++session}`, ipKey: null });
    if (typeof reservation === 'string') throw new Error(reservation);
    return reservation.open(new FakeRealtimeSocket()) as Connection;
  };
  /** Conecta e assina, como o `sub` do wsServer (sem a foto). */
  const join = (userId: number, boardId: number, cursors = true): Connection => {
    const connection = connect(userId);
    hub.subscribe(connection, boardId, cursors);
    return connection;
  };
  return { registry, hub, presence, errors, connect, join };
}

const socketOf = (connection: Connection) => connection.socket as FakeRealtimeSocket;
const received = (connection: Connection) => socketOf(connection).events() as ServerEvent[];
const ofType = <T extends ServerEvent['t']>(connection: Connection, t: T) =>
  received(connection).filter((event): event is Extract<ServerEvent, { t: T }> => event.t === t);
/** Esquece o que já chegou (as fotos e o `online` da entrada). */
const drain = (...connections: Connection[]) => {
  for (const connection of connections) socketOf(connection).sent.length = 0;
};
const at = (day: number, slot: number, fx = 0.5, fy = 0.5): CursorPoint => ({ day, slot, fx, fy });

afterEach(() => {
  vi.useRealTimers();
});

describe('createPresence', () => {
  it('o envio padrão é a cada 50 ms', () => {
    expect(DEFAULT_PRESENCE_FLUSH_MS).toBe(50);
  });

  it('junta: 10 cursores viram 1 frame com o último valor, e o mesmo Buffer vai a todos', () => {
    const { presence, join } = setup();
    const a = join(1, 1);
    const b = join(2, 1);
    const c = join(3, 1);
    presence.flush();
    drain(a, b, c);
    for (let i = 0; i < 10; i++) presence.update(a, { cursor: at(1, i) });
    presence.flush();
    expect(received(b)).toEqual([
      { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: at(1, 9), drag: null }] },
    ]);
    expect(socketOf(b).sent[0]).toBe(socketOf(c).sent[0]);
    // Quem mandou também recebe (o cliente descarta o próprio userId).
    expect(socketOf(a).sent[0]).toBe(socketOf(b).sent[0]);
    // Nada mudou: o envio seguinte não manda nada.
    presence.flush();
    expect(socketOf(b).sent).toHaveLength(1);
  });

  it('reconstrói o estado com o userId da conexão e arredonda a posição, sem copiar campo a mais', () => {
    const { presence, join } = setup();
    const a = join(1, 1);
    const b = join(2, 1);
    presence.flush();
    drain(b);
    const forged = { day: 1, slot: 2, fx: 0.123456, fy: 0.999, userId: 99, name: 'Outra' } as CursorPoint;
    const forgedDrag = { taskId: 7, over: { day: 3, slot: 4, extra: true }, userId: 99 } as unknown as DragState;
    presence.update(a, { cursor: forged, drag: forgedDrag });
    presence.flush();
    expect(received(b)).toEqual([
      {
        t: 'presence',
        boardId: 1,
        users: [{ userId: 1, cursor: { day: 1, slot: 2, fx: 0.12, fy: 1 }, drag: { taskId: 7, over: { day: 3, slot: 4 } } }],
      },
    ]);
  });

  it('o mesmo valor de novo não marca envio', () => {
    const { presence, join } = setup();
    const a = join(1, 1);
    const b = join(2, 1);
    presence.update(a, { cursor: at(0, 0), drag: { taskId: 3, over: null } });
    presence.flush();
    drain(b);
    presence.update(a, { cursor: at(0, 0), drag: { taskId: 3, over: null } });
    presence.flush();
    expect(received(b)).toEqual([]);
  });

  it('o quadro pessoal com 3 abas não publica nada (R6)', () => {
    const { registry, presence, join } = setup();
    const tabs = [join(1, 1), join(1, 1), join(1, 1)];
    for (const [i, tab] of tabs.entries()) {
      presence.update(tab, { cursor: at(0, i) });
      presence.update(tab, { drag: { taskId: 5, over: { day: 0, slot: i } } });
    }
    presence.flush();
    registry.close(tabs[2] as Connection, WS_CLOSE.GOING_AWAY);
    presence.flush();
    for (const tab of tabs) expect(socketOf(tab).sent).toEqual([]);
  });

  it('sem outra pessoa pedindo os cursores, o ponteiro não é publicado, mas fica para a foto (R6)', () => {
    const { presence, join } = setup();
    const desk = join(1, 1, true);
    const phone = join(2, 1, false);
    presence.flush();
    drain(desk, phone);
    presence.update(desk, { cursor: at(2, 3) });
    presence.flush();
    expect(received(phone)).toEqual([]);
    expect(received(desk)).toEqual([]);

    // Quem entra depois recebe o estado atual na foto.
    const late = join(3, 1, true);
    presence.sendSnapshot(late);
    expect(received(late)).toEqual([
      { t: 'online', boardId: 1, userIds: [1, 2, 3] },
      { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: at(2, 3), drag: null }] },
    ]);
  });

  it('quem não pediu cursores recebe o online e nunca o presence', () => {
    const { presence, join } = setup();
    const a = join(1, 1);
    const b = join(2, 1);
    const phone = join(3, 1, false);
    presence.flush();
    expect(ofType(phone, 'online')).toEqual([{ t: 'online', boardId: 1, userIds: [1, 2, 3] }]);
    presence.update(a, { cursor: at(0, 0) });
    presence.update(b, { drag: { taskId: 4, over: null } });
    presence.flush();
    expect(ofType(phone, 'presence')).toEqual([]);
    expect(ofType(a, 'presence')).toHaveLength(1);
    presence.sendSnapshot(phone);
    expect(ofType(phone, 'presence')).toEqual([]);
  });

  it('online: duas abas contam uma vez, e a pessoa sai só quando fecha a última', () => {
    const { registry, presence, join } = setup();
    const a1 = join(1, 1);
    const a2 = join(1, 1);
    const b = join(2, 1);
    presence.flush();
    expect(ofType(b, 'online')).toEqual([{ t: 'online', boardId: 1, userIds: [1, 2] }]);
    drain(b);
    registry.close(a1, WS_CLOSE.GOING_AWAY);
    presence.flush();
    expect(received(b)).toEqual([]);
    registry.close(a2, WS_CLOSE.GOING_AWAY);
    presence.flush();
    expect(received(b)).toEqual([{ t: 'online', boardId: 1, userIds: [2] }]);
  });

  it('uma sala de uma pessoa só não recebe online; ao chegar a segunda, as duas recebem', () => {
    const { presence, join } = setup();
    const a = join(1, 1);
    presence.flush();
    expect(received(a)).toEqual([]);
    const b = join(2, 1);
    presence.flush();
    expect(received(a)).toEqual([{ t: 'online', boardId: 1, userIds: [1, 2] }]);
    expect(received(b)).toEqual([{ t: 'online', boardId: 1, userIds: [1, 2] }]);
  });

  it('a aba que cai leva o que ela escreveu, e a pessoa continua online pela outra (R2)', () => {
    const { registry, presence, join } = setup();
    const tab1 = join(1, 1);
    const tab2 = join(1, 1);
    const b = join(2, 1);
    presence.update(tab2, { cursor: at(4, 4) });
    presence.update(tab1, { drag: { taskId: 8, over: { day: 1, slot: 1 } } });
    presence.flush();
    drain(b);
    registry.terminate(tab1);
    presence.flush();
    expect(received(b)).toEqual([
      { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: at(4, 4), drag: null }] },
    ]);
    presence.sendSnapshot(b);
    expect(ofType(b, 'online').at(-1)).toEqual({ t: 'online', boardId: 1, userIds: [1, 2] });
  });

  it('a aba que cai sem ter escrito nada não muda a presença', () => {
    const { registry, presence, join } = setup();
    const tab1 = join(1, 1);
    const tab2 = join(1, 1);
    const b = join(2, 1);
    presence.update(tab2, { cursor: at(4, 4) });
    presence.flush();
    drain(b);
    registry.close(tab1, WS_CLOSE.GOING_AWAY);
    presence.flush();
    expect(received(b)).toEqual([]);
  });

  it('a foto vai depois do online, sem quem já saiu e sem presence vazio', () => {
    const { registry, presence, join } = setup();
    const a = join(1, 1);
    const gone = join(3, 1);
    presence.update(a, { drag: { taskId: 2, over: { day: 5, slot: 0 } } });
    presence.update(gone, { cursor: at(0, 0) });
    registry.close(gone, WS_CLOSE.GOING_AWAY);
    const b = join(2, 1);
    presence.sendSnapshot(b);
    expect(received(b)).toEqual([
      { t: 'online', boardId: 1, userIds: [1, 2] },
      { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: null, drag: { taskId: 2, over: { day: 5, slot: 0 } } }] },
    ]);

    const fresh = setup();
    const alone = fresh.join(1, 4);
    fresh.presence.sendSnapshot(alone);
    expect(received(alone)).toEqual([{ t: 'online', boardId: 4, userIds: [1] }]);
    // Sem quadro assinado, não há foto.
    const idle = fresh.connect(5);
    fresh.presence.sendSnapshot(idle);
    expect(socketOf(idle).sent).toEqual([]);
  });

  it('removida do grupo: nenhum frame chega às conexões dela depois da remoção (R1)', () => {
    const { hub, presence, join } = setup();
    const a = join(1, 1);
    const b1 = join(2, 1);
    const b2 = join(2, 1);
    presence.update(b1, { cursor: at(1, 1) });
    presence.flush();
    const before = [socketOf(b1).sent.length, socketOf(b2).sent.length];
    hub.evict(1, 2);
    presence.update(a, { cursor: at(2, 2) });
    presence.flush();
    expect([socketOf(b1).sent.length, socketOf(b2).sent.length]).toEqual(before);
    expect(socketOf(b1).closedWith).toBe(WS_CLOSE.REMOVED);
    expect(ofType(a, 'online').at(-1)).toEqual({ t: 'online', boardId: 1, userIds: [1] });
  });

  it('apagar o quadro com 50 inscritos de 10 pessoas não gera nenhum frame (R1)', () => {
    const { hub, presence, join } = setup();
    const connections: Connection[] = [];
    for (let i = 0; i < 50; i++) connections.push(join(1 + (i % 10), 1));
    presence.update(connections[0] as Connection, { cursor: at(0, 0) });
    presence.flush();
    for (const connection of connections) drain(connection);
    hub.evictBoard(1);
    presence.flush();
    for (const connection of connections) expect(socketOf(connection).sent).toEqual([]);
    expect(presence.stats()).toEqual({ rooms: 0, users: 0, pending: 0 });
  });

  it('quando todos saem, a memória volta a zero (R5)', () => {
    const { registry, presence, join } = setup();
    const a = join(1, 1);
    const b = join(2, 1);
    const c = join(3, 2);
    presence.update(a, { cursor: at(0, 0) });
    presence.update(b, { drag: { taskId: 1, over: null } });
    presence.update(c, { cursor: at(1, 1) });
    presence.flush();
    expect(presence.stats()).toMatchObject({ rooms: 2, users: 3 });
    registry.close(a, WS_CLOSE.GOING_AWAY);
    presence.flush();
    expect(presence.stats()).toEqual({ rooms: 2, users: 2, pending: 0 });
    for (const connection of [b, c]) registry.close(connection, WS_CLOSE.GOING_AWAY);
    presence.flush();
    expect(presence.stats()).toEqual({ rooms: 0, users: 0, pending: 0 });
  });

  it('um publish que lança dentro do envio vai para o log, e o envio seguinte roda (R5)', () => {
    const { hub, presence, errors, join } = setup();
    const a = join(1, 1);
    const b = join(2, 1);
    presence.flush();
    drain(b);
    const original = hub.publish;
    hub.publish = () => {
      throw new Error('defeito');
    };
    presence.update(a, { cursor: at(0, 0) });
    expect(() => presence.flush()).not.toThrow();
    expect(errors).toHaveLength(1);
    hub.publish = original;
    presence.update(a, { cursor: at(0, 1) });
    presence.flush();
    expect(ofType(b, 'presence').at(-1)).toEqual({
      t: 'presence',
      boardId: 1,
      users: [{ userId: 1, cursor: at(0, 1), drag: null }],
    });
  });

  it('um frame leva no máximo 200 pessoas; o resto vai no envio seguinte', () => {
    const { presence, join } = setup({ maxPerBoard: 300 });
    const people = Array.from({ length: 201 }, (_, i) => join(i + 1, 1));
    presence.flush();
    for (const person of people) drain(person);
    for (const person of people) presence.update(person, { cursor: at(0, 0) });
    const viewer = people[0] as Connection;
    presence.flush();
    expect(ofType(viewer, 'presence').map((event) => event.users.length)).toEqual([200]);
    expect(presence.stats().pending).toBe(1);
    presence.flush();
    expect(ofType(viewer, 'presence').map((event) => event.users.length)).toEqual([200, 1]);
  });

  it('fila cheia pula o presence; a foto chega quando a fila esvazia (O1)', () => {
    const { presence, join } = setup();
    const a = join(1, 1);
    const slow = join(2, 1);
    presence.flush();
    drain(a, slow);
    socketOf(slow).bufferedAmount = 100_000;
    presence.update(a, { drag: { taskId: 3, over: { day: 0, slot: 0 } } });
    presence.flush();
    presence.update(a, { drag: null });
    presence.flush();
    expect(received(slow)).toEqual([]);
    expect(socketOf(slow).terminated).toBe(false);
    expect(presence.stats().pending).toBe(1);
    // Ainda cheia: continua esperando.
    presence.flush();
    expect(received(slow)).toEqual([]);
    socketOf(slow).bufferedAmount = 0;
    presence.flush();
    // A foto leva também os nulls: o `drag: null` perdido chega.
    expect(received(slow)).toEqual([{ t: 'presence', boardId: 1, users: [{ userId: 1, cursor: null, drag: null }] }]);
    expect(ofType(a, 'presence')).toHaveLength(2);
    expect(presence.stats().pending).toBe(0);
  });

  it('com o leitor sempre cheio, a foto é tentada no máximo 1 vez por segundo, sem timer a 20 Hz (O2)', () => {
    vi.useFakeTimers();
    expect(DEFAULT_PRESENCE_RESYNC_MS).toBe(1000);
    const { hub, presence, join } = setup({}, DEFAULT_PRESENCE_FLUSH_MS);
    const a = join(1, 1);
    const slow = join(2, 1);
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS);
    drain(a, slow);
    const resync = vi.spyOn(hub, 'resync');
    socketOf(slow).bufferedAmount = 100_000;
    presence.update(a, { drag: { taskId: 3, over: { day: 0, slot: 0 } } });
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS);
    expect(slow.missedPresence).toBe(true);
    // 2 s parados com a fila cheia: 2 tentativas, e não 40.
    vi.advanceTimersByTime(2 * DEFAULT_PRESENCE_RESYNC_MS);
    expect(resync).toHaveBeenCalledTimes(2);
    expect(received(slow)).toEqual([]);
    // A fila esvazia: a foto chega na tentativa seguinte, e nenhum timer fica armado.
    socketOf(slow).bufferedAmount = 0;
    vi.advanceTimersByTime(DEFAULT_PRESENCE_RESYNC_MS);
    expect(received(slow)).toEqual([
      { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: null, drag: { taskId: 3, over: { day: 0, slot: 0 } } }] },
    ]);
    expect(presence.stats().pending).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uma mudança na sala tenta a foto pendente no envio de 50 ms, sem esperar 1 s', () => {
    vi.useFakeTimers();
    const { presence, join } = setup({}, DEFAULT_PRESENCE_FLUSH_MS);
    const a = join(1, 1);
    const slow = join(2, 1);
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS);
    drain(a, slow);
    socketOf(slow).bufferedAmount = 100_000;
    presence.update(a, { cursor: at(0, 0) });
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS);
    socketOf(slow).bufferedAmount = 0;
    presence.update(a, { cursor: at(0, 1) });
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS);
    // A foto e o envio novo chegam juntos, antes de 1 s.
    expect(ofType(slow, 'presence').length).toBeGreaterThanOrEqual(1);
    expect(ofType(slow, 'presence').at(-1)).toEqual({
      t: 'presence',
      boardId: 1,
      users: [{ userId: 1, cursor: at(0, 1), drag: null }],
    });
    presence.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('com o timer, junta no intervalo e manda sozinho; close para o timer', () => {
    vi.useFakeTimers();
    const { presence, join } = setup({}, DEFAULT_PRESENCE_FLUSH_MS);
    const a = join(1, 1);
    const b = join(2, 1);
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS);
    expect(ofType(b, 'online')).toHaveLength(1);
    for (let i = 0; i < 5; i++) presence.update(a, { cursor: at(0, i) });
    vi.advanceTimersByTime(DEFAULT_PRESENCE_FLUSH_MS - 1);
    expect(ofType(b, 'presence')).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(ofType(b, 'presence')).toEqual([
      { t: 'presence', boardId: 1, users: [{ userId: 1, cursor: at(0, 4), drag: null }] },
    ]);
    presence.update(a, { cursor: at(1, 1) });
    presence.close();
    vi.advanceTimersByTime(10 * DEFAULT_PRESENCE_FLUSH_MS);
    expect(ofType(b, 'presence')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('update sem quadro assinado não guarda nada', () => {
    const { presence, connect } = setup();
    const idle = connect(1);
    presence.update(idle, { cursor: at(0, 0) });
    expect(presence.stats()).toEqual({ rooms: 0, users: 0, pending: 0 });
  });
});
