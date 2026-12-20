import { connect as netConnect } from 'node:net';
import { performance } from 'node:perf_hooks';
import { WS_MAX_CLIENT_MESSAGE_BYTES, type MeResponse, type PresenceUser, type Task } from '@quadro/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type CreateTestAppOptions, type TestApp, type TestClient } from '../../test/helpers/testApp';
import { listen, openSocket, rawExchange, upgradeRequest, upgradeStatus, type TestSocket } from '../../test/helpers/wsClient';
import { DEFAULT_PRESENCE_FLUSH_MS } from './presence';
import {
  CLOSE_TIMEOUT_MS,
  DEFAULT_PRESENCE_PER_SECOND,
  DEFAULT_PRESENCE_PER_USER_PER_SECOND,
  DEFAULT_SUBS_PER_MINUTE,
  DEFAULT_TASK_CHECKS_PER_MINUTE,
  TASK_CHECK_CACHE_SIZE,
} from './wsServer';

/** O app do teste em andamento (o afterEach fecha, salvo se o teste já fechou). */
let current: TestApp | null = null;
const sockets: TestSocket[] = [];

async function start(options: CreateTestAppOptions = {}): Promise<{ t: TestApp; port: number }> {
  const t = await createTestApp(options);
  current = t;
  return { t, port: await listen(t) };
}

async function open(port: number, cookie: string, extra: Parameters<typeof openSocket>[1] = {}): Promise<TestSocket> {
  const socket = await openSocket(port, { cookie, ...extra });
  sockets.push(socket);
  return socket;
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.ws.terminate();
  if (current) await current.close();
  current = null;
});

