import { describe, expect, it } from 'vitest';
import { DAY_COUNT } from './days';
import {
  BOARD_VERSION_HEADER,
  PRESENCE_MAX_USERS,
  WS_CLOSE,
  WS_MAX_CLIENT_MESSAGE_BYTES,
  WS_PATH,
  clientMessageSchema,
  cursorPointSchema,
  dragStateSchema,
  parseBoardVersion,
  parseClientMessage,
  parseServerEvent,
  positionChangeSchema,
  roundFraction,
  serverEventSchema,
  taskSchema,
} from './events';
import { emptyDoc } from './richDoc';
import { TITLE_MAX_LENGTH, type Task } from './schemas';
import { SLOT_COUNT } from './slots';

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 7,
    title: 'Academia',
    color: 'azul',
    content: emptyDoc(),
    day: 1,
    slot: 4,
    span: 2,
    deckOrder: null,
    boardId: 3,
    createdAt: '2026-11-13T12:00:00.000Z',
    updatedAt: '2026-11-13T12:00:00.000Z',
    ...overrides,
  };
}

describe('constantes do tempo real', () => {
  it('fixa o caminho, o header e o tamanho máximo da mensagem', () => {
    expect(WS_PATH).toBe('/ws');
    expect(BOARD_VERSION_HEADER).toBe('X-Quadro-Board-Version');
    expect(WS_MAX_CLIENT_MESSAGE_BYTES).toBe(256);
    expect(PRESENCE_MAX_USERS).toBe(200);
  });

  it('a maior mensagem válida do cliente cabe com folga no limite', () => {
    const biggest = [
      { t: 'sub', boardId: Number.MAX_SAFE_INTEGER, cursors: false },
      { t: 'cursor', at: { day: DAY_COUNT - 1, slot: SLOT_COUNT - 1, fx: 0.99, fy: 0.99 } },
      { t: 'drag', drag: { taskId: Number.MAX_SAFE_INTEGER, over: { day: DAY_COUNT - 1, slot: SLOT_COUNT - 1 } } },
    ];
    for (const message of biggest) {
      expect(clientMessageSchema.safeParse(message).success, message.t).toBe(true);
      // Só ASCII: o tamanho do texto é o número de bytes.
      const text = JSON.stringify(message);
      expect(/^[\x20-\x7e]*$/.test(text), message.t).toBe(true);
      expect(text.length, message.t).toBeLessThan(WS_MAX_CLIENT_MESSAGE_BYTES / 2);
    }
  });

  it('tem códigos de fechamento distintos, com os do app na faixa 4000–4999', () => {
    const codes = Object.values(WS_CLOSE);
    expect(new Set(codes).size).toBe(codes.length);
    expect(WS_CLOSE).toEqual({
      GOING_AWAY: 1001,
      TOO_BIG: 1009,
      SESSION_ENDED: 4001,
      REMOVED: 4003,
      NO_ACCESS: 4004,
      RATE_LIMITED: 4008,
      INVALID_MESSAGE: 4400,
    });
    for (const code of [WS_CLOSE.SESSION_ENDED, WS_CLOSE.REMOVED, WS_CLOSE.NO_ACCESS, WS_CLOSE.RATE_LIMITED]) {
      expect(code).toBeGreaterThanOrEqual(4000);
      expect(code).toBeLessThan(5000);
    }
    expect(Object.isFrozen(WS_CLOSE)).toBe(true);
  });
});

