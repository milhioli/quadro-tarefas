import { afterEach, describe, expect, it } from 'vitest';
import { TEST_HOST, createTestApp, type TestApp } from '../../test/helpers/testApp';
import { createTempDb } from '../../test/helpers/tempDb';
import type { Now } from '../clock';
import { createSessionRepository, hashSessionToken } from '../repositories/sessionRepository';
import { createUserRepository } from '../repositories/userRepository';
import { isSessionStillValid, resolveSessionUser, sessionCookie, type SessionResolverDeps } from './session';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

describe('sessionCookie', () => {
  it('no 127.0.0.1 (http) o cookie não tem Secure nem o prefixo __Host-', () => {
    expect(sessionCookie(new URL('http://127.0.0.1:5173'))).toEqual({ name: 'quadro_session', secure: false });
  });

  it('no HTTPS (2b) ganha Secure e o prefixo __Host-', () => {
    expect(sessionCookie(new URL('https://quadro.exemplo.com'))).toEqual({ name: '__Host-quadro_session', secure: true });
  });
});

describe('registerSession', () => {
  it('rota comum exige sessão; com sessão, a conta fica na requisição', async () => {
    t = await createTestApp();
    expect((await t.anonymous('GET', '/api/boards/1/tasks')).statusCode).toBe(401);
    expect((await t.request('GET', '/api/boards/1/tasks')).statusCode).toBe(200);
  });

  it('rota pública não exige sessão', async () => {
    t = await createTestApp({ signInAsAdmin: false });
    expect((await t.anonymous('GET', '/api/health')).json()).toEqual({ ok: true });
  });

  it('o cookie vale só pelo nome certo', async () => {
    t = await createTestApp();
    const value = t.cookie.split('=')[1] ?? '';
    const wrongName = await t.raw({ method: 'GET', url: '/api/boards/1/tasks', headers: { host: TEST_HOST, cookie: `__Host-quadro_session=${value}` } });
    expect(wrongName.statusCode).toBe(401);
  });
});

describe('resolveSessionUser e isSessionStillValid', () => {
  function setup(allowDevUsers: boolean) {
    const temp = createTempDb();
    let time = Date.parse('2026-11-18T12:00:00.000Z');
    const now: Now = () => new Date(time);
    const users = createUserRepository(temp.db, now);
    const sessions = createSessionRepository(temp.db, now);
    const deps: SessionResolverDeps = { users, sessions, allowDevUsers, now };
    const person = (sub: string) => {
      const user = users.create({ sub, email: `${sub.replace(/\W/g, '')}@example.com` });
      return user.id;
    };
    return { temp, deps, users, sessions, person, advance: (ms: number) => (time += ms) };
  }

  it('resolve a conta ativa; conta desativada apaga a sessão; conta dev: só com allowDevUsers', () => {
    const { temp, deps, users, sessions, person } = setup(false);
    const ana = person('google-ana');
    const token = sessions.create(ana);
    expect(resolveSessionUser(deps, token)?.id).toBe(ana);

    const dev = person('dev:teste@example.com');
    const devToken = sessions.create(dev);
    expect(resolveSessionUser(deps, devToken)).toBeNull();
    expect(resolveSessionUser({ ...deps, allowDevUsers: true }, devToken)?.id).toBe(dev);

    temp.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(ana);
    expect(resolveSessionUser(deps, token)).toBeNull();
    expect(sessions.createdAt(token)).toBeNull();
    expect(users.get(ana)?.status).toBe('disabled');
    temp.cleanup();
  });

  it('isSessionStillValid exige sessão válida da pessoa, conta ativa e perfil, sem renovar nada', () => {
    const { temp, deps, users, sessions, person, advance } = setup(false);
    const ana = person('google-ana');
    const token = sessions.create(ana);
    const hash = hashSessionToken(token);
    // Sem perfil ainda: a conexão não pode ficar aberta.
    expect(isSessionStillValid(deps, hash, ana)).toBe(false);
    users.completeProfile(ana, { username: 'ana', displayName: 'Ana' }, null);
    expect(isSessionStillValid(deps, hash, ana)).toBe(true);
    expect(isSessionStillValid(deps, hash, ana + 1)).toBe(false);

    const lastSeen = users.get(ana)?.lastSeenAt;
    advance(2 * 60 * 60_000);
    expect(isSessionStillValid(deps, hash, ana)).toBe(true);
    expect(users.get(ana)?.lastSeenAt).toBe(lastSeen);

    temp.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(ana);
    expect(isSessionStillValid(deps, hash, ana)).toBe(false);
    // Só lê: a sessão continua lá (quem apaga é o resolve ou a revogação).
    expect(sessions.createdAt(token)).not.toBeNull();
    temp.cleanup();
  });

  it('conta dev: só vale com allowDevUsers', () => {
    const { temp, deps, users, sessions, person } = setup(false);
    const dev = person('dev:teste@example.com');
    users.completeProfile(dev, { username: 'teste', displayName: 'Teste' }, null);
    const hash = hashSessionToken(sessions.create(dev));
    expect(isSessionStillValid(deps, hash, dev)).toBe(false);
    expect(isSessionStillValid({ ...deps, allowDevUsers: true }, hash, dev)).toBe(true);
    temp.cleanup();
  });
});