/** Espera uma condição do servidor (o fechamento do socket é assíncrono do lado de lá). */
async function eventually(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!check()) {
    if (performance.now() > deadline) throw new Error('a condição não aconteceu');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const sessionCount = (app: TestApp) => (app.temp.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n;

/** Sessão de quem ainda não criou o perfil (o primeiro acesso). */
async function pendingCookie(app: TestApp, email: string): Promise<string> {
  const login = await app.anonymous('POST', '/api/auth/dev/login', { email });
  expect((login.json() as MeResponse).user).toBeNull();
  const session = login.cookies.find((c) => c.name === 'quadro_session');
  return `quadro_session=${session?.value ?? ''}`;
}

describe('upgrade: borda fechada', () => {
  it('só o caminho /ws exato abre; qualquer outro é 404, inclusive com query, barra dupla e forma absoluta', async () => {
    const { t, port } = await start();
    for (const path of ['/ws?x=1', '//ws', 'http://evil/ws', '/WS', '/ws/', '/api/ws', '/', '/ws#x']) {
      expect(await rawExchange(port, upgradeRequest({ path, extra: [`Cookie: ${t.cookie}`] })), path).toBe(
        'HTTP/1.1 404 Not Found',
      );
    }
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(101);
  });

  it('o servidor tem um só ouvinte de upgrade', async () => {
    const { t } = await start();
    expect(t.app.server.listenerCount('upgrade')).toBe(1);
  });

  it('outro protocolo ou outro método dá 400, antes de ler o cookie', async () => {
    const { t, port } = await start();
    // Conta desativada: se o cookie fosse lido, a sessão seria apagada (é o efeito do resolvedor).
    t.temp.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(t.userId);
    const before = sessionCount(t);
    expect(await rawExchange(port, upgradeRequest({ upgrade: 'h2c', extra: [`Cookie: ${t.cookie}`] }))).toBe(
      'HTTP/1.1 400 Bad Request',
    );
    expect(await rawExchange(port, upgradeRequest({ method: 'POST', extra: [`Cookie: ${t.cookie}`] }))).toBe(
      'HTTP/1.1 400 Bad Request',
    );
    expect(sessionCount(t)).toBe(before);
  });

  it('Host errado, Origin ausente, errada ou "null" dá 403 mesmo com cookie válido, sem ler a sessão', async () => {
    const { t, port } = await start();
    t.temp.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(t.userId);
    const before = sessionCount(t);
    expect(await upgradeStatus(port, { cookie: t.cookie, host: 'evil.example.com:3001' })).toBe(403);
    expect(await upgradeStatus(port, { cookie: t.cookie, host: '192.168.0.10:3001' })).toBe(403);
    expect(await upgradeStatus(port, { cookie: t.cookie, origin: null })).toBe(403);
    expect(await upgradeStatus(port, { cookie: t.cookie, origin: 'http://evil.example.com' })).toBe(403);
    expect(await upgradeStatus(port, { cookie: t.cookie, origin: 'null' })).toBe(403);
    expect(sessionCount(t)).toBe(before);
    // Com tudo certo, a sessão é lida: a conta desativada dá 401 e a sessão some.
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(401);
    expect(sessionCount(t)).toBe(before - 1);
  });

  it('sem sessão dá 401; perfil por criar dá 403', async () => {
    const { t, port } = await start();
    expect(await upgradeStatus(port, {})).toBe(401);
    expect(await upgradeStatus(port, { cookie: 'quadro_session=nao-e-um-token' })).toBe(401);
    expect(await upgradeStatus(port, { cookie: await pendingCookie(t, 'nova@example.com') })).toBe(403);
  });

  it('o cliente que derruba a conexão logo depois dos headers não derruba o servidor', async () => {
    const { t, port } = await start();
    const requests = [
      upgradeRequest({ path: '/x' }),
      upgradeRequest({ upgrade: 'h2c' }),
      upgradeRequest({ extra: [`Cookie: ${t.cookie}`] }),
      upgradeRequest(),
    ];
    for (const request of requests) {
      await new Promise<void>((resolve) => {
        const socket = netConnect(port, '127.0.0.1', () => {
          socket.write(request);
          socket.resetAndDestroy();
          resolve();
        });
        socket.on('error', () => undefined);
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await t.request('GET', '/api/health')).statusCode).toBe(200);
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(101);
  });
});

describe('limites e tetos do upgrade', () => {
  it('limite de upgrades por sessão', async () => {
    const { t, port } = await start({ rateLimits: { wsUpgradeSession: { limit: 2, windowMs: 60_000 } } });
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(101);
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(101);
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(429);
    const other = await t.signIn('outra@example.com');
    expect(await upgradeStatus(port, { cookie: other.cookie })).toBe(101);
  });

  it('no 127.0.0.1 não há limite por IP: mais upgrades que o limite de IP passam, de sessões diferentes', async () => {
    const { t, port } = await start();
    for (let i = 0; i < 61; i++) {
      const person = await t.signIn(`p${i}@example.com`, { username: `pessoa${i}`, displayName: `P${i}` });
      expect(await upgradeStatus(port, { cookie: person.cookie }), String(i)).toBe(101);
    }
  });

  it('atrás do proxy, o limite por IP usa o X-Forwarded-For do proxy', async () => {
    const origin = 'https://quadro.example.com';
    const { t, port } = await start({
      publicOrigin: origin,
      rateLimits: { wsUpgradeIp: { limit: 2, windowMs: 60_000 } },
    });
    const from = (ip: string) => ({ cookie: t.cookie, host: 'quadro.example.com', origin, headers: { 'x-forwarded-for': ip } });
    expect(await upgradeStatus(port, from('1.2.3.4'))).toBe(101);
    expect(await upgradeStatus(port, from('1.2.3.4'))).toBe(101);
    expect(await upgradeStatus(port, from('1.2.3.4'))).toBe(429);
    // A entrada da esquerda é forjável: só a mais à direita conta.
    expect(await upgradeStatus(port, from('5.6.7.8, 1.2.3.4'))).toBe(429);
    expect(await upgradeStatus(port, from('5.6.7.8'))).toBe(101);
  });

  it('teto por sessão conta os sockets que ainda não assinaram nada (B1), e a vaga volta ao fechar', async () => {
    const { t, port } = await start({ realtime: { connections: { perSession: 2 } } });
    const a = await open(port, t.cookie);
    await open(port, t.cookie);
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(429);
    await a.close();
    await eventually(() => t.app.realtime.registry.size() === 1);
    expect(await upgradeStatus(port, { cookie: t.cookie })).toBe(101);
  });

  it('teto por pessoa soma as sessões dela; teto total vale para todos', async () => {
    const { t, port } = await start({ realtime: { connections: { perUser: 3, total: 4 } } });
    const second = await t.signIn('admin@example.com');
    await open(port, t.cookie);
    await open(port, t.cookie);
    await open(port, second.cookie);
    expect(await upgradeStatus(port, { cookie: second.cookie })).toBe(429);
    const bia = await t.signIn('bia@example.com');
    await open(port, bia.cookie);
    expect(await upgradeStatus(port, { cookie: bia.cookie })).toBe(429);
  });

  it('os contadores voltam a zero depois de fechar e de derrubar', async () => {
    const { t, port } = await start();
    const a = await open(port, t.cookie);
    const b = await open(port, t.cookie);
    expect(t.app.realtime.registry.size()).toBe(2);
    await a.close();
    b.ws.terminate();
    await eventually(() => t.app.realtime.registry.size() === 0);
  });

  it('atrás do proxy, teto de conexões simultâneas por IP', async () => {
    const origin = 'https://quadro.example.com';
    const { t, port } = await start({ publicOrigin: origin, realtime: { connections: { perIp: 1 } } });
    const from = (ip: string) => ({ cookie: t.cookie, host: 'quadro.example.com', origin, headers: { 'x-forwarded-for': ip } });
    await open(port, t.cookie, from('1.2.3.4'));
    expect(await upgradeStatus(port, from('1.2.3.4'))).toBe(429);
    expect(await upgradeStatus(port, from('5.6.7.8'))).toBe(101);
  });
});

describe('assinatura e eventos', () => {
  it('sub de um quadro de que a pessoa é membro recebe ready com a versão atual, em frame de texto', async () => {
    const { t, port } = await start();
    const version = Number((await t.request('GET', `/api/boards/${t.boardId}/tasks`)).headers['x-quadro-board-version']);
    const socket = await open(port, t.cookie);
    const binary: boolean[] = [];
    socket.ws.on('message', (_data, isBinary) => binary.push(isBinary));
    expect(await socket.sub(t.boardId)).toEqual({ t: 'ready', boardId: t.boardId, version });
    await t.request('POST', `/api/boards/${t.boardId}/tasks`, { title: 'Texto' });
    expect(await socket.next()).toMatchObject({ t: 'task.created' });
    // O `ready`, a foto do online (Fase 3b.1) e o evento: todos em frame de texto.
    expect(binary).toEqual([false, false, false]);
    expect(socket.presence).toEqual([{ t: 'online', boardId: t.boardId, userIds: [t.userId] }]);
    expect(socket.invalid).toEqual([]);
  });

  it('sub de quadro alheio ou inexistente fecha com 4004, sem derrubar o servidor', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const group = (await bia.request('POST', '/api/boards', { name: 'Da Bia' })).json() as { id: number };
    const a = await open(port, t.cookie);
    await expect(a.sub(group.id)).rejects.toThrow('fechou 4004');
    const b = await open(port, t.cookie);
    await expect(b.sub(99999)).rejects.toThrow('fechou 4004');
    expect((await t.request('GET', '/api/health')).statusCode).toBe(200);
  });

  it('cada mutação vira exatamente um evento, com version + 1; um 409 não publica', async () => {
    const { t, port } = await start();
    const socket = await open(port, t.cookie);
    const ready = await socket.sub(t.boardId);
    const v0 = (ready as { version: number }).version;

    const created = (await t.request('POST', `/api/boards/${t.boardId}/tasks`, { title: 'A', position: { kind: 'cell', day: 0, slot: 0 } })).json() as Task;
    expect(await socket.next()).toEqual({ t: 'task.created', boardId: t.boardId, task: created, version: v0 + 1 });

    const conflict = await t.request('POST', `/api/boards/${t.boardId}/tasks`, { title: 'B', position: { kind: 'cell', day: 0, slot: 0 } });
    expect(conflict.statusCode).toBe(409);

    const patched = (await t.request('PATCH', `/api/tasks/${created.id}`, { title: 'A2' })).json() as Task;
    expect(await socket.next()).toEqual({ t: 'task.updated', boardId: t.boardId, task: patched, version: v0 + 2 });

    await t.request('PUT', `/api/tasks/${created.id}/position`, { to: { kind: 'cell', day: 1, slot: 2 } });
    expect(await socket.next()).toEqual({
      t: 'positions',
      boardId: t.boardId,
      changes: [{ id: created.id, day: 1, slot: 2, deckOrder: null }],
      version: v0 + 3,
    });

    await t.request('POST', `/api/boards/${t.boardId}/reset`);
    expect(await socket.next()).toMatchObject({ t: 'positions', version: v0 + 4 });

    await t.request('DELETE', `/api/tasks/${created.id}`);
    expect(await socket.next()).toEqual({ t: 'task.deleted', boardId: t.boardId, id: created.id, version: v0 + 5 });
    expect(socket.invalid).toEqual([]);
    expect(socket.events).toHaveLength(6);
  });

  it('o evento chega a todos os inscritos no quadro e a mais ninguém', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const mine = await open(port, t.cookie);
    const again = await open(port, t.cookie);
    const hers = await open(port, bia.cookie);
    await mine.sub(t.boardId);
    await again.sub(t.boardId);
    await hers.sub(bia.boardId);
    await t.request('POST', `/api/boards/${t.boardId}/tasks`, { title: 'Só minha' });
    expect(await mine.next()).toMatchObject({ t: 'task.created' });
    expect(await again.next()).toMatchObject({ t: 'task.created' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(hers.events.map((e) => e.t)).toEqual(['ready']);
  });

  it('um sub novo troca o quadro assinado', async () => {
    const { t, port } = await start();
    const group = (await t.request('POST', '/api/boards', { name: 'Grupo' })).json() as { id: number };
    const socket = await open(port, t.cookie);
    await socket.sub(t.boardId);
    await socket.sub(group.id);
    await t.request('POST', `/api/boards/${t.boardId}/tasks`, { title: 'No pessoal' });
    await t.request('POST', `/api/boards/${group.id}/tasks`, { title: 'No grupo' });
    expect(await socket.next()).toMatchObject({ t: 'task.created', boardId: group.id });
  });
});

/** Grupo do admin com a pessoa como editora (convite e aceite pela API). */
async function groupWith(t: TestApp, member: TestClient, name = 'Equipe'): Promise<number> {
  const group = (await t.request('POST', '/api/boards', { name })).json() as { id: number };
  expect((await t.request('POST', `/api/boards/${group.id}/invites`, { handle: member.handle })).statusCode).toBe(201);
  expect((await member.request('POST', `/api/invites/${group.id}/accept`)).statusCode).toBe(200);
  return group.id;
}

/** Espera um pouco e confere que nada mais chegou (para provar a ausência de evento). */
async function quiet(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}

describe('revogação e members.changed', () => {
  it('removida do grupo: 4003 na hora, nenhum evento depois; os outros recebem members.changed', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const groupId = await groupWith(t, bia);
    const owner = await open(port, t.cookie);
    await owner.sub(groupId);
    const hers = await open(port, bia.cookie);
    await hers.sub(groupId);
    const hersElsewhere = await open(port, bia.cookie);
    await hersElsewhere.sub(bia.boardId);

    expect((await t.request('DELETE', `/api/boards/${groupId}/members/${bia.userId}`)).statusCode).toBe(204);
    expect(await hers.closed).toBe(4003);
    expect(await owner.next()).toEqual({ t: 'members.changed', boardId: groupId });
    await t.request('POST', `/api/boards/${groupId}/tasks`, { title: 'Depois da saída' });
    expect(await owner.next()).toMatchObject({ t: 'task.created' });
    expect(hers.events.map((e) => e.t)).toEqual(['ready']);
    expect(hersElsewhere.ws.readyState).toBe(hersElsewhere.ws.OPEN);
    // E não volta a assinar: o sub dá 4004.
    const retry = await open(port, bia.cookie);
    await expect(retry.sub(groupId)).rejects.toThrow('fechou 4004');
  });

  it('saiu do grupo: as abas dela no quadro fecham com 4003, e o dono recebe members.changed', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const groupId = await groupWith(t, bia);
    const owner = await open(port, t.cookie);
    await owner.sub(groupId);
    const otherTab = await open(port, bia.cookie);
    await otherTab.sub(groupId);
    expect((await bia.request('DELETE', `/api/boards/${groupId}/members/${bia.userId}`)).statusCode).toBe(204);
    expect(await otherTab.closed).toBe(4003);
    expect(await owner.next()).toEqual({ t: 'members.changed', boardId: groupId });
  });

  it('quadro apagado: quem estava nele fecha com 4004', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const groupId = await groupWith(t, bia);
    const hers = await open(port, bia.cookie);
    await hers.sub(groupId);
    expect((await t.request('DELETE', `/api/boards/${groupId}`)).statusCode).toBe(204);
    expect(await hers.closed).toBe(4004);
  });

  it('logout fecha com 4001 as conexões da sessão, inclusive as que não assinaram nada; outra sessão fica', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const otherSession = await t.signIn('bia@example.com');
    const subscribed = await open(port, bia.cookie);
    await subscribed.sub(bia.boardId);
    const idle = await open(port, bia.cookie);
    const kept = await open(port, otherSession.cookie);
    await eventually(() => t.app.realtime.registry.size() === 3);
    expect((await bia.request('POST', '/api/auth/logout')).statusCode).toBe(204);
    expect(await subscribed.closed).toBe(4001);
    expect(await idle.closed).toBe(4001);
    expect(kept.ws.readyState).toBe(kept.ws.OPEN);
  });

  it('login por cima da sessão anterior fecha as conexões dela com 4001', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const before = await open(port, bia.cookie);
    await before.sub(bia.boardId);
    expect((await bia.request('POST', '/api/auth/dev/login', { email: 'bia@example.com' })).statusCode).toBe(200);
    expect(await before.closed).toBe(4001);
  });

  it('o admin desativa: 4001 em todas as conexões da pessoa; apagar depois avisa o grupo que ficou', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const second = await t.signIn('bia@example.com');
    const groupId = await groupWith(t, bia);
    const owner = await open(port, t.cookie);
    await owner.sub(groupId);
    const a = await open(port, bia.cookie);
    await a.sub(groupId);
    const b = await open(port, second.cookie);

    expect((await t.request('POST', `/api/admin/users/${bia.userId}/disable`)).statusCode).toBe(204);
    expect(await a.closed).toBe(4001);
    expect(await b.closed).toBe(4001);
    expect((await t.request('POST', `/api/admin/users/${bia.userId}/delete`)).statusCode).toBe(204);
    expect(await owner.next()).toEqual({ t: 'members.changed', boardId: groupId });
  });

  it('DELETE /api/me: 4001 para quem apagou a conta, e o grupo de que ela era dona avisa quem ficou', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    // O grupo é da Bia, com o admin como editor: ao apagar a conta, ele passa para o admin.
    const group = (await bia.request('POST', '/api/boards', { name: 'Da Bia' })).json() as { id: number };
    expect((await bia.request('POST', `/api/boards/${group.id}/invites`, { handle: t.handle })).statusCode).toBe(201);
    expect((await t.request('POST', `/api/invites/${group.id}/accept`)).statusCode).toBe(200);
    const heir = await open(port, t.cookie);
    await heir.sub(group.id);
    const hers = await open(port, bia.cookie);
    await hers.sub(group.id);

    expect((await bia.request('DELETE', '/api/me')).statusCode).toBe(204);
    expect(await hers.closed).toBe(4001);
    expect(await heir.next()).toEqual({ t: 'members.changed', boardId: group.id });
    expect(heir.ws.readyState).toBe(heir.ws.OPEN);
  });

  it('convidar, aceitar, renomear e recusar avisam members.changed a quem está no quadro', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const cris = await t.signIn('cris@example.com');
    const group = (await t.request('POST', '/api/boards', { name: 'Equipe' })).json() as { id: number };
    const owner = await open(port, t.cookie);
    await owner.sub(group.id);
    const changed = { t: 'members.changed', boardId: group.id };

    await t.request('POST', `/api/boards/${group.id}/invites`, { handle: bia.handle });
    expect(await owner.next()).toEqual(changed);
    await bia.request('POST', `/api/invites/${group.id}/accept`);
    expect(await owner.next()).toEqual(changed);
    await t.request('PATCH', `/api/boards/${group.id}`, { name: 'Equipe nova' });
    expect(await owner.next()).toEqual(changed);
    await t.request('POST', `/api/boards/${group.id}/invites`, { handle: cris.handle });
    expect(await owner.next()).toEqual(changed);
    await cris.request('POST', `/api/invites/${group.id}/decline`);
    expect(await owner.next()).toEqual(changed);
    // Uma recusa sem convite (404) não avisa nada.
    expect((await cris.request('POST', `/api/invites/${group.id}/decline`)).statusCode).toBe(404);
    await quiet();
    expect(owner.events).toHaveLength(6);
    expect(owner.invalid).toEqual([]);
  });
});