describe('clientMessageSchema e parseClientMessage', () => {
  it('aceita o sub com um id de quadro, com ou sem o pedido de cursores', () => {
    // O sub da Fase 3a (sem `cursors`) continua valendo.
    expect(parseClientMessage('{"t":"sub","boardId":12}')).toEqual({ t: 'sub', boardId: 12 });
    expect(clientMessageSchema.safeParse({ t: 'sub', boardId: 1 }).success).toBe(true);
    expect(parseClientMessage('{"t":"sub","boardId":12,"cursors":true}')).toEqual({
      t: 'sub',
      boardId: 12,
      cursors: true,
    });
    expect(parseClientMessage('{"t":"sub","boardId":12,"cursors":false}')).toEqual({
      t: 'sub',
      boardId: 12,
      cursors: false,
    });
  });

  it('recusa um sub com cursors que não é booleano', () => {
    for (const raw of [
      '{"t":"sub","boardId":12,"cursors":1}',
      '{"t":"sub","boardId":12,"cursors":"true"}',
      '{"t":"sub","boardId":12,"cursors":null}',
    ]) {
      expect(parseClientMessage(raw), raw).toBeNull();
    }
  });

  it('recusa campo a mais, tipo errado, id inválido e outras mensagens', () => {
    const invalid = [
      '{"t":"sub","boardId":12,"extra":1}',
      '{"t":"sub","boardId":"12"}',
      '{"t":"sub","boardId":0}',
      '{"t":"sub","boardId":-3}',
      '{"t":"sub","boardId":1.5}',
      `{"t":"sub","boardId":${Number.MAX_SAFE_INTEGER + 2}}`,
      '{"t":"sub"}',
      '{"t":"unsub","boardId":12}',
      '{"t":"cursor","day":1,"slot":2}',
      '{"t":"cursor"}',
      '{"t":"drag"}',
      '{"boardId":12}',
      '[{"t":"sub","boardId":12}]',
      '"sub"',
      'null',
      '12',
    ];
    for (const raw of invalid) expect(parseClientMessage(raw), raw).toBeNull();
  });

  it('recusa JSON quebrado sem lançar', () => {
    expect(parseClientMessage('{"t":"sub",')).toBeNull();
    expect(parseClientMessage('')).toBeNull();
    expect(parseClientMessage('\u0000')).toBeNull();
  });

  it('não se deixa enganar por __proto__', () => {
    expect(parseClientMessage('{"t":"sub","boardId":1,"__proto__":{"admin":true}}')).toBeNull();
    expect(parseClientMessage('{"t":"cursor","at":null,"__proto__":{"userId":9}}')).toBeNull();
    expect(
      parseClientMessage('{"t":"cursor","at":{"day":1,"slot":2,"fx":0,"fy":0,"__proto__":{"userId":9}}}'),
    ).toBeNull();
    expect(parseClientMessage('{"t":"drag","drag":{"taskId":1,"over":null,"__proto__":{"x":1}}}')).toBeNull();
  });
});

describe('mensagens de presença do cliente', () => {
  it('aceita o cursor numa célula, com a posição dentro dela, e o cursor nulo', () => {
    expect(parseClientMessage('{"t":"cursor","at":{"day":2,"slot":5,"fx":0.25,"fy":1}}')).toEqual({
      t: 'cursor',
      at: { day: 2, slot: 5, fx: 0.25, fy: 1 },
    });
    expect(parseClientMessage('{"t":"cursor","at":null}')).toEqual({ t: 'cursor', at: null });
    // Os cantos da grade, inclusive sábado e domingo e o último horário.
    for (const at of [
      { day: 0, slot: 0, fx: 0, fy: 0 },
      { day: DAY_COUNT - 1, slot: SLOT_COUNT - 1, fx: 1, fy: 1 },
      { day: 5, slot: 0, fx: 0.5, fy: 0.5 },
    ]) {
      expect(cursorPointSchema.safeParse(at).success, JSON.stringify(at)).toBe(true);
    }
  });

  it('aceita o arraste com destino, sem destino e o fim do arraste', () => {
    expect(parseClientMessage('{"t":"drag","drag":{"taskId":7,"over":{"day":6,"slot":33}}}')).toEqual({
      t: 'drag',
      drag: { taskId: 7, over: { day: 6, slot: 33 } },
    });
    expect(parseClientMessage('{"t":"drag","drag":{"taskId":7,"over":null}}')).toEqual({
      t: 'drag',
      drag: { taskId: 7, over: null },
    });
    expect(parseClientMessage('{"t":"drag","drag":null}')).toEqual({ t: 'drag', drag: null });
  });

  it('recusa identidade vinda do cliente: userId, nome ou cor', () => {
    for (const raw of [
      '{"t":"cursor","at":null,"userId":9}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":0,"fy":0},"name":"Bia"}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":0,"fy":0,"userId":9}}',
      '{"t":"drag","drag":null,"userId":9}',
      '{"t":"drag","drag":{"taskId":1,"over":null,"color":"azul"}}',
      '{"t":"sub","boardId":1,"userId":9}',
    ]) {
      expect(parseClientMessage(raw), raw).toBeNull();
    }
  });

  it('recusa posição fora de 0 a 1, NaN e Infinity (1e999 vira Infinity no JSON.parse)', () => {
    expect(JSON.parse('1e999')).toBe(Infinity);
    for (const raw of [
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":1e999,"fy":0}}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":0,"fy":-1e999}}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":1.01,"fy":0}}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":-0.01,"fy":0}}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":"0.5","fy":0}}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":null,"fy":0}}',
      '{"t":"cursor","at":{"day":1,"slot":2,"fx":0}}',
    ]) {
      expect(parseClientMessage(raw), raw).toBeNull();
    }
    expect(cursorPointSchema.safeParse({ day: 1, slot: 2, fx: Number.NaN, fy: 0 }).success).toBe(false);
    expect(cursorPointSchema.safeParse({ day: 1, slot: 2, fx: Infinity, fy: 0 }).success).toBe(false);
  });

  it('recusa dia e horário fora da grade', () => {
    const outside = [
      { day: DAY_COUNT, slot: 0 },
      { day: -1, slot: 0 },
      { day: 1.5, slot: 0 },
      { day: 0, slot: SLOT_COUNT },
      { day: 0, slot: -1 },
      { day: 0, slot: 2.5 },
      { day: '1', slot: 0 },
    ];
    for (const cell of outside) {
      const label = JSON.stringify(cell);
      expect(cursorPointSchema.safeParse({ ...cell, fx: 0, fy: 0 }).success, label).toBe(false);
      expect(dragStateSchema.safeParse({ taskId: 1, over: cell }).success, label).toBe(false);
      expect(clientMessageSchema.safeParse({ t: 'cursor', at: { ...cell, fx: 0, fy: 0 } }).success, label).toBe(false);
    }
  });

  it('recusa arraste com id de tarefa inválido, destino incompleto ou campo a mais', () => {
    for (const drag of [
      { taskId: 0, over: null },
      { taskId: -1, over: null },
      { taskId: 1.5, over: null },
      { taskId: '7', over: null },
      { taskId: Number.MAX_SAFE_INTEGER + 2, over: null },
      { taskId: 7 },
      { over: null },
      { taskId: 7, over: { day: 1 } },
      { taskId: 7, over: { day: 1, slot: 2, fx: 0 } },
      { taskId: 7, over: null, boardId: 3 },
    ]) {
      expect(clientMessageSchema.safeParse({ t: 'drag', drag }).success, JSON.stringify(drag)).toBe(false);
    }
  });
});

