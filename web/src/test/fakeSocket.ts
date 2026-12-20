import type { ServerEvent } from '@quadro/shared';
import type { ConnectSocket, SocketConnection, SocketHandlers } from '../realtime/boardSocket';

/**
 * Um WebSocket falso: o teste faz o papel do servidor (`open`, `receive`,
 * `serverClose`), e o cliente usa `send` e `close` como no navegador.
 */
export class FakeSocket implements SocketConnection {
  readonly sent: string[] = [];
  /** O código com que o cliente fechou (`null` = sem código); `undefined` = o cliente não fechou. */
  closedWith: number | null | undefined = undefined;

  constructor(
    readonly url: string,
    private readonly handlers: SocketHandlers,
  ) {}

  /** O servidor aceitou a conexão. */
  open(): void {
    this.handlers.onOpen();
  }

  /** Uma mensagem do servidor (o evento vira JSON; um texto vai como veio). */
  receive(event: ServerEvent | string): void {
    this.handlers.onMessage(typeof event === 'string' ? event : JSON.stringify(event));
  }

  /** O servidor (ou a rede) fechou com o código. */
  serverClose(code: number): void {
    this.handlers.onClose(code);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(code?: number): void {
    this.closedWith = code ?? null;
  }

  /** As mensagens que o cliente mandou, lidas do JSON. */
  messages(): unknown[] {
    return this.sent.map((text) => JSON.parse(text) as unknown);
  }
}

export interface FakeSocketServer {
  /** Para o `SocketProvider` (ou o `openBoardSocket`). */
  connect: ConnectSocket;
  /** Todos os sockets que o cliente abriu, na ordem. */
  readonly sockets: FakeSocket[];
  /** O último socket aberto. */
  last(): FakeSocket;
  /** Os que o cliente ainda não fechou. */
  live(): FakeSocket[];
}

export function createFakeSocketServer(): FakeSocketServer {
  const sockets: FakeSocket[] = [];
  return {
    connect: (url, handlers) => {
      const socket = new FakeSocket(url, handlers);
      sockets.push(socket);
      return socket;
    },
    sockets,
    last() {
      const socket = sockets.at(-1);
      if (!socket) throw new Error('nenhum socket foi aberto');
      return socket;
    },
    live: () => sockets.filter((socket) => socket.closedWith === undefined),
  };
}
