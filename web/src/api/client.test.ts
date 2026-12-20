// @vitest-environment node
import { emptyDoc, type Task } from '@quadro/shared';
import { describe, expect, it } from 'vitest';
import {
  ApiError,
  NETWORK_MESSAGE,
  RATE_LIMITED_MESSAGE,
  UNKNOWN_MESSAGE,
  createApiClient,
  describeError,
  errorDetail,
  type FetchLike,
} from './client';

const task: Task = {
  id: 5,
  title: 'Estudar',
  color: 'azul',
  content: emptyDoc(),
  day: null,
  slot: null,
  span: 1,
  deckOrder: 0,
  boardId: 1,
  createdAt: '2026-11-13T12:00:00.000Z',
  updatedAt: '2026-11-13T12:00:00.000Z',
};

interface Call {
  url: string;
  init: RequestInit;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function recorder(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return respond(call);
  };
  return { calls, fetch };
}

const headersOf = (call: Call | undefined) => (call?.init.headers ?? {}) as Record<string, string>;

describe('createApiClient', () => {
  it('listTasks faz GET no quadro, sem corpo, sem Content-Type e sem o header de mutação', async () => {
    const { calls, fetch } = recorder(() => json({ tasks: [task] }));
    const snapshot = await createApiClient({ fetch }).listTasks(1);
    expect(snapshot).toEqual({ tasks: [task], version: null });
    expect(calls[0]?.url).toBe('/api/boards/1/tasks');
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0])).toEqual({ Accept: 'application/json' });
    expect(calls[0]?.init.credentials).toBe('same-origin');
    expect(calls[0]?.init.cache).toBe('no-store');
  });

  it('createTask faz POST no quadro com JSON e X-Quadro-Client', async () => {
    const { calls, fetch } = recorder(() => json(task, 201));
    const created = await createApiClient({ fetch }).createTask(7, { title: 'Estudar', color: 'azul' });
    expect(created).toEqual({ data: task, version: null });
    expect(calls[0]?.url).toBe('/api/boards/7/tasks');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe(JSON.stringify({ title: 'Estudar', color: 'azul' }));
    expect(headersOf(calls[0])).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Quadro-Client': '1',
    });
  });

  it('updateTask faz PATCH em /api/tasks/:id', async () => {
    const { calls, fetch } = recorder(() => json({ ...task, title: 'Novo' }));
    const updated = await createApiClient({ fetch }).updateTask(5, { title: 'Novo' });
    expect(updated.data.title).toBe('Novo');
    expect(calls[0]?.url).toBe('/api/tasks/5');
    expect(calls[0]?.init.method).toBe('PATCH');
  });

  it('deleteTask faz DELETE sem corpo nem Content-Type e aceita 204', async () => {
    const { calls, fetch } = recorder(() => new Response(null, { status: 204 }));
    await expect(createApiClient({ fetch }).deleteTask(5)).resolves.toEqual({ version: null });
    expect(calls[0]?.url).toBe('/api/tasks/5');
    expect(calls[0]?.init.method).toBe('DELETE');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0])).toEqual({ Accept: 'application/json', 'X-Quadro-Client': '1' });
  });

  it('moveTask faz PUT em /position com { to } e devolve a lista', async () => {
    const { calls, fetch } = recorder(() => json({ tasks: [task] }));
    const moved = await createApiClient({ fetch }).moveTask(5, { kind: 'cell', day: 1, slot: 2 });
    expect(moved).toEqual({ tasks: [task], version: null });
    expect(calls[0]?.url).toBe('/api/tasks/5/position');
    expect(calls[0]?.init.method).toBe('PUT');
    expect(calls[0]?.init.body).toBe(JSON.stringify({ to: { kind: 'cell', day: 1, slot: 2 } }));
  });

  it('resetBoard faz POST no quadro, sem corpo nem Content-Type', async () => {
    const { calls, fetch } = recorder(() => json({ tasks: [], moved: 0 }));
    await expect(createApiClient({ fetch }).resetBoard(3)).resolves.toEqual({ tasks: [], moved: 0, version: null });
    expect(calls[0]?.url).toBe('/api/boards/3/reset');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0])).toEqual({ Accept: 'application/json', 'X-Quadro-Client': '1' });
  });

  it('lê a versão do quadro do header X-Quadro-Board-Version, inclusive no 204', async () => {
    const versioned = (body: unknown, version: string, status = 200) =>
      new Response(body === null ? null : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', 'X-Quadro-Board-Version': version },
      });
    const api = (respond: () => Response) => createApiClient({ fetch: recorder(respond).fetch });
    await expect(api(() => versioned({ tasks: [task] }, '7')).listTasks(1)).resolves.toEqual({ tasks: [task], version: 7 });
    await expect(api(() => versioned(task, '0', 201)).createTask(1, { title: 'x' })).resolves.toEqual({ data: task, version: 0 });
    await expect(api(() => versioned(task, '12')).updateTask(5, { title: 'x' })).resolves.toEqual({ data: task, version: 12 });
    await expect(api(() => versioned(null, '9', 204)).deleteTask(5)).resolves.toEqual({ version: 9 });
    await expect(api(() => versioned({ tasks: [] }, '3')).moveTask(5, { kind: 'deck' })).resolves.toEqual({ tasks: [], version: 3 });
    await expect(api(() => versioned({ tasks: [], moved: 0 }, '4')).resetBoard(1)).resolves.toEqual({
      tasks: [],
      moved: 0,
      version: 4,
    });
  });

  it('versão inválida no header vira null (o cache refaz o GET no próximo evento)', async () => {
    for (const raw of ['', '-1', '1.5', '01', 'abc', '1e3', '9999999999999999']) {
      const { fetch } = recorder(
        () => new Response(JSON.stringify({ tasks: [] }), { headers: { 'X-Quadro-Board-Version': raw } }),
      );
      await expect(createApiClient({ fetch }).listTasks(1), raw).resolves.toEqual({ tasks: [], version: null });
    }
  });

  it('listCalendarEvents faz GET com X-Quadro-Client e a semana na query', async () => {
    const week = { enabled: true, events: [{ id: 'a', title: 'Dentista', start: 's', end: 'e', allDay: false }] };
    const { calls, fetch } = recorder(() => json(week));
    await expect(createApiClient({ fetch }).listCalendarEvents('2026-11-16')).resolves.toEqual(week);
    expect(calls[0]?.url).toBe('/api/calendar/events?week=2026-11-16');
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0])).toEqual({ Accept: 'application/json', 'X-Quadro-Client': '1' });
  });

  it('listCalendarEvents recusa semana que não é segunda sem chamar a rede', async () => {
    const { calls, fetch } = recorder(() => json({}));
    await expect(createApiClient({ fetch }).listCalendarEvents('2026-11-17')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createApiClient({ fetch }).listCalendarEvents('x&y=1')).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(calls).toHaveLength(0);
  });

  it('listCalendarEvents normaliza resposta fora do formato', async () => {
    const { fetch } = recorder(() => json({ enabled: 'sim', events: 'nada' }));
    await expect(createApiClient({ fetch }).listCalendarEvents('2026-11-16')).resolves.toEqual({ enabled: false, events: [] });
  });

  it('usa o baseUrl', async () => {
    const { calls, fetch } = recorder(() => json({ tasks: [] }));
    await createApiClient({ fetch, baseUrl: 'http://127.0.0.1:3001' }).listTasks(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:3001/api/boards/1/tasks');
  });

  it('rejeita id inválido sem chamar a rede', async () => {
    const { calls, fetch } = recorder(() => json({}));
    const api = createApiClient({ fetch });
    for (const id of [0, -1, 1.5, Number.NaN]) {
      await expect(api.deleteTask(id)).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(api.listTasks(id)).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(api.acceptInvite(id)).rejects.toMatchObject({ code: 'VALIDATION' });
      await expect(api.removeMember(1, id)).rejects.toMatchObject({ code: 'VALIDATION' });
    }
    expect(calls).toHaveLength(0);
  });
});

