import { WS_CLOSE, type ServerEvent } from '@quadro/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTask } from '../test/fakeApi';
import { createFakeSocketServer } from '../test/fakeSocket';
import {
  RECONNECT_MAX_MS,
  browserConnect,
  openBoardSocket,
  reconnectDelay,
  socketUrl,
  type BoardSocketOptions,
  type BoardSocketStatus,
} from './boardSocket';

const WS_URL = 'ws://127.0.0.1:5173/ws';
const created = (boardId: number, version: number): ServerEvent => ({
  t: 'task.created',
  boardId,
  task: makeTask({ id: 7, boardId }),
  version,
});

function setup(overrides: Partial<BoardSocketOptions> = {}) {
  const server = createFakeSocketServer();
  const events: ServerEvent[] = [];
  const statuses: BoardSocketStatus[] = [];
  const lost: number[] = [];
  const sessionEnded = vi.fn();
  const socket = openBoardSocket({
    boardId: 9,
    url: WS_URL,
    connect: server.connect,
    onEvent: (event) => events.push(event),
    onStatus: (status) => statuses.push(status),
    onBoardLost: (code) => lost.push(code),
    onSessionEnded: sessionEnded,
    random: () => 0,
    ...overrides,
  });
  return { server, socket, events, statuses, lost, sessionEnded };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('socketUrl', () => {
  it('ws na página http, wss na https, sempre na própria origem e no caminho /ws', () => {
    expect(socketUrl({ protocol: 'http:', host: '127.0.0.1:5173' })).toBe('ws://127.0.0.1:5173/ws');
    expect(socketUrl({ protocol: 'https:', host: 'quadro.exemplo.ts.net' })).toBe('wss://quadro.exemplo.ts.net/ws');
  });
});

describe('reconnectDelay', () => {
  it('começa em 1 s, dobra a cada tentativa, com até +50% aleatório, e para em 30 s', () => {
    expect(reconnectDelay(0, () => 0)).toBe(1000);
    expect(reconnectDelay(0, () => 1)).toBe(1500);
    expect(reconnectDelay(1, () => 0)).toBe(2000);
    expect(reconnectDelay(3, () => 0.5)).toBe(10_000);
    expect(reconnectDelay(5, () => 0)).toBe(RECONNECT_MAX_MS);
    expect(reconnectDelay(50, () => 1)).toBe(RECONNECT_MAX_MS);
  });
});

describe('openBoardSocket', () => {
  it('abre na URL, assina o quadro ao abrir e entrega só os eventos válidos daquele quadro', () => {
    const { server, events, statuses } = setup();
    expect(server.last().url).toBe(WS_URL);
    expect(statuses).toEqual(['connecting']);
    server.last().open();
    expect(statuses).toEqual(['connecting', 'open']);
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 9 }]);

    server.last().receive({ t: 'ready', boardId: 9, version: 3 });
    server.last().receive(created(9, 4));
    server.last().receive(created(8, 4)); // outro quadro
    // Evento deste quadro com a tarefa de outro: também fica de fora.
    server.last().receive({ t: 'task.updated', boardId: 9, task: makeTask({ id: 7, boardId: 8 }), version: 5 });
    server.last().receive('não é JSON');
    server.last().receive(JSON.stringify({ t: 'task.created', boardId: 9, version: 5 })); // sem a tarefa
    server.last().receive(JSON.stringify({ t: 'ready', boardId: 9, version: 5, extra: 1 })); // campo a mais
    expect(events).toEqual([{ t: 'ready', boardId: 9, version: 3 }, created(9, 4)]);
  });

  it('caiu: espera e reconecta, com espera crescente; a assinatura aceita (ready) volta ao começo', () => {
    const { server, statuses } = setup();
    server.last().open();
    server.last().serverClose(1006);
    expect(statuses.at(-1)).toBe('waiting');
    vi.advanceTimersByTime(999);
    expect(server.sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(server.sockets).toHaveLength(2);

    server.last().serverClose(1006); // não chegou a abrir
    vi.advanceTimersByTime(1999);
    expect(server.sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(server.sockets).toHaveLength(3);

    server.last().open();
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 9 }]);
    server.last().receive({ t: 'ready', boardId: 9, version: 0 });
    server.last().serverClose(1001); // o servidor reiniciou
    vi.advanceTimersByTime(1000);
    expect(server.sockets).toHaveLength(4);
  });

  it('abrir e fechar sem a assinatura ser aceita (4008, 4400) não zera a espera', () => {
    const { server } = setup();
    server.last().open();
    server.last().serverClose(WS_CLOSE.RATE_LIMITED);
    vi.advanceTimersByTime(1000);
    expect(server.sockets).toHaveLength(2);
    server.last().open();
    server.last().serverClose(WS_CLOSE.RATE_LIMITED);
    vi.advanceTimersByTime(1999);
    expect(server.sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(server.sockets).toHaveLength(3);
    server.last().open();
    server.last().serverClose(WS_CLOSE.INVALID_MESSAGE);
    vi.advanceTimersByTime(3999);
    expect(server.sockets).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(server.sockets).toHaveLength(4);
  });

  it('4003 e 4004: param de vez e avisam, sem reconectar', () => {
    for (const code of [WS_CLOSE.REMOVED, WS_CLOSE.NO_ACCESS]) {
      const { server, statuses, lost } = setup();
      server.last().open();
      server.last().serverClose(code);
      expect(lost).toEqual([code]);
      expect(statuses.at(-1)).toBe('stopped');
      vi.advanceTimersByTime(10 * RECONNECT_MAX_MS);
      expect(server.sockets).toHaveLength(1);
    }
  });

  it('4001: avisa que a sessão acabou e segue tentando com espera', () => {
    const { server, sessionEnded } = setup();
    server.last().open();
    server.last().serverClose(WS_CLOSE.SESSION_ENDED);
    expect(sessionEnded).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(server.sockets).toHaveLength(2);
  });

  it('sem rede, nem tenta; reconnectNow (a rede voltou) abre na hora', () => {
    let online = false;
    const { server, socket, statuses } = setup({ isOnline: () => online });
    expect(server.sockets).toHaveLength(0);
    expect(statuses).toEqual(['waiting']);
    socket.reconnectNow();
    expect(server.sockets).toHaveLength(0);
    online = true;
    socket.reconnectNow();
    expect(server.sockets).toHaveLength(1);
  });

  it('reconnectNow com a conexão aberta não faz nada; esperando, cancela a espera e abre já', () => {
    const { server, socket } = setup();
    server.last().open();
    socket.reconnectNow();
    expect(server.sockets).toHaveLength(1);
    server.last().serverClose(1006);
    socket.reconnectNow();
    expect(server.sockets).toHaveLength(2);
    vi.advanceTimersByTime(5000);
    expect(server.sockets).toHaveLength(2);
  });

  it('close: fecha com 1000, para de vez e ignora o que a conexão antiga ainda mandar', () => {
    const { server, socket, events, statuses } = setup();
    const first = server.last();
    first.open();
    socket.close();
    expect(first.closedWith).toBe(1000);
    expect(statuses.at(-1)).toBe('stopped');
    first.receive(created(9, 1));
    first.serverClose(1006);
    vi.advanceTimersByTime(10 * RECONNECT_MAX_MS);
    expect(events).toEqual([]);
    expect(server.sockets).toHaveLength(1);
    socket.reconnectNow();
    expect(server.sockets).toHaveLength(1);
  });

  it('o transporte que lança na abertura vira uma nova tentativa', () => {
    const server = createFakeSocketServer();
    let fail = true;
    openBoardSocket({
      boardId: 9,
      url: WS_URL,
      connect: (url, handlers) => {
        if (fail) throw new Error('recusado');
        return server.connect(url, handlers);
      },
      onEvent: () => undefined,
      random: () => 0,
    });
    expect(server.sockets).toHaveLength(0);
    fail = false;
    vi.advanceTimersByTime(1000);
    expect(server.sockets).toHaveLength(1);
  });
});

