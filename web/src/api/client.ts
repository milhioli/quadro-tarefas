import {
  BOARD_VERSION_HEADER,
  CLIENT_HEADER,
  CLIENT_HEADER_VALUE,
  isMondayIsoDate,
  parseBoardVersion,
  type AdminUser,
  type AdminUserListResponse,
  type ApiErrorBody,
  type ApiErrorCode,
  type AuthMethods,
  type BoardListResponse,
  type BoardSummary,
  type CalendarWeekResponse,
  type CreateTaskInput,
  type Invite,
  type InviteListResponse,
  type MeResponse,
  type Member,
  type MemberListResponse,
  type MoveTarget,
  type PublicInfo,
  type ResetResponse,
  type Task,
  type TaskListResponse,
  type UpdateTaskInput,
  type UserStatus,
} from '@quadro/shared';

export type ClientErrorCode = ApiErrorCode | 'NETWORK' | 'UNKNOWN';

export interface ApiIssue {
  path: string;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ClientErrorCode;
  readonly issues: ApiIssue[];

  constructor(status: number, code: ClientErrorCode, message: string, issues: ApiIssue[] = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

export interface ProfileInput {
  username: string;
  displayName: string;
}

/**
 * Versão do quadro depois da resposta, lida do header `X-Quadro-Board-Version`
 * (Fase 3a). null se o header faltar ou vier inválido.
 */
export interface BoardVersion {
  version: number | null;
}

/** Tarefas do quadro e a versão delas: o que fica no cache. */
export interface BoardSnapshot extends BoardVersion {
  tasks: Task[];
}

/** Resposta de uma mutação de tarefa, com a versão do quadro depois dela. */
export interface Versioned<T> extends BoardVersion {
  data: T;
}

export interface ApiClient {
  // Tarefas: a lista, a criação e o reset são do quadro; o resto vai pelo id da tarefa
  // (o servidor acha o quadro pela própria linha e confere se a pessoa é membro).
  // Todas levam a versão do quadro (o cache do tempo real compara com os eventos).
  listTasks(boardId: number): Promise<BoardSnapshot>;
  createTask(boardId: number, input: CreateTaskInput): Promise<Versioned<Task>>;
  updateTask(id: number, patch: UpdateTaskInput): Promise<Versioned<Task>>;
  deleteTask(id: number): Promise<BoardVersion>;
  moveTask(id: number, to: MoveTarget): Promise<BoardSnapshot>;
  resetBoard(boardId: number): Promise<ResetResponse & BoardVersion>;
  /** Eventos da agenda da Apple na semana que começa em `mondayIso` (AAAA-MM-DD). */
  listCalendarEvents(mondayIso: string): Promise<CalendarWeekResponse>;

  // Conta
  getMe(): Promise<MeResponse>;
  getAuthMethods(): Promise<AuthMethods>;
  /** Só existe no servidor de E2E (`npm run dev:e2e`). */
  devLogin(email: string): Promise<MeResponse>;
  logout(): Promise<void>;
  createProfile(input: ProfileInput): Promise<MeResponse>;
  /** Contato e responsável (público: rodapé e /privacidade). */
  getInfo(): Promise<PublicInfo>;
  /** Apaga a própria conta. Exige uma sessão recém-aberta (REAUTH_REQUIRED). */
  deleteAccount(): Promise<void>;

  // Admin (o servidor responde 404 para quem não é admin)
  listAccounts(): Promise<AdminUser[]>;
  setAccountStatus(userId: number, status: UserStatus): Promise<void>;
  /** Só conta já desativada. */
  deleteDisabledAccount(userId: number): Promise<void>;

  // Quadros, membros e convites
  listBoards(): Promise<BoardSummary[]>;
  createBoard(name: string): Promise<BoardSummary>;
  renameBoard(boardId: number, name: string): Promise<BoardSummary>;
  deleteBoard(boardId: number): Promise<void>;
  listMembers(boardId: number): Promise<Member[]>;
  inviteMember(boardId: number, handle: string): Promise<Member>;
  removeMember(boardId: number, userId: number): Promise<void>;
  listInvites(): Promise<Invite[]>;
  acceptInvite(boardId: number): Promise<BoardSummary>;
  declineInvite(boardId: number): Promise<void>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** Prefixo das URLs. Padrão: '' (mesma origem; o Vite faz proxy de /api). */
  baseUrl?: string;
  fetch?: FetchLike;
}

export const NETWORK_MESSAGE = 'Não foi possível falar com o servidor. Verifique se a API está rodando.';
export const UNKNOWN_MESSAGE = 'Algo deu errado. Tente novamente.';
export const RATE_LIMITED_MESSAGE = 'Muitas ações em pouco tempo. Espere alguns minutos e tente de novo.';

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) return false;
  const error = (value as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return typeof code === 'string' && typeof message === 'string';
}

function parseIssues(value: unknown): ApiIssue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (issue): issue is ApiIssue =>
      typeof issue === 'object' &&
      issue !== null &&
      typeof (issue as ApiIssue).path === 'string' &&
      typeof (issue as ApiIssue).message === 'string',
  );
}

