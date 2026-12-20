/**
 * Regras de versão do quadro no cliente (Fase 3a). Funções puras: o cache das
 * tarefas é a foto `{tasks, version}`, e cada coisa que chega (evento do
 * WebSocket, resposta de mutação, lista completa) passa por aqui.
 *
 * O servidor soma 1 no `version` a cada mudança de tarefa, então a versão diz
 * exatamente o que já está no cache:
 * - evento com `version === local + 1`: é o próximo, aplica;
 * - evento com `version <= local`: já está no cache (inclusive o eco da
 *   própria mutação), ignora;
 * - evento com `version > local + 1`: faltou algum no meio, refaz o GET.
 *
 * `version: null` = o servidor não mandou o header (não deveria acontecer):
 * a foto vale, mas o próximo evento refaz o GET.
 */

import { applyPositions, type BoardTaskEvent, type ServerEvent, type Task } from '@quadro/shared';
import type { BoardSnapshot } from '../api/client';

export type { BoardSnapshot };

/**
 * Eventos que mexem nas tarefas, mais o `ready` da assinatura. O `members.changed`
 * é do hook; a presença (`online`, `presence`) nunca entra no cache das tarefas.
 */
export type BoardSyncEvent = BoardTaskEvent | Extract<ServerEvent, { t: 'ready' }>;

export type EventResult =
  | { action: 'apply'; snapshot: BoardSnapshot }
  | { action: 'ignore' }
  /** Faltou um evento: refaz o GET. */
  | { action: 'refetch' }
  /** O servidor voltou atrás (ex.: banco restaurado de um backup): descarta a foto e refaz o GET. */
  | { action: 'reset' };

const IGNORE: EventResult = Object.freeze({ action: 'ignore' });
const REFETCH: EventResult = Object.freeze({ action: 'refetch' });
const RESET: EventResult = Object.freeze({ action: 'reset' });

/** Troca a tarefa pelo id, ou acrescenta no fim. */
export function upsertTask(tasks: readonly Task[], task: Task): Task[] {
  let found = false;
  const next = tasks.map((t) => {
    if (t.id !== task.id) return t;
    found = true;
    return task;
  });
  if (!found) next.push(task);
  return next;
}

function change(tasks: readonly Task[], event: Exclude<BoardSyncEvent, { t: 'ready' }>): Task[] {
  switch (event.t) {
    case 'task.created':
    case 'task.updated':
      return upsertTask(tasks, event.task);
    case 'task.deleted':
      return tasks.filter((t) => t.id !== event.id);
    case 'positions':
      return applyPositions(tasks, event.changes);
  }
}

/** O que fazer com um evento do WebSocket, dado o cache atual do quadro. */
export function applyBoardEvent(local: BoardSnapshot | undefined, event: BoardSyncEvent): EventResult {
  // Sem foto (o GET ainda não voltou) ou sem versão: só um GET novo garante o estado.
  if (local === undefined || local.version === null) return REFETCH;
  if (event.t === 'ready') {
    // Ao assinar (e a cada reconexão): a versão igual garante a mesma foto, sem GET.
    if (event.version === local.version) return IGNORE;
    return event.version > local.version ? REFETCH : RESET;
  }
  if (event.version <= local.version) return IGNORE;
  if (event.version > local.version + 1) return REFETCH;
  return { action: 'apply', snapshot: { tasks: change(local.tasks, event), version: event.version } };
}

/**
 * Lista completa que veio do servidor (GET, `PUT position`, reset): fica a
 * mais nova. Um GET que saiu antes de um evento não apaga o evento já aplicado.
 */
export function applyServerSnapshot(local: BoardSnapshot | undefined, incoming: BoardSnapshot): BoardSnapshot {
  if (local === undefined || local.version === null || incoming.version === null) return incoming;
  return incoming.version >= local.version ? incoming : local;
}

/**
 * Resposta de uma mutação de uma tarefa só (criar, editar, apagar), com a
 * versão do header:
 * - `version <= local`: o cache já tem um estado mais novo (o eco chegou antes), ignora;
 * - `version === local + 1`: aplica e avança;
 * - `version > local + 1`: aplica os dados, mas mantém a versão local. Os
 *   eventos do meio (e o eco desta) ainda vão chegar e convergir.
 */
export function applyMutationResult(
  local: BoardSnapshot | undefined,
  version: number | null,
  update: (tasks: readonly Task[]) => Task[],
): BoardSnapshot | undefined {
  if (local === undefined) return undefined;
  if (version === null || local.version === null) return { tasks: update(local.tasks), version: local.version };
  if (version <= local.version) return local;
  return { tasks: update(local.tasks), version: version === local.version + 1 ? version : local.version };
}
