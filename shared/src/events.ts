import { z } from 'zod';
import { DAY_COUNT } from './days';
import { TITLE_MAX_LENGTH, colorSchema, richDocSchema, spanSchema, type Task } from './schemas';
import { SLOT_COUNT } from './slots';

// ---------- Tempo real (Fase 3a) ----------
//
// O WebSocket só entrega eventos do servidor; toda mutação continua por HTTP.
// O banco é a fonte da verdade: cada quadro tem um `version`, que sobe 1 a
// cada mudança nas tarefas. O cliente aplica o evento `local + 1` e refaz o
// GET em qualquer outra diferença.

/** Caminho do WebSocket. O servidor compara por igualdade de texto, sem query. */
export const WS_PATH = '/ws';

/** Versão do quadro nas respostas 2xx da lista e das mutações de tarefa. */
export const BOARD_VERSION_HEADER = 'X-Quadro-Board-Version';

/**
 * Tamanho máximo de uma mensagem do cliente, em bytes (o `maxPayload` do
 * servidor). A maior mensagem válida (um `cursor` ou um `drag`) tem cerca de 100.
 */
export const WS_MAX_CLIENT_MESSAGE_BYTES = 256;

/**
 * Pessoas num evento de presença: o teto de inscritos por quadro (200, no
 * `boardHub`) é o máximo de pessoas que podem estar numa sala.
 */
export const PRESENCE_MAX_USERS = 200;

/** Códigos de fechamento do socket. Os 4xxx são do app; 1001 e 1009 são do protocolo. */
export const WS_CLOSE = Object.freeze({
  /** O servidor está desligando. */
  GOING_AWAY: 1001,
  /** Mensagem do cliente maior que `WS_MAX_CLIENT_MESSAGE_BYTES` (fechado pelo próprio `ws`). */
  TOO_BIG: 1009,
  /** Sessão encerrada: logout, sessão vencida, conta desativada ou apagada. */
  SESSION_ENDED: 4001,
  /** A pessoa foi removida do quadro (ou saiu dele). */
  REMOVED: 4003,
  /** Quadro inexistente ou sem acesso: a mesma resposta do 404. */
  NO_ACCESS: 4004,
  /** Excesso: mensagens demais, ou o quadro chegou ao teto de inscritos. O cliente reconecta com espera. */
  RATE_LIMITED: 4008,
  /** Mensagem inválida. */
  INVALID_MESSAGE: 4400,
} as const);

export type WsCloseCode = (typeof WS_CLOSE)[keyof typeof WS_CLOSE];

/** Id de quadro ou tarefa: inteiro positivo seguro. */
const idSchema = z.number().int().positive();
/** O `version` do quadro: começa em 0 e só cresce. */
export const boardVersionSchema = z.number().int().nonnegative();

const dayOrNullSchema = z
  .number()
  .int()
  .min(0)
  .max(DAY_COUNT - 1)
  .nullable();
const slotOrNullSchema = z
  .number()
  .int()
  .min(0)
  .max(SLOT_COUNT - 1)
  .nullable();

/** A tarefa como o GET da lista a entrega. Usada pelo cliente para validar os eventos. */
export const taskSchema = z.strictObject({
  id: idSchema,
  title: z.string().min(1).max(TITLE_MAX_LENGTH),
  color: colorSchema,
  content: richDocSchema,
  day: dayOrNullSchema,
  slot: slotOrNullSchema,
  span: spanSchema,
  deckOrder: z.number().int().nullable(),
  boardId: idSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
}) satisfies z.ZodType<Task>;

/** Uma mudança de posição (sem o `span`, que é da tarefa e não muda no arraste). */
export const positionChangeSchema = z.strictObject({
  id: idSchema,
  day: dayOrNullSchema,
  slot: slotOrNullSchema,
  deckOrder: z.number().int().nullable(),
});

export type PositionChange = z.infer<typeof positionChangeSchema>;

// ---------- Presença (Fase 3b.1) ----------
//
// Efêmera: nunca vai ao banco nem ao log. O servidor nunca aceita do cliente
// quem é a pessoa: tudo o que ele repassa é reconstruído com o `userId` da sessão.

const presenceDaySchema = z
  .number()
  .int()
  .min(0)
  .max(DAY_COUNT - 1);
// Até a 3b.2 (grade por quadro), o horário vai de 0 a SLOT_COUNT - 1.
const presenceSlotSchema = z
  .number()
  .int()
  .min(0)
  .max(SLOT_COUNT - 1);
/** Posição dentro da célula, de 0 a 1. O zod 4 já recusa NaN e Infinity. */
const fractionSchema = z.number().min(0).max(1);

/** Onde está o ponteiro: a célula e a posição dentro dela (independe do tamanho da tela). */
export const cursorPointSchema = z.strictObject({
  day: presenceDaySchema,
  slot: presenceSlotSchema,
  fx: fractionSchema,
  fy: fractionSchema,
});

