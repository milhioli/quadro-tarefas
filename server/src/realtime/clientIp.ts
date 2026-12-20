import type { IncomingMessage } from 'node:http';

/**
 * O IP do cliente no upgrade do WebSocket, que não passa pelo `request.ip` do
 * Fastify. Reproduz o `trustProxy: '127.0.0.1'` (proxy-addr): confia só no
 * proxy em 127.0.0.1 (o Caddy no deploy, o `tailscale serve` na versão de
 * casa) e lê o X-Forwarded-For da direita para a esquerda, pulando o
 * 127.0.0.1. A primeira entrada que não é o proxy é o cliente.
 *
 * Nunca lê `X-Real-IP`, `Forwarded` nem os `Tailscale-*`. O resultado serve só
 * para a chave do limite de taxa (`ipRateKey`): nunca vai para log nem banco.
 */
export type ClientIpRequest = Pick<IncomingMessage, 'headers'> & {
  socket: { remoteAddress?: string | undefined };
};

/** O proxy confiável: 127.0.0.1, também na forma IPv4 mapeada em IPv6. */
export function isTrustedProxy(address: string): boolean {
  return address === '127.0.0.1' || /^::ffff:127\.0\.0\.1$/i.test(address);
}

/** Entradas do X-Forwarded-For, da direita para a esquerda, sem as vazias (como o `forwarded`). */
function forwardedFor(header: string | string[] | undefined): string[] {
  const raw = Array.isArray(header) ? header.join(',') : (header ?? '');
  return raw
    .split(',')
    .map((entry) => entry.replace(/^ +| +$/g, ''))
    .filter((entry) => entry !== '')
    .reverse();
}

export function clientIp(request: ClientIpRequest, behindProxy: boolean): string {
  const remote = request.socket.remoteAddress ?? '';
  if (!behindProxy || !isTrustedProxy(remote)) return remote;
  const chain = [remote, ...forwardedFor(request.headers['x-forwarded-for'])];
  for (const address of chain) {
    if (!isTrustedProxy(address)) return address;
  }
  // Tudo era o proxy: vale a entrada mais distante, como no proxy-addr.
  return chain[chain.length - 1] as string;
}