describe('mensagens do cliente', () => {
  it('mensagem acima do limite (WS_MAX_CLIENT_MESSAGE_BYTES) fecha com 1009, e o servidor continua de pé', async () => {
    const { t, port } = await start();
    const socket = await open(port, t.cookie);
    socket.send(JSON.stringify({ t: 'sub', boardId: 1, pad: 'x'.repeat(2048) }));
    expect(await socket.closed).toBe(1009);
    expect((await t.request('GET', '/api/health')).statusCode).toBe(200);
  });

  it('o limite é de 256 bytes: um sub válido com espaços passa no limite e cai 1 byte depois', async () => {
    expect(WS_MAX_CLIENT_MESSAGE_BYTES).toBe(256);
    const { t, port } = await start();
    const sub = JSON.stringify({ t: 'sub', boardId: t.boardId });
    // O JSON.parse aceita espaço no fim: sem o limite, as duas seriam válidas.
    const atLimit = await open(port, t.cookie);
    atLimit.send(sub.padEnd(WS_MAX_CLIENT_MESSAGE_BYTES, ' '));
    expect(await atLimit.next()).toMatchObject({ t: 'ready', boardId: t.boardId });
    await atLimit.close();

    const overLimit = await open(port, t.cookie);
    overLimit.send(sub.padEnd(WS_MAX_CLIENT_MESSAGE_BYTES + 1, ' '));
    expect(await overLimit.closed).toBe(1009);
  });

  it('JSON inválido, campo a mais, tipo desconhecido e binário fecham com 4400', async () => {
    const { t, port } = await start();
    for (const [payload, binary] of [
      ['{nao e json', false],
      [JSON.stringify({ t: 'sub', boardId: 1, extra: true }), false],
      [JSON.stringify({ t: 'cursor', day: 0, slot: 0 }), false],
      [JSON.stringify({ t: 'sub', boardId: 1 }), true],
    ] as const) {
      const socket = await open(port, t.cookie);
      socket.send(binary ? Buffer.from(payload) : payload, binary);
      expect(await socket.closed, payload).toBe(4400);
    }
  });

  it('acima do limite de mensagens por minuto fecha com 4008', async () => {
    const { t, port } = await start({ realtime: { subsPerMinute: 3 } });
    const socket = await open(port, t.cookie);
    for (let i = 0; i < 3; i++) await socket.sub(t.boardId);
    socket.send(JSON.stringify({ t: 'sub', boardId: t.boardId }));
    expect(await socket.closed).toBe(4008);
  });

  it('UTF-8 inválido e frame sem máscara fecham só aquele socket, sem derrubar o processo', async () => {
    const { t, port } = await start();
    const socket = await open(port, t.cookie);
    socket.ws.send(Buffer.from([0xc3, 0x28]), { binary: false });
    expect(await socket.closed).toBe(1007);

    // Frame do cliente sem máscara, montado à mão depois do handshake. O servidor
    // responde com um frame de fechamento; o cliente cru encerra a conexão em seguida.
    const status = await new Promise<string>((resolve) => {
      const raw = netConnect(port, '127.0.0.1', () => raw.write(upgradeRequest({ extra: [`Cookie: ${t.cookie}`] })));
      let response = '';
      let sentBadFrame = false;
      raw.on('error', () => undefined);
      raw.on('data', (chunk) => {
        if (sentBadFrame) {
          raw.end();
          return;
        }
        response += chunk.toString('latin1');
        if (response.includes('\r\n\r\n')) {
          sentBadFrame = true;
          raw.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
        }
      });
      raw.on('close', () => resolve(response.split('\r\n')[0] ?? ''));
    });
    expect(status).toBe('HTTP/1.1 101 Switching Protocols');
    expect((await t.request('GET', '/api/health')).statusCode).toBe(200);
  });
});