describe('browserConnect', () => {
  class StubWebSocket {
    static last: StubWebSocket | undefined;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: { code: number }) => void) | null = null;
    readonly sent: string[] = [];
    closedWith: number | undefined;
    constructor(readonly url: string) {
      StubWebSocket.last = this;
    }
    send(text: string) {
      this.sent.push(text);
    }
    close(code?: number) {
      this.closedWith = code;
    }
  }

  it('usa o WebSocket do navegador: só texto chega como mensagem; o close leva o código', () => {
    vi.stubGlobal('WebSocket', StubWebSocket);
    const seen: string[] = [];
    const handlers = { onOpen: vi.fn(), onMessage: (text: string) => seen.push(text), onClose: vi.fn() };
    const connection = browserConnect(WS_URL, handlers);
    const stub = StubWebSocket.last as StubWebSocket;
    expect(stub.url).toBe(WS_URL);
    stub.onopen?.();
    expect(handlers.onOpen).toHaveBeenCalledOnce();
    stub.onmessage?.({ data: '{"t":"ready"}' });
    stub.onmessage?.({ data: new Blob(['binário']) });
    expect(seen).toEqual(['{"t":"ready"}']);
    stub.onclose?.({ code: 4003 });
    expect(handlers.onClose).toHaveBeenCalledWith(4003);
    connection.send('oi');
    connection.close(1000);
    expect(stub.sent).toEqual(['oi']);
    expect(stub.closedWith).toBe(1000);
  });
});
