import type { AddressInfo } from 'node:net';
import { connect as netConnect } from 'node:net';
import { parseServerEvent, type PresenceEvent, type ServerEvent } from '@quadro/shared';
import WebSocket from 'ws';
import { TEST_HOST, TEST_ORIGIN, type TestApp } from './testApp';

/**
 * Cliente de WebSocket para os testes do tempo real: o servidor do teste
 * escuta numa porta efêmera em 127.0.0.1, e o cliente manda o Host e a Origin
 * "legítimos" do teste (os do Vite), como o navegador faria pelo proxy.
 */

/** Põe o app do teste para escutar numa porta efêmera do loopback e devolve a porta. */
export async function listen(t: TestApp): Promise<number> {
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  return (t.app.server.address() as AddressInfo).port;
}

export interface TestSocket {
  ws: WebSocket;
  /**
   * Os eventos do quadro recebidos, na ordem. A presença (`online` e
   * `presence`, Fase 3b.1) fica à parte, em `presence`, e o `next` não a vê.
   */
  events: ServerEvent[];
  /** Os eventos da presença recebidos, na ordem. */
  presence: PresenceEvent[];
  /** Mensagens que não passaram no schema (deveria ficar vazio). */
  invalid: string[];
  /** Resolve no fechamento, com o código. */
  closed: Promise<number>;
  /** O próximo evento que ainda não foi lido por `next`. */
  next(timeoutMs?: number): Promise<ServerEvent>;
  /**
   * Manda `sub` e espera o `ready` (ou o fechamento, que rejeita com o código).
   * `cursors` vai no `sub` só quando é passado (sem ele, o `sub` da Fase 3a).
   */
  sub(boardId: number, cursors?: boolean): Promise<ServerEvent>;
  send(text: string | Buffer, binary?: boolean): void;
  close(): Promise<number>;
}

export interface ConnectOptions {
  cookie?: string | null;
  host?: string;
  origin?: string | null;
  headers?: Record<string, string>;
}

function clientHeaders(options: ConnectOptions): Record<string, string> {
  const headers: Record<string, string> = { host: options.host ?? TEST_HOST, ...options.headers };
  const origin = options.origin === undefined ? TEST_ORIGIN : options.origin;
  if (origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;
  return headers;
}

/** Abre um socket. Rejeita com `Error('upgrade <status>')` se o servidor recusar o upgrade. */
export function openSocket(port: number, options: ConnectOptions = {}, path = '/ws'): Promise<TestSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: clientHeaders(options), perMessageDeflate: false });
  const events: ServerEvent[] = [];
  const presence: PresenceEvent[] = [];
  const invalid: string[] = [];
  let read = 0;
  const waiters: Array<() => void> = [];
  const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));

  ws.on('message', (data, isBinary) => {
    const text = data.toString();
    // O navegador recebe frame binário como Blob, não como texto: para o cliente, é inválido.
    const event = isBinary ? null : parseServerEvent(text);
    if (event?.t === 'online' || event?.t === 'presence') presence.push(event);
    else if (event) events.push(event);
    else invalid.push(isBinary ? `binário: ${text}` : text);
    for (const wake of waiters.splice(0)) wake();
  });
  ws.on('close', () => {
    for (const wake of waiters.splice(0)) wake();
  });

  const socket: TestSocket = {
    ws,
    events,
    presence,
    invalid,
    closed,
    next(timeoutMs = 2000) {
      return new Promise<ServerEvent>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('nenhum evento chegou')), timeoutMs);
        const check = () => {
          const event = events[read];
          if (event) {
            read += 1;
            clearTimeout(timer);
            resolve(event);
          } else if (ws.readyState === WebSocket.CLOSED) {
            clearTimeout(timer);
            reject(new Error('socket fechado'));
          } else {
            waiters.push(check);
          }
        };
        check();
      });
    },
    async sub(boardId, cursors) {
      ws.send(JSON.stringify(cursors === undefined ? { t: 'sub', boardId } : { t: 'sub', boardId, cursors }));
      const nextEvent = socket.next();
      // Se o socket fechar primeiro, o `next` rejeita depois: não pode virar rejeição sem tratamento.
      nextEvent.catch(() => undefined);
      const result = await Promise.race([nextEvent, closed]);
      if (typeof result === 'number') throw new Error(`fechou ${result}`);
      return result;
    },
    send(text, binary = false) {
      ws.send(text, { binary });
    },
    close() {
      ws.close(1000);
      return closed;
    },
  };

  return new Promise<TestSocket>((resolve, reject) => {
    ws.once('open', () => resolve(socket));
    ws.once('unexpected-response', (_request, response) => {
      reject(new Error(`upgrade ${response.statusCode}`));
      ws.terminate();
    });
    // `on`, e não `once`: o `terminate` na recusa emite outro `error`, que sem ouvinte derrubaria o teste.
    ws.on('error', (error) => reject(error));
  });
}

/** Status da resposta ao upgrade: 101 quando abre (e fecha em seguida), ou o status da recusa. */
export async function upgradeStatus(port: number, options: ConnectOptions = {}, path = '/ws'): Promise<number> {
  try {
    const socket = await openSocket(port, options, path);
    await socket.close();
    return 101;
  } catch (error) {
    const match = /^upgrade (\d{3})$/.exec((error as Error).message);
    if (match) return Number(match[1]);
    throw error;
  }
}

/**
 * Manda bytes crus e devolve a primeira linha da resposta (`HTTP/1.1 404 Not Found`),
 * para os caminhos que um cliente de WebSocket não deixa montar.
 */
export function rawExchange(port: number, request: string | Buffer, timeoutMs = 2000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, '127.0.0.1');
    let received = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('sem resposta'));
    }, timeoutMs);
    socket.on('data', (chunk) => {
      received += chunk.toString('latin1');
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(received.split('\r\n')[0] ?? '');
    });
    socket.write(request);
  });
}

/** Linhas de um pedido de upgrade cru (sem a linha vazia do fim). */
export function upgradeRequest(lines: { path?: string; method?: string; upgrade?: string; extra?: string[] } = {}): string {
  return [
    `${lines.method ?? 'GET'} ${lines.path ?? '/ws'} HTTP/1.1`,
    `Host: ${TEST_HOST}`,
    `Origin: ${TEST_ORIGIN}`,
    'Connection: Upgrade',
    `Upgrade: ${lines.upgrade ?? 'websocket'}`,
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    ...(lines.extra ?? []),
    '',
    '',
  ].join('\r\n');
}