describe('conta, quadros e convites', () => {
  const ME = { user: { id: 1, handle: 'ana_01', displayName: 'Ana', role: 'user', personalBoardId: 2 }, pendingProfile: null };
  const BOARD = { id: 9, name: 'Equipe', kind: 'group', role: 'owner' };
  const MEMBER = { userId: 4, handle: 'bia_02', displayName: 'Bia', role: 'editor', status: 'invited' };
  const READ_HEADERS = { Accept: 'application/json' };
  const MUTATION_HEADERS = { Accept: 'application/json', 'X-Quadro-Client': '1' };
  const JSON_MUTATION_HEADERS = { ...MUTATION_HEADERS, 'Content-Type': 'application/json' };

  type Api = ReturnType<typeof createApiClient>;
  type Case = [string, (api: Api) => Promise<unknown>, unknown, string, string, unknown, Record<string, string>];
  const cases: Case[] = [
    ['getMe', (api) => api.getMe(), ME, 'GET', '/api/me', undefined, READ_HEADERS],
    ['getAuthMethods', (api) => api.getAuthMethods(), { google: true, dev: false }, 'GET', '/api/auth/methods', undefined, READ_HEADERS],
    ['devLogin', (api) => api.devLogin('ana@example.com'), ME, 'POST', '/api/auth/dev/login', { email: 'ana@example.com' }, JSON_MUTATION_HEADERS],
    [
      'createProfile',
      (api) => api.createProfile({ username: 'ana', displayName: 'Ana' }),
      ME,
      'POST',
      '/api/me/profile',
      { username: 'ana', displayName: 'Ana' },
      JSON_MUTATION_HEADERS,
    ],
    ['listBoards', (api) => api.listBoards(), { boards: [BOARD] }, 'GET', '/api/boards', undefined, READ_HEADERS],
    ['createBoard', (api) => api.createBoard('Equipe'), BOARD, 'POST', '/api/boards', { name: 'Equipe' }, JSON_MUTATION_HEADERS],
    ['renameBoard', (api) => api.renameBoard(9, 'Time'), BOARD, 'PATCH', '/api/boards/9', { name: 'Time' }, JSON_MUTATION_HEADERS],
    ['listMembers', (api) => api.listMembers(9), { members: [MEMBER] }, 'GET', '/api/boards/9/members', undefined, READ_HEADERS],
    ['inviteMember', (api) => api.inviteMember(9, 'bia_02'), MEMBER, 'POST', '/api/boards/9/invites', { handle: 'bia_02' }, JSON_MUTATION_HEADERS],
    ['listInvites', (api) => api.listInvites(), { invites: [] }, 'GET', '/api/invites', undefined, READ_HEADERS],
    ['acceptInvite', (api) => api.acceptInvite(9), BOARD, 'POST', '/api/invites/9/accept', undefined, MUTATION_HEADERS],
    [
      'getInfo',
      (api) => api.getInfo(),
      { contactEmail: 'contato@example.com', operatorName: 'Operador' },
      'GET',
      '/api/info',
      undefined,
      READ_HEADERS,
    ],
    // A lista do admin grava auditoria: o header do cliente vai também no GET.
    ['listAccounts', (api) => api.listAccounts(), { users: [] }, 'GET', '/api/admin/users', undefined, MUTATION_HEADERS],
  ];

  it.each(cases)('%s chama a rota certa', async (_name, call, response, method, url, body, headers) => {
    const { calls, fetch } = recorder(() => json(response));
    await call(createApiClient({ fetch }));
    expect(calls[0]?.init.method).toBe(method);
    expect(calls[0]?.url).toBe(url);
    expect(calls[0]?.init.body).toBe(body === undefined ? undefined : JSON.stringify(body));
    expect(headersOf(calls[0])).toEqual(headers);
  });

  it('as listas devolvem só o array', async () => {
    const boards = recorder(() => json({ boards: [BOARD] }));
    await expect(createApiClient({ fetch: boards.fetch }).listBoards()).resolves.toEqual([BOARD]);
    const members = recorder(() => json({ members: [MEMBER] }));
    await expect(createApiClient({ fetch: members.fetch }).listMembers(9)).resolves.toEqual([MEMBER]);
  });

  it.each<[string, (api: Api) => Promise<void>, string, string]>([
    ['logout', (api) => api.logout(), 'POST', '/api/auth/logout'],
    ['deleteBoard', (api) => api.deleteBoard(9), 'DELETE', '/api/boards/9'],
    ['removeMember', (api) => api.removeMember(9, 4), 'DELETE', '/api/boards/9/members/4'],
    ['declineInvite', (api) => api.declineInvite(9), 'POST', '/api/invites/9/decline'],
    ['deleteAccount', (api) => api.deleteAccount(), 'DELETE', '/api/me'],
    ['setAccountStatus (desativar)', (api) => api.setAccountStatus(4, 'disabled'), 'POST', '/api/admin/users/4/disable'],
    ['setAccountStatus (reativar)', (api) => api.setAccountStatus(4, 'active'), 'POST', '/api/admin/users/4/enable'],
    ['deleteDisabledAccount', (api) => api.deleteDisabledAccount(4), 'POST', '/api/admin/users/4/delete'],
  ])('%s vai sem corpo nem Content-Type e aceita 204', async (_name, call, method, url) => {
    const { calls, fetch } = recorder(() => new Response(null, { status: 204 }));
    await expect(call(createApiClient({ fetch }))).resolves.toBeUndefined();
    expect(calls[0]?.init.method).toBe(method);
    expect(calls[0]?.url).toBe(url);
    expect(calls[0]?.init.body).toBeUndefined();
    expect(headersOf(calls[0])).toEqual(MUTATION_HEADERS);
  });

  it('a lista de contas devolve só o array, e id de pessoa inválido nem chega à rede', async () => {
    const user = { id: 4, handle: 'bia_02', email: 'bia@example.com', status: 'active', lastSeenAt: '2026-11-19T12:00:00.000Z' };
    const accounts = recorder(() => json({ users: [user] }));
    await expect(createApiClient({ fetch: accounts.fetch }).listAccounts()).resolves.toEqual([user]);
    const none = recorder(() => json({}));
    await expect(createApiClient({ fetch: none.fetch }).setAccountStatus(0, 'disabled')).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createApiClient({ fetch: none.fetch }).deleteDisabledAccount(1.5)).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(none.calls).toEqual([]);
  });

  it('401 vira ApiError UNAUTHENTICATED', async () => {
    const { fetch } = recorder(() => json({ error: { code: 'UNAUTHENTICATED', message: 'Entre para continuar' } }, 401));
    await expect(createApiClient({ fetch }).listBoards()).rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
  });
});