describe('roundFraction', () => {
  it('arredonda a 0,01 e prende entre 0 e 1', () => {
    expect(roundFraction(0.123)).toBe(0.12);
    expect(roundFraction(0.125)).toBe(0.13);
    expect(roundFraction(0.999)).toBe(1);
    expect(roundFraction(0)).toBe(0);
    expect(roundFraction(1)).toBe(1);
    expect(roundFraction(-0.4)).toBe(0);
    expect(roundFraction(1.7)).toBe(1);
  });

  it('o resultado sempre passa no schema da posição', () => {
    for (const value of [0, 0.004, 0.005, 0.333333, 0.5, 0.995, 0.9999, 1, -3, 7]) {
      const at = { day: 0, slot: 0, fx: roundFraction(value), fy: roundFraction(value) };
      expect(cursorPointSchema.safeParse(at).success, String(value)).toBe(true);
    }
  });
});

describe('taskSchema', () => {
  it('aceita a tarefa como o GET a entrega, no quadro ou no deck', () => {
    expect(taskSchema.parse(task())).toEqual(task());
    expect(taskSchema.safeParse(task({ day: null, slot: null, deckOrder: 0 })).success).toBe(true);
    // Sábado e domingo (5 e 6) são dias válidos desde a semana de 7 dias.
    expect(taskSchema.safeParse(task({ day: 5 })).success).toBe(true);
    expect(taskSchema.safeParse(task({ day: DAY_COUNT - 1 })).success).toBe(true);
  });

  it('recusa campo a mais (como um autor), dia, horário, cor e duração fora da faixa', () => {
    expect(taskSchema.safeParse({ ...task(), createdBy: 5 }).success).toBe(false);
    expect(taskSchema.safeParse(task({ day: DAY_COUNT })).success).toBe(false);
    expect(taskSchema.safeParse(task({ day: -1 })).success).toBe(false);
    expect(taskSchema.safeParse(task({ slot: 34 })).success).toBe(false);
    expect(taskSchema.safeParse({ ...task(), color: 'red' }).success).toBe(false);
    expect(taskSchema.safeParse(task({ span: 35 })).success).toBe(false);
    expect(taskSchema.safeParse(task({ title: '' })).success).toBe(false);
    expect(taskSchema.safeParse(task({ title: 'a'.repeat(TITLE_MAX_LENGTH + 1) })).success).toBe(false);
    expect(taskSchema.safeParse({ ...task(), content: { type: 'script' } }).success).toBe(false);
  });
});

describe('positionChangeSchema', () => {
  it('aceita célula e deck, sem o span', () => {
    expect(positionChangeSchema.safeParse({ id: 1, day: 0, slot: 0, deckOrder: null }).success).toBe(true);
    expect(positionChangeSchema.safeParse({ id: 1, day: null, slot: null, deckOrder: 3 }).success).toBe(true);
    expect(positionChangeSchema.safeParse({ id: 1, day: 0, slot: 0, deckOrder: null, span: 2 }).success).toBe(false);
  });
});

