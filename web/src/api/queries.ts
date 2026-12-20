import {
  applyPositions,
  planMove,
  type CalendarWeekResponse,
  type CreateTaskInput,
  type MeResponse,
  type MoveTarget,
  type ResetResponse,
  type Task,
  type UpdateTaskInput,
} from '@quadro/shared';
import { MutationCache, QueryCache, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { applyMutationResult, applyServerSnapshot, upsertTask } from '../realtime/boardSync';
import { useApi } from './ApiContext';
import { useBoardId } from './BoardContext';
import { ApiError, type BoardSnapshot, type BoardVersion, type Versioned } from './client';

// ---------- Chaves do cache ----------
// Tudo que é de um quadro começa com ['boards', id]; a lista de quadros é ['boards', 'list'].
// As tarefas ficam como a foto `{tasks, version}` (BoardSnapshot): o tempo real compara a versão.

export const ME_KEY = ['me'] as const;
export const AUTH_METHODS_KEY = ['auth', 'methods'] as const;
export const BOARDS_KEY = ['boards', 'list'] as const;
export const INVITES_KEY = ['invites'] as const;
export const INFO_KEY = ['info'] as const;
export const ACCOUNTS_KEY = ['admin', 'users'] as const;
export const tasksKey = (boardId: number) => ['boards', boardId, 'tasks'] as const;
export const moveKey = (boardId: number) => ['boards', boardId, 'tasks', 'move'] as const;
export const membersKey = (boardId: number) => ['boards', boardId, 'members'] as const;
export const CALENDAR_STALE_MS = 5 * 60_000;
export const calendarKey = (mondayIso: string) => ['calendar', mondayIso] as const;

/** Sem sessão (ou depois de sair). */
export const LOGGED_OUT: MeResponse = Object.freeze({ user: null, pendingProfile: null });

// ---------- Sessão ----------

/** Consultas que não dependem da conta (as mesmas sem sessão): a troca de sessão as mantém. */
const PUBLIC_KEYS: readonly (readonly unknown[])[] = [ME_KEY, AUTH_METHODS_KEY, INFO_KEY];

function isPublicQuery(key: readonly unknown[]): boolean {
  return PUBLIC_KEYS.some((publicKey) => publicKey.every((part, index) => key[index] === part));
}

/**
 * Troca de sessão (sair, 401, login de desenvolvimento): apaga do cache tudo
 * que era da conta anterior e grava o `me` novo. A troca de conta nunca mostra
 * dados da conta de antes.
 *
 * As consultas públicas (o `me`, os métodos de login e o `info`) ficam. Um
 * reset que chegue depois de a tela de entrada montar (o 4001 do tempo real e
 * a resposta do logout, por exemplo) não pode apagar a busca dela em andamento:
 * a consulta apagada ficaria pendente para sempre ("Carregando…").
 */
export function resetSession(queryClient: QueryClient, me: MeResponse): void {
  queryClient.removeQueries({ predicate: (query) => !isPublicQuery(query.queryKey) });
  queryClient.setQueryData<MeResponse>(ME_KEY, me);
}

/** Erro 4xx não se repete: o servidor já respondeu o que tinha a dizer. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}

/**
 * Caches que reagem à sessão: todo 401 volta para a tela de login, com o cache
 * zerado; um 403 NEEDS_USERNAME recarrega o `me` (leva ao primeiro acesso).
 */
export function createSessionCaches(getClient: () => QueryClient) {
  const onError = (error: unknown) => {
    if (!(error instanceof ApiError)) return;
    if (error.status === 401) resetSession(getClient(), LOGGED_OUT);
    else if (error.code === 'NEEDS_USERNAME') void getClient().invalidateQueries({ queryKey: ME_KEY });
  };
  return { queryCache: new QueryCache({ onError }), mutationCache: new MutationCache({ onError }) };
}

export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    ...createSessionCaches(() => client),
    defaultOptions: {
      queries: { retry: shouldRetry, refetchOnWindowFocus: true },
      mutations: { retry: false },
    },
  });
  return client;
}

// ---------- Tarefas do quadro aberto ----------

/** Os componentes só veem a lista; a versão fica no cache. */
const selectTasks = (snapshot: BoardSnapshot): Task[] => snapshot.tasks;

export function useTasks() {
  const api = useApi();
  const boardId = useBoardId();
  const queryClient = useQueryClient();
  const key = tasksKey(boardId);
  return useQuery<BoardSnapshot, ApiError, Task[]>({
    queryKey: key,
    queryFn: async () => {
      const incoming = await api.listTasks(boardId);
      // O cache é lido só depois da resposta: um GET que saiu antes de um evento não desfaz o evento já aplicado.
      return applyServerSnapshot(queryClient.getQueryData<BoardSnapshot>(key), incoming);
    },
    select: selectTasks,
  });
}

/** Grava no cache a resposta de uma mutação de uma tarefa só, pelas regras de versão. */
function setMutationResult(
  queryClient: QueryClient,
  key: readonly unknown[],
  version: BoardVersion['version'],
  update: (tasks: readonly Task[]) => Task[],
): void {
  queryClient.setQueryData<BoardSnapshot>(key, (old) => applyMutationResult(old, version, update));
}