describe('erros', () => {
  it('converte o corpo de erro da API em ApiError', async () => {
    const { fetch } = recorder(() =>
      json(
        {
          error: {
            code: 'VALIDATION',
            message: 'Dados inválidos',
            issues: [{ path: 'title', message: 'Informe um título' }, { bogus: true }],
          },
        },
        400,
      ),
    );
    const error = await createApiClient({ fetch })
      .createTask(1, { title: '' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION',
      message: 'Dados inválidos',
      issues: [{ path: 'title', message: 'Informe um título' }],
    });
  });

  it('resposta de erro fora do formato vira UNKNOWN com mensagem genérica', async () => {
    const { fetch } = recorder(() => new Response('<html>502</html>', { status: 502 }));
    await expect(createApiClient({ fetch }).listTasks(1)).rejects.toMatchObject({
      status: 502,
      code: 'UNKNOWN',
      message: UNKNOWN_MESSAGE,
    });
  });

  it('429 sem o corpo da API vira RATE_LIMITED; com o corpo, vale a mensagem do servidor', async () => {
    const bare = recorder(() => new Response('Too Many Requests', { status: 429 }));
    await expect(createApiClient({ fetch: bare.fetch }).listTasks(1)).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: RATE_LIMITED_MESSAGE,
    });
    const body = recorder(() => json({ error: { code: 'RATE_LIMITED', message: 'Calma aí' } }, 429));
    await expect(createApiClient({ fetch: body.fetch }).listTasks(1)).rejects.toMatchObject({ code: 'RATE_LIMITED', message: 'Calma aí' });
  });

  it('falha de rede vira NETWORK', async () => {
    const fetch: FetchLike = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(createApiClient({ fetch }).listTasks(1)).rejects.toMatchObject({
      status: 0,
      code: 'NETWORK',
      message: NETWORK_MESSAGE,
    });
  });

  it('resposta 200 sem corpo é inválida', async () => {
    const { fetch } = recorder(() => new Response('', { status: 200 }));
    await expect(createApiClient({ fetch }).listTasks(1)).rejects.toMatchObject({ code: 'UNKNOWN' });
  });
});

