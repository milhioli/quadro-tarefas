import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientIp, isTrustedProxy } from './clientIp';

/**
 * Paridade com o `request.ip` do Fastify, que o app usa no HTTP: a mesma
 * configuração do deploy (`trustProxy: '127.0.0.1'`) e a do local (false).
 * O app de teste aqui é só o Fastify cru, fora do servidor do quadro.
 */
let behind: FastifyInstance;
let local: FastifyInstance;

beforeAll(async () => {
  behind = Fastify({ trustProxy: '127.0.0.1' });
  local = Fastify({ trustProxy: false });
  for (const app of [behind, local]) {
    app.get('/ip', async (request) => ({ ip: request.ip }));
    await app.ready();
  }
});
afterAll(async () => {
  await behind.close();
  await local.close();
});

async function fastifyIp(app: FastifyInstance, remoteAddress: string, xff?: string): Promise<string> {
  const res = await app.inject({
    method: 'GET',
    url: '/ip',
    remoteAddress,
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
  });
  return (res.json() as { ip: string }).ip;
}

const ours = (remoteAddress: string, xff: string | undefined, behindProxy: boolean) =>
  clientIp({ socket: { remoteAddress }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } }, behindProxy);

const CASES: Array<{ name: string; remote: string; xff?: string; expected: string }> = [
  { name: 'sem X-Forwarded-For', remote: '127.0.0.1', expected: '127.0.0.1' },
  { name: 'um cliente', remote: '127.0.0.1', xff: '1.2.3.4', expected: '1.2.3.4' },
  { name: 'a mais à direita vale (a da esquerda é forjável)', remote: '127.0.0.1', xff: '9.9.9.9, 1.2.3.4', expected: '1.2.3.4' },
  { name: 'pula o proxy na cadeia', remote: '127.0.0.1', xff: '1.2.3.4, 127.0.0.1', expected: '1.2.3.4' },
  { name: 'tudo proxy: a mais distante', remote: '127.0.0.1', xff: '127.0.0.1', expected: '127.0.0.1' },
  { name: 'espaços e entradas vazias', remote: '127.0.0.1', xff: ' , ,  1.2.3.4 ,', expected: '1.2.3.4' },
  { name: 'IPv6 do cliente', remote: '127.0.0.1', xff: '2001:db8::1', expected: '2001:db8::1' },
  { name: 'entrada inválida não é o proxy', remote: '127.0.0.1', xff: '1.2.3.4, lixo', expected: 'lixo' },
  { name: 'remoto fora do loopback: ignora o XFF', remote: '10.0.0.5', xff: '1.2.3.4', expected: '10.0.0.5' },
  { name: 'remoto ::1 não é o proxy configurado', remote: '::1', xff: '1.2.3.4', expected: '::1' },
  { name: 'proxy em IPv4 mapeado', remote: '::ffff:127.0.0.1', xff: '1.2.3.4', expected: '1.2.3.4' },
];

describe('clientIp: paridade com o trustProxy do Fastify', () => {
  for (const { name, remote, xff, expected } of CASES) {
    it(`atrás do proxy: ${name}`, async () => {
      expect(ours(remote, xff, true)).toBe(expected);
      expect(await fastifyIp(behind, remote, xff)).toBe(expected);
    });
  }

  it('sem proxy (local), é sempre o endereço do socket', async () => {
    for (const { remote, xff } of CASES) {
      expect(ours(remote, xff, false)).toBe(remote);
      expect(await fastifyIp(local, remote, xff)).toBe(remote);
    }
  });

  it('só confia no 127.0.0.1 exato', () => {
    expect(isTrustedProxy('127.0.0.1')).toBe(true);
    expect(isTrustedProxy('::FFFF:127.0.0.1')).toBe(true);
    for (const address of ['127.0.0.2', '::1', ' 127.0.0.1', '127.0.0.1 ', '10.0.0.1', '']) {
      expect(isTrustedProxy(address), address).toBe(false);
    }
  });

  it('nunca lê X-Real-IP, Forwarded nem os headers do Tailscale', () => {
    const request = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        'x-real-ip': '6.6.6.6',
        forwarded: 'for=7.7.7.7',
        'tailscale-user-login': 'alguem@example.com',
      },
    };
    expect(clientIp(request, true)).toBe('127.0.0.1');
  });

  it('XFF repetido (lista) é lido como uma cadeia só', () => {
    expect(clientIp({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': ['9.9.9.9', '1.2.3.4'] } }, true)).toBe(
      '1.2.3.4',
    );
  });
});
