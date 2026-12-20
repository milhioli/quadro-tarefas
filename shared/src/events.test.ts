import { describe, expect, it } from 'vitest';
import { DAY_COUNT } from './days';
import {
  BOARD_VERSION_HEADER,
  WS_CLOSE,
  WS_MAX_CLIENT_MESSAGE_BYTES,
  WS_PATH,
  clientMessageSchema,
  parseBoardVersion,
  parseClientMessage,
  parseServerEvent,
  positionChangeSchema,
  serverEventSchema,
  taskSchema,
} from './events';
import { emptyDoc } from './richDoc';
import { TITLE_MAX_LENGTH, type Task } from './schemas';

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
    expect(WS_MAX_CLIENT_MESSAGE_BYTES).toBe(1024);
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
  it('aceita só o sub com um id de quadro', () => {
    expect(parseClientMessage('{"t":"sub","boardId":12}')).toEqual({ t: 'sub', boardId: 12 });
    expect(clientMessageSchema.safeParse({ t: 'sub', boardId: 1 }).success).toBe(true);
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