describe('ping, revalidação e desligamento', () => {
  it('quem não respondeu ao ping cai na varredura seguinte; quem respondeu continua', async () => {
    const { t, port } = await start();
    const quiet = await open(port, t.cookie);
    const alive = await open(port, t.cookie);
    await eventually(() => t.app.realtime.registry.size() === 2);
    const [first] = t.app.realtime.registry.connections();
    if (first) first.alive = false;
    t.app.realtime.sweep();
    expect(await quiet.closed).toBe(1006);
    await eventually(() => t.app.realtime.registry.connections().every((c) => c.alive));
    t.app.realtime.sweep();
    expect(alive.ws.readyState).toBe(alive.ws.OPEN);
  });

  it('a sessão vencida cai na varredura com 4001; a varredura não estende o prazo', async () => {
    let time = Date.parse('2026-11-13T12:00:00.000Z');
    const { t, port } = await start({ now: () => new Date(time) });
    const socket = await open(port, t.cookie);
    await socket.sub(t.boardId);
    const expiresAt = () => (t.temp.db.prepare('SELECT expires_at FROM sessions').all() as Array<{ expires_at: string }>).map((r) => r.expires_at);
    const before = expiresAt();
    time += 29 * 86_400_000;
    t.app.realtime.sweep();
    expect(expiresAt()).toEqual(before);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(socket.ws.readyState).toBe(socket.ws.OPEN);
    time += 2 * 86_400_000;
    t.app.realtime.sweep();
    expect(await socket.closed).toBe(4001);
  });

  it('conta desativada direto no banco cai na varredura e no sub seguinte', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const subscribed = await open(port, bia.cookie);
    await subscribed.sub(bia.boardId);
    const idle = await open(port, bia.cookie);
    t.temp.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(bia.userId);
    await expect(idle.sub(bia.boardId)).rejects.toThrow('fechou 4001');
    t.app.realtime.sweep();
    expect(await subscribed.closed).toBe(4001);
  });

  it('um erro na varredura derruba só aquele socket', async () => {
    const { t, port } = await start();
    const broken = await open(port, t.cookie);
    const ok = await open(port, t.cookie);
    await eventually(() => t.app.realtime.registry.size() === 2);
    const [first] = t.app.realtime.registry.connections();
    if (first) {
      (first.socket as { ping: () => void }).ping = () => {
        throw new Error('falha');
      };
    }
    t.app.realtime.sweep();
    expect(await broken.closed).toBe(1006);
    expect(ok.ws.readyState).toBe(ok.ws.OPEN);
  });

  it('o desligamento fecha todos com 1001 e termina em menos de 1 s', async () => {
    const { t, port } = await start();
    const clients = [await open(port, t.cookie), await open(port, t.cookie), await open(port, t.cookie)];
    await clients[0]?.sub(t.boardId);
    const started = performance.now();
    await t.close();
    const elapsed = performance.now() - started;
    expect(await Promise.all(clients.map((c) => c.closed))).toEqual([1001, 1001, 1001]);
    expect(elapsed).toBeLessThan(1000);
    expect(t.app.server.listenerCount('upgrade')).toBe(0);
    // Já fechado: o afterEach não fecha de novo.
    current = null;
  });
});