describe('serverEventSchema e parseServerEvent', () => {
  const events = [
    { t: 'ready', boardId: 3, version: 0 },
    { t: 'task.created', boardId: 3, task: task(), version: 4 },
    { t: 'task.updated', boardId: 3, task: task({ span: 3 }), version: 5 },
    { t: 'task.deleted', boardId: 3, id: 7, version: 6 },
    {
      t: 'positions',
      boardId: 3,
      changes: [
        { id: 7, day: 2, slot: 0, deckOrder: null },
        { id: 8, day: null, slot: null, deckOrder: 1 },
      ],
      version: 7,
    },
    { t: 'members.changed', boardId: 3 },
    { t: 'online', boardId: 3, userIds: [] },
    { t: 'online', boardId: 3, userIds: [4, 9] },
    {
      t: 'presence',
      boardId: 3,
      users: [
        { userId: 4, cursor: { day: 6, slot: 33, fx: 0.5, fy: 0.25 }, drag: null },
        { userId: 9, cursor: null, drag: { taskId: 7, over: { day: 2, slot: 0 } } },
        { userId: 11, cursor: null, drag: { taskId: 7, over: null } },
        { userId: 12, cursor: null, drag: null },
      ],
    },
  ];

  it('aceita cada evento do protocolo', () => {
    for (const event of events) {
      expect(parseServerEvent(JSON.stringify(event)), event.t).toEqual(event);
    }
  });

  it('recusa evento sem boardId, com campo a mais, versão inválida ou tipo desconhecido', () => {
    expect(serverEventSchema.safeParse({ t: 'ready', version: 1 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'ready', boardId: 3, version: 1, extra: true }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'ready', boardId: 3, version: -1 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'ready', boardId: 3, version: 1.5 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'task.deleted', boardId: 3, id: 7 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'members.changed', boardId: 3, version: 2 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'positions', boardId: 3, changes: [], version: 2 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'board.version', boardId: 3, version: 2 }).success).toBe(false);
    expect(parseServerEvent('não é json')).toBeNull();
  });

  it('recusa presença sem boardId, com versão, com campo a mais ou acima do teto de pessoas', () => {
    const user = { userId: 4, cursor: null, drag: null };
    expect(serverEventSchema.safeParse({ t: 'online', userIds: [4] }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'online', boardId: 3, userIds: [4], version: 2 }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'online', boardId: 3, userIds: [0] }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'online', boardId: 3, userIds: ['4'] }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'presence', users: [user] }).success).toBe(false);
    expect(serverEventSchema.safeParse({ t: 'presence', boardId: 3, users: [{ ...user, name: 'Bia' }] }).success).toBe(
      false,
    );
    expect(serverEventSchema.safeParse({ t: 'presence', boardId: 3, users: [{ userId: 4, cursor: null }] }).success).toBe(
      false,
    );
    expect(
      serverEventSchema.safeParse({
        t: 'presence',
        boardId: 3,
        users: [{ userId: 4, cursor: { day: 1, slot: 2, fx: 2, fy: 0 }, drag: null }],
      }).success,
    ).toBe(false);

    const ids = Array.from({ length: PRESENCE_MAX_USERS }, (_, i) => i + 1);
    expect(serverEventSchema.safeParse({ t: 'online', boardId: 3, userIds: ids }).success).toBe(true);
    expect(serverEventSchema.safeParse({ t: 'online', boardId: 3, userIds: [...ids, 999] }).success).toBe(false);
    const users = ids.map((userId) => ({ userId, cursor: null, drag: null }));
    expect(serverEventSchema.safeParse({ t: 'presence', boardId: 3, users }).success).toBe(true);
    expect(serverEventSchema.safeParse({ t: 'presence', boardId: 3, users: [...users, user] }).success).toBe(false);
  });
});

describe('parseBoardVersion', () => {
  it('lê inteiros decimais sem sinal', () => {
    expect(parseBoardVersion('0')).toBe(0);
    expect(parseBoardVersion('42')).toBe(42);
  });

  it('recusa vazio, sinal, zeros à esquerda, expoente, espaço e ausência', () => {
    for (const value of ['', '-1', '+1', '01', '1e3', ' 1', '1 ', '1.0', 'abc', '1234567890123456']) {
      expect(parseBoardVersion(value), value).toBeNull();
    }
    expect(parseBoardVersion(null)).toBeNull();
    expect(parseBoardVersion(undefined)).toBeNull();
  });
});