/** Grava no cache uma lista completa (PUT position, reset), se ela for a mais nova. */
function setServerSnapshot(queryClient: QueryClient, key: readonly unknown[], incoming: BoardSnapshot): void {
  queryClient.setQueryData<BoardSnapshot>(key, (old) => applyServerSnapshot(old, incoming));
}

export function useCreateTask() {
  const api = useApi();
  const boardId = useBoardId();
  const queryClient = useQueryClient();
  const key = tasksKey(boardId);
  return useMutation<Versioned<Task>, ApiError, CreateTaskInput>({
    mutationFn: (input) => api.createTask(boardId, input),
    onSuccess: ({ data: task, version }) => {
      setMutationResult(queryClient, key, version, (tasks) => upsertTask(tasks, task));
    },
    // Ex.: 409 de horário ocupado — recarrega a ocupação real.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

export interface UpdateVariables {
  id: number;
  patch: UpdateTaskInput;
}

export function useUpdateTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = tasksKey(useBoardId());
  return useMutation<Versioned<Task>, ApiError, UpdateVariables>({
    mutationFn: ({ id, patch }) => api.updateTask(id, patch),
    onSuccess: ({ data: task, version }) => {
      setMutationResult(queryClient, key, version, (tasks) => tasks.map((t) => (t.id === task.id ? task : t)));
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

export function useDeleteTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = tasksKey(useBoardId());
  return useMutation<BoardVersion, ApiError, number>({
    mutationFn: (id) => api.deleteTask(id),
    onSuccess: ({ version }, id) => {
      setMutationResult(queryClient, key, version, (tasks) => tasks.filter((t) => t.id !== id));
    },
  });
}

export interface MoveVariables {
  taskId: number;
  to: MoveTarget;
}

interface MoveSnapshot {
  previous: BoardSnapshot | undefined;
}

/**
 * Move otimista: aplica as mesmas regras do servidor (planMove) no cache na
 * hora, desfaz se a API falhar e, no sucesso, grava a lista que o servidor
 * devolveu (fonte da verdade).
 */
export function useMoveTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  const boardId = useBoardId();
  const key = tasksKey(boardId);
  return useMutation<BoardSnapshot, ApiError, MoveVariables, MoveSnapshot>({
    mutationKey: moveKey(boardId),
    mutationFn: ({ taskId, to }) => api.moveTask(taskId, to),
    onMutate: async ({ taskId, to }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardSnapshot>(key);
      if (previous) {
        try {
          // A versão não muda: o otimista não é um estado do servidor.
          const tasks = applyPositions(previous.tasks, planMove(previous.tasks, taskId, to));
          queryClient.setQueryData<BoardSnapshot>(key, { tasks, version: previous.version });
        } catch {
          // Movimento inválido no estado local: o servidor decide.
        }
      }
      return { previous };
    },
    onError: (_error, _variables, snapshot) => {
      if (snapshot?.previous) queryClient.setQueryData<BoardSnapshot>(key, snapshot.previous);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onSuccess: (snapshot) => {
      setServerSnapshot(queryClient, key, snapshot);
    },
  });
}

export interface ResizeVariables {
  id: number;
  span: number;
}

/**
 * Redimensionar pela borda: o cartão fica no tamanho novo na hora, o PATCH
 * `{span}` vai ao servidor e, se ele recusar (409 com a tarefa de baixo ou
 * 400 além de 22:00), o tamanho volta e a lista é recarregada.
 */
export function useResizeTask() {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = tasksKey(useBoardId());
  return useMutation<Versioned<Task>, ApiError, ResizeVariables, MoveSnapshot>({
    mutationFn: ({ id, span }) => api.updateTask(id, { span }),
    onMutate: async ({ id, span }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<BoardSnapshot>(key);
      queryClient.setQueryData<BoardSnapshot>(key, (old) =>
        old ? { tasks: old.tasks.map((t) => (t.id === id ? { ...t, span } : t)), version: old.version } : old,
      );
      return { previous };
    },
    onError: (_error, _variables, snapshot) => {
      if (snapshot?.previous) queryClient.setQueryData<BoardSnapshot>(key, snapshot.previous);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onSuccess: ({ data: task, version }) => {
      setMutationResult(queryClient, key, version, (tasks) => tasks.map((t) => (t.id === task.id ? task : t)));
    },
  });
}

/** Agenda da Apple da semana. Erro não derruba a tela; sem retry (o servidor já pausa após senha recusada). */
export function useCalendarEvents(mondayIso: string) {
  const api = useApi();
  return useQuery<CalendarWeekResponse, ApiError>({
    queryKey: calendarKey(mondayIso),
    queryFn: () => api.listCalendarEvents(mondayIso),
    staleTime: CALENDAR_STALE_MS,
    retry: false,
  });
}

export function useResetBoard() {
  const api = useApi();
  const queryClient = useQueryClient();
  const boardId = useBoardId();
  return useMutation<ResetResponse & BoardVersion, ApiError, void>({
    mutationFn: () => api.resetBoard(boardId),
    onSuccess: (result) => {
      setServerSnapshot(queryClient, tasksKey(boardId), { tasks: result.tasks, version: result.version });
    },
  });
}