describe('conexão fechando (B1 da revisão do código)', () => {
  const sub = (boardId: number) => JSON.stringify({ t: 'sub', boardId });

  it('um sub que chega depois do 4400 não entra no hub', async () => {
    const { t, port } = await start();
    const socket = await open(port, t.cookie);
    socket.send('{x');
    socket.send(sub(t.boardId));
    expect(await socket.closed).toBe(4400);
    await eventually(() => t.app.realtime.registry.size() === 0);
    expect(t.app.realtime.hub.subscribers(t.boardId)).toBe(0);
    expect(socket.events).toEqual([]);
  });

  it('um sub que chega depois do 4004 (quadro alheio) também não', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const socket = await open(port, t.cookie);
    socket.send(sub(bia.boardId));
    socket.send(sub(t.boardId));
    expect(await socket.closed).toBe(4004);
    await eventually(() => t.app.realtime.registry.size() === 0);
    expect(t.app.realtime.hub.subscribers(t.boardId)).toBe(0);
  });

  it('conexões fechadas não ocupam as vagas do quadro: quem chega depois ainda assina', async () => {
    const { t, port } = await start({ realtime: { hub: { maxPerBoard: 2 } } });
    for (let i = 0; i < 3; i++) {
      const socket = await open(port, t.cookie);
      socket.send('{x');
      socket.send(sub(t.boardId));
      expect(await socket.closed).toBe(4400);
    }
    await eventually(() => t.app.realtime.registry.size() === 0);
    const ok = await open(port, t.cookie);
    expect(await ok.sub(t.boardId)).toMatchObject({ t: 'ready', boardId: t.boardId });
  });
});

describe('varredura: vínculo com o quadro (R1 da revisão do código)', () => {
  it('vínculo apagado direto no banco: a varredura fecha com 4004, e nenhum evento do grupo chega depois', async () => {
    const { t, port } = await start();
    const bia = await t.signIn('bia@example.com');
    const group = await groupWith(t, bia);
    const hers = await open(port, bia.cookie);
    await hers.sub(group);
    const mine = await open(port, t.cookie);
    await mine.sub(group);

    t.temp.db.prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?').run(group, bia.userId);
    t.app.realtime.sweep();
    expect(await hers.closed).toBe(4004);

    await t.request('POST', `/api/boards/${group}/tasks`, { title: 'Depois da remoção' });
    expect(await mine.next()).toMatchObject({ t: 'task.created', boardId: group });
    await quiet();
    expect(hers.events.map((e) => e.t)).toEqual(['ready']);
    // Quem continua membro continua conectado.
    expect(mine.ws.readyState).toBe(mine.ws.OPEN);
  });
});

describe('fila de saída com socket real (R2 da revisão do código)', () => {
  it('quem não lê é derrubado quando a fila passa do limite; o outro recebe tudo, em ordem', { timeout: 30_000 }, async () => {
    const { t, port } = await start({ realtime: { hub: { maxBufferedBytes: 64 * 1024 } } });
    const created = (await t.request('POST', `/api/boards/${t.boardId}/tasks`, { title: 'Grande' })).json() as Task;
    const fast = await open(port, t.cookie);
    const slow = await open(port, t.cookie);
    const ready = (await fast.sub(t.boardId)) as { version: number };
    await slow.sub(t.boardId);
    slow.ws.pause();

    // Cada edição troca o conteúdo da mesma tarefa (~32 KiB): o quadro não cresce,
    // mas a fila do socket parado, sim, até passar dos buffers do kernel e do limite.
    const content = (i: number) => ({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `${i} ${'x'.repeat(32 * 1024)}` }] }],
    });
    let sent = 0;
    while (t.app.realtime.registry.size() === 2 && sent < 1000) {
      sent += 1;
      const response = await t.request('PATCH', `/api/tasks/${created.id}`, { content: content(sent) });
      expect(response.statusCode).toBe(200);
    }
    expect(t.app.realtime.registry.size()).toBe(1);
    // Mais algumas depois do corte: o rápido continua recebendo.
    for (let i = 0; i < 5; i++) {
      sent += 1;
      await t.request('PATCH', `/api/tasks/${created.id}`, { content: content(sent) });
    }

    slow.ws.resume();
    expect(await slow.closed).toBe(1006);
    await eventually(() => fast.events.length === 1 + sent, 10_000);
    const versions = fast.events.slice(1).map((e) => (e as { version: number }).version);
    expect(versions).toEqual(Array.from({ length: sent }, (_, i) => ready.version + 1 + i));
    expect(fast.ws.readyState).toBe(fast.ws.OPEN);
  });
});

describe('opções do ws que os tipos não conferem (O4 da revisão do código)', () => {
  it('o socket do servidor leva o closeTimeout de 5 s e não responde ping sozinho', async () => {
    // O `@types/ws` 8.18 não declara o `closeTimeout`: se uma versão nova do `ws`
    // deixar de repassá-lo, só este teste percebe. Lê os campos internos de propósito.
    const { t, port } = await start();
    await open(port, t.cookie);
    const [connection] = t.app.realtime.registry.connections();
    const socket = connection?.socket as unknown as { _closeTimeout?: number; _autoPong?: boolean };
    expect(socket._closeTimeout).toBe(CLOSE_TIMEOUT_MS);
    expect(CLOSE_TIMEOUT_MS).toBe(5000);
    // Com `autoPong: false`, o `ws` nem cria o campo (só o liga quando é true).
    expect(socket._autoPong).toBeFalsy();
  });
});