/** Uma célula do quadro, destino de um arraste. */
export const presenceCellSchema = z.strictObject({ day: presenceDaySchema, slot: presenceSlotSchema });

/** Um arraste em andamento: a tarefa e o destino (`null` = fora de uma célula, como o deck). */
export const dragStateSchema = z.strictObject({ taskId: idSchema, over: presenceCellSchema.nullable() });

export type CursorPoint = z.infer<typeof cursorPointSchema>;
export type PresenceCell = z.infer<typeof presenceCellSchema>;
export type DragState = z.infer<typeof dragStateSchema>;

/** O estado de uma pessoa num quadro, como o servidor o repassa. */
export const presenceUserSchema = z.strictObject({
  userId: idSchema,
  cursor: cursorPointSchema.nullable(),
  drag: dragStateSchema.nullable(),
});

export type PresenceUser = z.infer<typeof presenceUserSchema>;

/** Arredonda a posição na célula a 0,01: o mesmo valor no cliente e no servidor, e menos bytes. */
export function roundFraction(value: number): number {
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

// ---------- Cliente → servidor ----------

/**
 * - `sub`: assina um quadro (um `sub` novo troca o anterior). `cursors: true`
 *   pede o ponteiro e o arraste dos outros (o desktop); o celular não pede.
 * - `cursor`: onde está o ponteiro (`null` = saiu do quadro ou a aba ficou oculta).
 * - `drag`: o arraste em andamento (`null` = terminou).
 */
export const clientMessageSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('sub'), boardId: idSchema, cursors: z.boolean().optional() }),
  z.strictObject({ t: z.literal('cursor'), at: cursorPointSchema.nullable() }),
  z.strictObject({ t: z.literal('drag'), drag: dragStateSchema.nullable() }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;
export type PresenceMessage = Extract<ClientMessage, { t: 'cursor' | 'drag' }>;

// ---------- Servidor → cliente ----------

/** Todo evento leva o `boardId`; o cliente descarta o que não for do quadro assinado. */
export const serverEventSchema = z.discriminatedUnion('t', [
  z.strictObject({ t: z.literal('ready'), boardId: idSchema, version: boardVersionSchema }),
  z.strictObject({ t: z.literal('task.created'), boardId: idSchema, task: taskSchema, version: boardVersionSchema }),
  z.strictObject({ t: z.literal('task.updated'), boardId: idSchema, task: taskSchema, version: boardVersionSchema }),
  z.strictObject({ t: z.literal('task.deleted'), boardId: idSchema, id: idSchema, version: boardVersionSchema }),
  z.strictObject({
    t: z.literal('positions'),
    boardId: idSchema,
    changes: z.array(positionChangeSchema).min(1),
    version: boardVersionSchema,
  }),
  // Membros, nome ou dono mudaram. Não tem versão: o cliente só refaz as consultas de quadros e membros.
  z.strictObject({ t: z.literal('members.changed'), boardId: idSchema }),
  // Presença: quem está com o quadro aberto (só ids; o nome vem da lista de membros).
  z.strictObject({
    t: z.literal('online'),
    boardId: idSchema,
    userIds: z.array(idSchema).max(PRESENCE_MAX_USERS),
  }),
  // Presença: o ponteiro e o arraste de quem mudou desde o último envio.
  z.strictObject({
    t: z.literal('presence'),
    boardId: idSchema,
    users: z.array(presenceUserSchema).max(PRESENCE_MAX_USERS),
  }),
]);

export type ServerEvent = z.infer<typeof serverEventSchema>;
/** Os eventos da presença: vão para um store próprio, nunca para o cache das tarefas. */
export type PresenceEvent = Extract<ServerEvent, { t: 'online' | 'presence' }>;
/** Os eventos que mudam as tarefas e levam `version`. */
export type BoardTaskEvent = Extract<
  ServerEvent,
  { t: 'task.created' | 'task.updated' | 'task.deleted' | 'positions' }
>;

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** Lê uma mensagem do cliente. Qualquer coisa fora do formato devolve `null`. */
export function parseClientMessage(raw: string): ClientMessage | null {
  const result = clientMessageSchema.safeParse(parseJson(raw));
  return result.success ? result.data : null;
}

/** Lê um evento do servidor. Qualquer coisa fora do formato devolve `null`. */
export function parseServerEvent(raw: string): ServerEvent | null {
  const result = serverEventSchema.safeParse(parseJson(raw));
  return result.success ? result.data : null;
}

/** Lê o header `X-Quadro-Board-Version`: inteiro decimal ≥ 0, ou `null`. */
export function parseBoardVersion(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,14})$/.test(value)) return null;
  return Number(value);
}