describe('describeError', () => {
  it('usa o primeiro problema de validação', () => {
    const error = new ApiError(400, 'VALIDATION', 'Dados inválidos', [{ path: 'title', message: 'Título longo' }]);
    expect(describeError(error, 'Não foi possível salvar a tarefa')).toBe('Não foi possível salvar a tarefa. Título longo');
  });

  it('usa a mensagem da API sem problemas detalhados', () => {
    const error = new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Conteúdo grande demais para salvar');
    expect(describeError(error, 'Não foi possível salvar a tarefa')).toBe(
      'Não foi possível salvar a tarefa. Conteúdo grande demais para salvar',
    );
  });

  it('erro desconhecido mostra só o texto padrão', () => {
    expect(describeError(new Error('stack interna'), 'Não foi possível mover a tarefa')).toBe(
      'Não foi possível mover a tarefa',
    );
  });
});

describe('errorDetail', () => {
  it('devolve só o detalhe da API, sem texto padrão', () => {
    expect(errorDetail(new ApiError(409, 'CONFLICT', 'Esse horário já está ocupado'))).toBe('Esse horário já está ocupado');
    const invalid = new ApiError(400, 'VALIDATION', 'Dados inválidos', [{ path: 'span', message: 'A tarefa não cabe até 22:00' }]);
    expect(errorDetail(invalid)).toBe('A tarefa não cabe até 22:00');
  });

  it('erro de fora da API não vaza a mensagem interna', () => {
    expect(errorDetail(new Error('stack interna'))).toBeNull();
    expect(errorDetail('texto')).toBeNull();
  });
});