function checkId(id: number, label: string): number {
  if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError(0, 'VALIDATION', `Identificador ${label} inválido`);
  return id;
}

function taskPath(id: number, suffix = ''): string {
  return `/api/tasks/${checkId(id, 'de tarefa')}${suffix}`;
}

function boardPath(boardId: number, suffix = ''): string {
  return `/api/boards/${checkId(boardId, 'de quadro')}${suffix}`;
}

function invitePath(boardId: number, action: 'accept' | 'decline'): string {
  return `/api/invites/${checkId(boardId, 'de quadro')}/${action}`;
}

function adminUserPath(userId: number, action: 'disable' | 'enable' | 'delete'): string {
  return `/api/admin/users/${checkId(userId, 'de pessoa')}/${action}`;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const baseUrl = options.baseUrl ?? '';
  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  /** A resposta e a versão do quadro do header (só as rotas de tarefa mandam). */
  async function call<T>(
    method: string,
    path: string,
    body?: unknown,
    clientHeader = false,
  ): Promise<{ body: T; version: number | null }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    // Toda mutação leva o header do cliente (o guard da API exige); a agenda também, mesmo sendo GET.
    if (clientHeader || (method !== 'GET' && method !== 'HEAD')) headers[CLIENT_HEADER] = CLIENT_HEADER_VALUE;
    const init: RequestInit = { method, headers, credentials: 'same-origin', cache: 'no-store' };
    // Content-Type só com corpo: o Fastify recusa JSON vazio.
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    let response: Response;
    try {
      response = await doFetch(`${baseUrl}${path}`, init);
    } catch {
      throw new ApiError(0, 'NETWORK', NETWORK_MESSAGE);
    }

    const version = parseBoardVersion(response.headers.get(BOARD_VERSION_HEADER));
    if (response.status === 204) return { body: undefined as T, version };

    let payload: unknown = null;
    try {
      const text = await response.text();
      payload = text ? (JSON.parse(text) as unknown) : null;
    } catch {
      payload = null;
    }

    if (!response.ok) {
      if (isApiErrorBody(payload)) {
        throw new ApiError(
          response.status,
          payload.error.code,
          payload.error.message,
          parseIssues(payload.error.issues),
        );
      }
      // 429 sem o corpo da API (ex.: um proxy na frente): a mesma mensagem do servidor.
      if (response.status === 429) throw new ApiError(429, 'RATE_LIMITED', RATE_LIMITED_MESSAGE);
      throw new ApiError(response.status, 'UNKNOWN', UNKNOWN_MESSAGE);
    }
    if (payload === null) throw new ApiError(response.status, 'UNKNOWN', 'Resposta inválida do servidor');
    return { body: payload as T, version };
  }

  async function request<T>(method: string, path: string, body?: unknown, clientHeader = false): Promise<T> {
    return (await call<T>(method, path, body, clientHeader)).body;
  }

  return {
    async listTasks(boardId) {
      const { body, version } = await call<TaskListResponse>('GET', boardPath(boardId, '/tasks'));
      return { tasks: body.tasks, version };
    },
    async createTask(boardId, input) {
      const { body, version } = await call<Task>('POST', boardPath(boardId, '/tasks'), input);
      return { data: body, version };
    },
    async updateTask(id, patch) {
      const { body, version } = await call<Task>('PATCH', taskPath(id), patch);
      return { data: body, version };
    },
    async deleteTask(id) {
      const { version } = await call<void>('DELETE', taskPath(id));
      return { version };
    },
    async moveTask(id, to) {
      const { body, version } = await call<TaskListResponse>('PUT', taskPath(id, '/position'), { to });
      return { tasks: body.tasks, version };
    },
    async resetBoard(boardId) {
      const { body, version } = await call<ResetResponse>('POST', boardPath(boardId, '/reset'));
      return { tasks: body.tasks, moved: body.moved, version };
    },
    async listCalendarEvents(mondayIso) {
      if (!isMondayIsoDate(mondayIso)) throw new ApiError(0, 'VALIDATION', 'Semana inválida');
      const response = await request<CalendarWeekResponse>(
        'GET',
        `/api/calendar/events?week=${encodeURIComponent(mondayIso)}`,
        undefined,
        true,
      );
      return { enabled: response.enabled === true, events: Array.isArray(response.events) ? response.events : [] };
    },

    async getMe() {
      return request<MeResponse>('GET', '/api/me');
    },
    async getAuthMethods() {
      return request<AuthMethods>('GET', '/api/auth/methods');
    },
    async devLogin(email) {
      return request<MeResponse>('POST', '/api/auth/dev/login', { email });
    },
    async logout() {
      // Sem corpo: o Fastify recusa JSON vazio.
      await request<void>('POST', '/api/auth/logout');
    },
    async createProfile(input) {
      return request<MeResponse>('POST', '/api/me/profile', input);
    },
    async getInfo() {
      return request<PublicInfo>('GET', '/api/info');
    },
    async deleteAccount() {
      // Sem corpo: o Fastify recusa JSON vazio.
      await request<void>('DELETE', '/api/me');
    },

    async listAccounts() {
      // A listagem grava auditoria: o servidor exige o header do cliente também no GET.
      return (await request<AdminUserListResponse>('GET', '/api/admin/users', undefined, true)).users;
    },
    async setAccountStatus(userId, status) {
      await request<void>('POST', adminUserPath(userId, status === 'disabled' ? 'disable' : 'enable'));
    },
    async deleteDisabledAccount(userId) {
      await request<void>('POST', adminUserPath(userId, 'delete'));
    },

    async listBoards() {
      return (await request<BoardListResponse>('GET', '/api/boards')).boards;
    },
    async createBoard(name) {
      return request<BoardSummary>('POST', '/api/boards', { name });
    },
    async renameBoard(boardId, name) {
      return request<BoardSummary>('PATCH', boardPath(boardId), { name });
    },
    async deleteBoard(boardId) {
      await request<void>('DELETE', boardPath(boardId));
    },
    async listMembers(boardId) {
      return (await request<MemberListResponse>('GET', boardPath(boardId, '/members'))).members;
    },
    async inviteMember(boardId, handle) {
      return request<Member>('POST', boardPath(boardId, '/invites'), { handle });
    },
    async removeMember(boardId, userId) {
      await request<void>('DELETE', boardPath(boardId, `/members/${checkId(userId, 'de pessoa')}`));
    },
    async listInvites() {
      return (await request<InviteListResponse>('GET', '/api/invites')).invites;
    },
    async acceptInvite(boardId) {
      return request<BoardSummary>('POST', invitePath(boardId, 'accept'));
    },
    async declineInvite(boardId) {
      await request<void>('POST', invitePath(boardId, 'decline'));
    },
  };
}

/** O detalhe de um erro da API (primeiro problema de validação ou a mensagem), ou null. */
export function errorDetail(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  return error.issues[0]?.message || error.message || null;
}

/** Mensagem para a interface: "fallback. detalhe" (primeiro problema de validação ou a mensagem da API). */
export function describeError(error: unknown, fallback: string): string {
  const detail = errorDetail(error);
  return detail ? `${fallback}. ${detail}` : fallback;
}