describe('presença (Fase 3b.1)', () => {
  const cursorMsg = (day: number, slot: number, fx = 0.5, fy = 0.5) => JSON.stringify({ t: 'cursor', at: { day, slot, fx, fy } });
  const dragMsg = (taskId: number, over: { day: number; slot: number } | null = null) =>
    JSON.stringify({ t: 'drag', drag: { taskId, over } });
  const dragEnd = JSON.stringify({ t: 'drag', drag: null });

  /** O último estado da pessoa que o socket viu (pelos `presence`, inclusive a foto). */
  function stateOf(socket: TestSocket, userId: number): PresenceUser | undefined {
    for (let i = socket.presence.length - 1; i >= 0; i--) {
      const event = socket.presence[i];
      const user = event?.t === 'presence' ? event.users.find((u) => u.userId === userId) : undefined;
      if (user) return user;
    }
    return undefined;
  }

  const onlineOf = (socket: TestSocket) => socket.presence.filter((e) => e.t === 'online').at(-1);
  const presenceFrames = (socket: TestSocket) => socket.presence.filter((e) => e.t === 'presence');

  /** Manda o pendente até a condição valer (o servidor processa as mensagens de forma assíncrona). */
  async function seen(t: TestApp, check: () => boolean): Promise<void> {
    await eventually(() => {
      t.app.realtime.flushPresence();
      return check();
    });
  }

  /**
   * Prova que o servidor já processou tudo o que `from` mandou: um cursor de
   * marca, que o observador vê depois (as mensagens de um socket são processadas em ordem).
   */
  async function marker(t: TestApp, from: TestSocket, observer: TestSocket, userId: number, slot: number): Promise<void> {
    from.send(cursorMsg(6, slot, 0.01, 0.01));
    await seen(t, () => stateOf(observer, userId)?.cursor?.slot === slot && stateOf(observer, userId)?.cursor?.day === 6);
  }

  /** O admin e a Bia num grupo, os dois com o quadro aberto no desktop. */
  async function room(options: CreateTestAppOptions = {}) {
    const { t, port } = await start(options);
    const bia = await t.signIn('bia@example.com');
    const group = await groupWith(t, bia);
    const mine = await open(port, t.cookie);
    await mine.sub(group, true);
    const hers = await open(port, bia.cookie);
    await hers.sub(group, true);
    t.app.realtime.flushPresence();
    // As duas já sabem uma da outra (a foto e o online do envio chegam depois do `ready`).
    await eventually(() => onlineOf(mine)?.userIds.length === 2 && onlineOf(hers)?.userIds.length === 2);
    return { t, port, bia, group, mine, hers };
  }

  async function task(t: TestApp | TestClient, boardId: number, title: string): Promise<number> {
    const response = await t.request('POST', `/api/boards/${boardId}/tasks`, { title });
    expect(response.statusCode).toBe(201);
    return (response.json() as Task).id;
  }

  it('os orçamentos e o intervalo padrão são os do plano', () => {
    expect({
      subs: DEFAULT_SUBS_PER_MINUTE,
      presence: DEFAULT_PRESENCE_PER_SECOND,
      perUser: DEFAULT_PRESENCE_PER_USER_PER_SECOND,
      taskChecks: DEFAULT_TASK_CHECKS_PER_MINUTE,
      cache: TASK_CHECK_CACHE_SIZE,
      flushMs: DEFAULT_PRESENCE_FLUSH_MS,
    }).toEqual({ subs: 30, presence: 40, perUser: 60, taskChecks: 60, cache: 32, flushMs: 50 });
  });

  it('o online chega como foto ao assinar e a quem já estava; o celular recebe o online e nunca o presence', async () => {
    const { t, port, bia, group, mine, hers } = await room();
    expect(mine.presence[0]).toEqual({ t: 'online', boardId: group, userIds: [t.userId] });
    expect(onlineOf(hers)).toEqual({ t: 'online', boardId: group, userIds: [t.userId, bia.userId] });
    expect(onlineOf(mine)).toEqual({ t: 'online', boardId: group, userIds: [t.userId, bia.userId] });

    mine.send(cursorMsg(2, 3));
    await seen(t, () => stateOf(hers, t.userId)?.cursor?.slot === 3);
    // Quem chega depois recebe a foto: o online e o ponteiro atual.
    const late = await open(port, bia.cookie);
    await late.sub(group, true);
    // A foto vai logo depois do `ready`, mas pode chegar numa leitura seguinte.
    await eventually(() => late.presence.length === 2);
    expect(late.presence).toEqual([
      { t: 'online', boardId: group, userIds: [t.userId, bia.userId] },
      { t: 'presence', boardId: group, users: [{ userId: t.userId, cursor: { day: 2, slot: 3, fx: 0.5, fy: 0.5 }, drag: null }] },
    ]);
    // O celular (sem cursores): só o online.
    const phone = await open(port, bia.cookie);
    await phone.sub(group, false);
    mine.send(cursorMsg(2, 4));
    await seen(t, () => stateOf(late, t.userId)?.cursor?.slot === 4);
    await quiet();
    expect(phone.presence.map((e) => e.t)).toEqual(['online']);
    expect(phone.invalid).toEqual([]);
  });

  it('10 cursores viram 1 frame com o último valor, com o userId da sessão', async () => {
    const { t, group, mine, hers } = await room();
    const before = presenceFrames(hers).length;
    for (let slot = 0; slot < 10; slot++) mine.send(cursorMsg(1, slot, 0.25, 0.75));
    // O sub seguinte só responde depois das 10 mensagens: todas já estão no estado.
    await mine.sub(group, true);
    t.app.realtime.flushPresence();
    await eventually(() => presenceFrames(hers).length === before + 1);
    expect(presenceFrames(hers).at(-1)).toEqual({
      t: 'presence',
      boardId: group,
      users: [{ userId: t.userId, cursor: { day: 1, slot: 9, fx: 0.25, fy: 0.75 }, drag: null }],
    });
    await quiet();
    t.app.realtime.flushPresence();
    expect(presenceFrames(hers)).toHaveLength(before + 1);
  });

  it('identidade vinda do cliente, posição inválida, dia ou horário fora da grade e presença sem sub fecham com 4400', async () => {
    const { t, port, group } = await room();
    const bad = [
      JSON.stringify({ t: 'cursor', at: { day: 0, slot: 0, fx: 0, fy: 0 }, userId: 99 }),
      JSON.stringify({ t: 'cursor', at: { day: 0, slot: 0, fx: 0, fy: 0, name: 'Outra' } }),
      JSON.stringify({ t: 'drag', drag: { taskId: 1, over: null, userId: 99 } }),
      '{"t":"cursor","at":{"day":0,"slot":0,"fx":1e999,"fy":0}}',
      cursorMsg(0, 0, 2, 0),
      cursorMsg(7, 0),
      cursorMsg(0, 34),
    ];
    for (const payload of bad) {
      const socket = await open(port, t.cookie);
      await socket.sub(group, true);
      socket.send(payload);
      expect(await socket.closed, payload).toBe(4400);
    }
    for (const payload of [cursorMsg(0, 0), dragMsg(1), dragEnd]) {
      const socket = await open(port, t.cookie);
      socket.send(payload);
      expect(await socket.closed, payload).toBe(4400);
    }
  });

  it('o drag só passa com tarefa do quadro assinado, e o fim do arraste passa sempre', async () => {
    const { t, bia, group, mine, hers } = await room();
    const ok = await task(t, group, 'Do grupo');
    const mineElsewhere = await task(t, t.boardId, 'Do meu pessoal');
    const hersElsewhere = await task(bia, bia.boardId, 'Do pessoal dela');

    mine.send(dragMsg(mineElsewhere, { day: 0, slot: 0 }));
    mine.send(dragMsg(hersElsewhere, { day: 0, slot: 0 }));
    mine.send(dragMsg(999_999, { day: 0, slot: 0 }));
    await marker(t, mine, hers, t.userId, 1);
    expect(stateOf(hers, t.userId)?.drag).toBeNull();

    mine.send(dragMsg(ok, { day: 5, slot: 2 }));
    await seen(t, () => stateOf(hers, t.userId)?.drag?.taskId === ok);
    expect(stateOf(hers, t.userId)?.drag).toEqual({ taskId: ok, over: { day: 5, slot: 2 } });
    mine.send(dragEnd);
    await seen(t, () => stateOf(hers, t.userId)?.drag === null);
    expect(mine.ws.readyState).toBe(mine.ws.OPEN);
  });

  it('as respostas da validação são do quadro assinado: depois de outro sub, a mesma tarefa é consultada de novo (R3)', async () => {
    const { t, port, bia, group } = await room();
    const other = await groupWith(t, bia, 'Outra equipe');
    const x = await task(t, group, 'X');
    const watcher = await open(port, bia.cookie);
    await watcher.sub(other, true);
    const mine = await open(port, t.cookie);
    await mine.sub(group, true);
    mine.send(dragMsg(x, { day: 1, slot: 1 }));
    await mine.sub(other, true);
    mine.send(dragMsg(x, { day: 1, slot: 1 }));
    await marker(t, mine, watcher, t.userId, 2);
    expect(stateOf(watcher, t.userId)?.drag).toBeNull();
  });

  it('a validação guarda as respostas: alternar entre duas tarefas não gasta o orçamento de consultas', async () => {
    const { t, group, mine, hers } = await room({ realtime: { taskChecksPerMinute: 2 } });
    const x = await task(t, group, 'X');
    const y = await task(t, group, 'Y');
    const z = await task(t, group, 'Z');
    for (let i = 0; i < 10; i++) mine.send(dragMsg(i % 2 === 0 ? x : y, { day: 0, slot: i }));
    await seen(t, () => stateOf(hers, t.userId)?.drag?.over?.slot === 9);
    expect(stateOf(hers, t.userId)?.drag?.taskId).toBe(y);
    // A terceira tarefa passaria do orçamento: não é repassada, e o socket continua.
    mine.send(dragMsg(z, { day: 0, slot: 20 }));
    await marker(t, mine, hers, t.userId, 3);
    expect(stateOf(hers, t.userId)?.drag).toEqual({ taskId: y, over: { day: 0, slot: 9 } });
    expect(mine.ws.readyState).toBe(mine.ws.OPEN);
  });

  it('o cache guarda as 32 respostas mais recentes: a 33ª tarefa tira a mais antiga', async () => {
    const { t, group, mine, hers } = await room({ realtime: { taskChecksPerMinute: TASK_CHECK_CACHE_SIZE + 1 } });
    const ids: number[] = [];
    for (let i = 0; i <= TASK_CHECK_CACHE_SIZE; i++) ids.push(await task(t, group, `T${i}`));
    for (const [i, id] of ids.entries()) mine.send(dragMsg(id, { day: 0, slot: i % 34 }));
    await seen(t, () => stateOf(hers, t.userId)?.drag?.taskId === ids.at(-1));
    // A segunda ainda está no cache: passa sem consulta.
    mine.send(dragMsg(ids[1] as number, { day: 1, slot: 1 }));
    await seen(t, () => stateOf(hers, t.userId)?.drag?.taskId === ids[1]);
    // A primeira saiu do cache e o orçamento de consultas acabou: não passa.
    mine.send(dragMsg(ids[0] as number, { day: 2, slot: 2 }));
    await marker(t, mine, hers, t.userId, 5);
    expect(stateOf(hers, t.userId)?.drag).toEqual({ taskId: ids[1], over: { day: 1, slot: 1 } });
  });

  it('ids de tarefa que não existem não fecham o socket', async () => {
    const { t, mine, hers } = await room();
    for (let i = 0; i < 30; i++) mine.send(dragMsg(1_000_000 + i));
    await marker(t, mine, hers, t.userId, 4);
    expect(stateOf(hers, t.userId)?.drag).toBeNull();
    expect(mine.ws.readyState).toBe(mine.ws.OPEN);
  });

  it('acima de 40 mensagens de presença por segundo, o socket fecha com 4008; no segundo seguinte, volta a valer', async () => {
    let time = Date.parse('2026-11-13T12:00:00.000Z');
    const { t, port, group } = await room({ now: () => new Date(time) });
    const fast = await open(port, t.cookie);
    await fast.sub(group, true);
    for (let i = 0; i < 40; i++) fast.send(cursorMsg(0, i % 34));
    await fast.sub(group, true);
    time += 1000;
    for (let i = 0; i < 40; i++) fast.send(cursorMsg(1, i % 34));
    await fast.sub(group, true);
    fast.send(cursorMsg(2, 0));
    expect(await fast.closed).toBe(4008);
  });

  it('o relógio que volta (ajuste do NTP) reinicia a janela, sem esgotar o orçamento (O4)', async () => {
    let time = Date.parse('2026-11-13T12:00:00.000Z');
    const { t, port, group } = await room({ now: () => new Date(time) });
    const fast = await open(port, t.cookie);
    await fast.sub(group, true);
    for (let i = 0; i < 40; i++) fast.send(cursorMsg(0, i % 34));
    await fast.sub(group, true);
    time -= 10_000;
    for (let i = 0; i < 40; i++) fast.send(cursorMsg(1, i % 34));
    await fast.sub(group, true);
    expect(fast.ws.readyState).toBe(fast.ws.OPEN);
    // A janela nova vale normalmente: a 41ª fecha.
    fast.send(cursorMsg(2, 0));
    expect(await fast.closed).toBe(4008);
  });

  it('o orçamento por pessoa sai da memória quando ela fecha o último socket (O5)', async () => {
    const { t, port, bia, group, mine, hers } = await room();
    const second = await open(port, bia.cookie);
    await second.sub(group, true);
    hers.send(cursorMsg(0, 1));
    second.send(cursorMsg(0, 2));
    mine.send(cursorMsg(0, 3));
    await eventually(() => t.app.realtime.presenceStats().budgets === 2);
    await hers.close();
    await eventually(() => t.app.realtime.hub.subscribers(group) === 2);
    expect(t.app.realtime.presenceStats().budgets).toBe(2);
    await second.close();
    await eventually(() => t.app.realtime.presenceStats().budgets === 1);
    await mine.close();
    await eventually(() => t.app.realtime.presenceStats().budgets === 0);
  });

  it('o orçamento por pessoa soma os sockets dela: o que passa de 60 por segundo fecha com 4008 (R4)', async () => {
    const { t, port, group } = await room();
    const tabs = [await open(port, t.cookie), await open(port, t.cookie), await open(port, t.cookie)];
    for (const tab of tabs) await tab.sub(group, true);
    const [first, second, third] = tabs as [TestSocket, TestSocket, TestSocket];
    for (let i = 0; i < 30; i++) first.send(cursorMsg(0, i));
    await first.sub(group, true);
    for (let i = 0; i < 30; i++) second.send(cursorMsg(1, i));
    await second.sub(group, true);
    third.send(cursorMsg(2, 0));
    expect(await third.closed).toBe(4008);
    expect(first.ws.readyState).toBe(first.ws.OPEN);
    expect(second.ws.readyState).toBe(second.ws.OPEN);
  });

  it('duas abas contam uma vez no online; a pessoa sai quando fecha a última', async () => {
    const { t, port, bia, group, mine, hers } = await room();
    const second = await open(port, bia.cookie);
    await second.sub(group, true);
    t.app.realtime.flushPresence();
    await quiet();
    const before = mine.presence.length;
    await hers.close();
    await eventually(() => t.app.realtime.hub.subscribers(group) === 2);
    t.app.realtime.flushPresence();
    await quiet();
    expect(mine.presence).toHaveLength(before);
    await second.close();
    await seen(t, () => onlineOf(mine)?.userIds.length === 1);
    expect(onlineOf(mine)).toEqual({ t: 'online', boardId: group, userIds: [t.userId] });
  });

  it('a aba que cai no meio do arraste leva o arraste junto; a pessoa continua online (R2)', async () => {
    const { t, port, bia, group, hers } = await room();
    const x = await task(t, group, 'X');
    const otherTab = await open(port, t.cookie);
    await otherTab.sub(group, true);
    otherTab.send(dragMsg(x, { day: 3, slot: 3 }));
    await seen(t, () => stateOf(hers, t.userId)?.drag?.taskId === x);
    otherTab.ws.terminate();
    await seen(t, () => stateOf(hers, t.userId)?.drag === null);
    expect(onlineOf(hers)?.userIds).toEqual([t.userId, bia.userId]);
  });

  it('removida do grupo: as duas abas dela fecham com 4003 e não recebem mais nada; o online de quem fica muda (R1)', async () => {
    const { t, port, bia, group, mine, hers } = await room();
    const second = await open(port, bia.cookie);
    await second.sub(group, true);
    t.app.realtime.flushPresence();
    await quiet();
    const counts = () => [hers.presence.length, second.presence.length];

    expect((await t.request('DELETE', `/api/boards/${group}/members/${bia.userId}`)).statusCode).toBe(204);
    const after = counts();
    expect(await hers.closed).toBe(4003);
    expect(await second.closed).toBe(4003);
    mine.send(cursorMsg(4, 4));
    await seen(t, () => onlineOf(mine)?.userIds.length === 1);
    expect(onlineOf(mine)).toEqual({ t: 'online', boardId: group, userIds: [t.userId] });
    expect(counts()).toEqual(after);
  });

  it('logout (4001) e vínculo apagado (4004) tiram a pessoa do online', async () => {
    const { t, port, bia, group, mine } = await room();
    expect((await bia.request('POST', '/api/auth/logout')).statusCode).toBe(204);
    await seen(t, () => onlineOf(mine)?.userIds.length === 1);

    const cris = await t.signIn('cris@example.com');
    expect((await t.request('POST', `/api/boards/${group}/invites`, { handle: cris.handle })).statusCode).toBe(201);
    expect((await cris.request('POST', `/api/invites/${group}/accept`)).statusCode).toBe(200);
    const crisSocket = await open(port, cris.cookie);
    await crisSocket.sub(group, true);
    await seen(t, () => onlineOf(mine)?.userIds.length === 2);
    t.temp.db.prepare('DELETE FROM board_members WHERE board_id = ? AND user_id = ?').run(group, cris.userId);
    t.app.realtime.sweep();
    expect(await crisSocket.closed).toBe(4004);
    await seen(t, () => onlineOf(mine)?.userIds.length === 1);
  });

  it('10 minutos de cursor não renovam a sessão nem o último acesso (O4)', async () => {
    let time = Date.parse('2026-11-13T12:00:00.000Z');
    const { t, group, mine } = await room({ now: () => new Date(time) });
    const read = () => ({
      sessions: t.temp.db.prepare('SELECT expires_at, last_seen_at FROM sessions ORDER BY id_hash').all(),
      users: t.temp.db.prepare('SELECT last_seen_at FROM users ORDER BY id').all(),
    });
    const before = read();
    for (let minute = 0; minute < 10; minute++) {
      time += 60_000;
      mine.send(cursorMsg(0, minute));
      mine.send(dragEnd);
    }
    await mine.sub(group, true);
    expect(read()).toEqual(before);
  });

  it('com o timer ligado, a presença chega sem envio manual; desligar com envio pendente não trava', async () => {
    const { t, mine, hers } = await room({ realtime: { presenceFlushMs: 20 } });
    mine.send(cursorMsg(3, 3));
    await eventually(() => stateOf(hers, t.userId)?.cursor?.slot === 3);

    const slow = await createTestApp({ realtime: { presenceFlushMs: 60_000 } });
    try {
      const slowPort = await listen(slow);
      const bia = await slow.signIn('bia@example.com');
      const group = await groupWith(slow, bia);
      const a = await open(slowPort, slow.cookie);
      await a.sub(group, true);
      const b = await open(slowPort, bia.cookie);
      await b.sub(group, true);
      a.send(cursorMsg(1, 1));
      await a.sub(group, true);
      const started = performance.now();
      await slow.app.close();
      expect(performance.now() - started).toBeLessThan(2000);
    } finally {
      slow.temp.cleanup();
    }
  });
});
