import { WS_CLOSE } from '@quadro/shared';
import { describe, expect, it } from 'vitest';
import { FakeRealtimeSocket } from '../../test/helpers/fakeRealtimeSocket';
import { hashSessionToken } from '../repositories/sessionRepository';
import { createBoardHub, type BoardHub } from './boardHub';
import { createConnectionRegistry, type Connection } from './connections';
import { createRealtimeNotifier } from './notifier';

function setup(hubOverride?: (hub: BoardHub) => BoardHub) {
  const registry = createConnectionRegistry();
  const realHub = createBoardHub(registry);
  const hub = hubOverride ? hubOverride(realHub) : realHub;
  const logs: unknown[] = [];
  const notifier = createRealtimeNotifier(hub, { warn: (entry) => logs.push(entry) });
  const connect = (userId: number, boardId: number | null, token = `token-${userId}`): Connection => {
    const reservation = registry.reserve({ userId, tokenHash: hashSessionToken(token), ipKey: null });
    if (typeof reservation === 'string') throw new Error(reservation);
    const connection = reservation.open(new FakeRealtimeSocket()) as Connection;
    if (boardId !== null) realHub.subscribe(connection, boardId);
    return connection;
  };
  return { registry, hub: realHub, notifier, connect, logs };
}

const socketOf = (connection: Connection) => connection.socket as FakeRealtimeSocket;

describe('createRealtimeNotifier', () => {
  it('membersChanged avisa cada quadro uma vez só, e só a quem está nele', () => {
    const { notifier, connect } = setup();
    const a = connect(1, 10);
    const b = connect(2, 20);
    const idle = connect(3, null);
    notifier.membersChanged([10, 20, 10]);
    expect(socketOf(a).events()).toEqual([{ t: 'members.changed', boardId: 10 }]);
    expect(socketOf(b).events()).toEqual([{ t: 'members.changed', boardId: 20 }]);
    expect(socketOf(idle).sent).toEqual([]);
  });

  it('memberRemoved fecha com 4003 só as conexões da pessoa naquele quadro, e os outros recebem members.changed', () => {
    const { notifier, connect } = setup();
    const removed = connect(1, 10);
    const removedElsewhere = connect(1, 20, 'token-1-b');
    const stays = connect(2, 10);
    notifier.memberRemoved(10, 1);
    expect(socketOf(removed).closedWith).toBe(WS_CLOSE.REMOVED);
    expect(socketOf(removed).sent).toEqual([]);
    expect(socketOf(removedElsewhere).closedWith).toBeNull();
    expect(socketOf(stays).events()).toEqual([{ t: 'members.changed', boardId: 10 }]);
  });

  it('boardDeleted fecha com 4004 quem está no quadro', () => {
    const { notifier, connect } = setup();
    const a = connect(1, 10);
    const b = connect(2, 10);
    const other = connect(3, 20);
    notifier.boardDeleted(10);
    expect([socketOf(a).closedWith, socketOf(b).closedWith]).toEqual([WS_CLOSE.NO_ACCESS, WS_CLOSE.NO_ACCESS]);
    expect(socketOf(other).closedWith).toBeNull();
  });

  it('sessionEnded recebe o token cru e fecha com 4001 as conexões da sessão, inclusive as que não assinaram nada', () => {
    const { notifier, connect, registry } = setup();
    const subscribed = connect(1, 10, 'sessao-a');
    const idle = connect(1, null, 'sessao-a');
    const otherSession = connect(1, 10, 'sessao-b');
    notifier.sessionEnded('sessao-a');
    expect(socketOf(subscribed).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(socketOf(idle).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(socketOf(otherSession).closedWith).toBeNull();
    expect(registry.size()).toBe(1);
  });

  it('userDisabled fecha com 4001 todas as conexões da pessoa, de todas as sessões', () => {
    const { notifier, connect } = setup();
    const a = connect(1, 10, 'sessao-a');
    const b = connect(1, null, 'sessao-b');
    const other = connect(2, 10);
    notifier.userDisabled(1);
    expect([socketOf(a).closedWith, socketOf(b).closedWith]).toEqual([WS_CLOSE.SESSION_ENDED, WS_CLOSE.SESSION_ENDED]);
    expect(socketOf(other).closedWith).toBeNull();
  });

  it('accountDeleted: 4001 para a pessoa, 4004 nos grupos apagados e members.changed nos que continuam', () => {
    const { notifier, connect } = setup();
    const gone = connect(1, 10);
    const inDeleted = connect(2, 30);
    const inChanged = connect(3, 10);
    const inOther = connect(4, 40);
    notifier.accountDeleted(1, { transferred: [10], deleted: [30], membersChanged: [10, 20] });
    expect(socketOf(gone).closedWith).toBe(WS_CLOSE.SESSION_ENDED);
    expect(socketOf(gone).sent).toEqual([]);
    expect(socketOf(inDeleted).closedWith).toBe(WS_CLOSE.NO_ACCESS);
    expect(socketOf(inChanged).events()).toEqual([{ t: 'members.changed', boardId: 10 }]);
    expect(socketOf(inOther).sent).toEqual([]);
  });

  it('uma falha no hub não sobe: vai para o log só como {ws, kind}, e as outras ações continuam', () => {
    const { notifier, connect, logs } = setup((hub) => ({
      ...hub,
      evictUser: () => {
        throw new TypeError('falha com dado sensível: ana@example.com');
      },
      evictBoard: () => {
        throw 'texto solto';
      },
    }));
    const inChanged = connect(3, 10);
    expect(() => notifier.accountDeleted(1, { transferred: [], deleted: [30], membersChanged: [10] })).not.toThrow();
    expect(() => notifier.userDisabled(1)).not.toThrow();
    expect(() => notifier.boardDeleted(30)).not.toThrow();
    expect(socketOf(inChanged).events()).toEqual([{ t: 'members.changed', boardId: 10 }]);
    expect(logs).toEqual([
      { ws: 'notify', kind: 'TypeError' },
      { ws: 'notify', kind: 'string' },
      { ws: 'notify', kind: 'TypeError' },
      { ws: 'notify', kind: 'string' },
    ]);
    expect(JSON.stringify(logs)).not.toContain('example.com');
  });
});
