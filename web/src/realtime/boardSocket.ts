import { WS_CLOSE, WS_PATH, parseServerEvent, type PresenceMessage, type ServerEvent } from '@quadro/shared';

/**
 * A conexão de tempo real de um quadro (Fase 3a), sem React.
 *
 * O WebSocket só recebe eventos do servidor: toda mutação continua por HTTP.
 * Ao abrir, assina o quadro (`sub`); ao cair, tenta de novo com espera
 * crescente (1 s a 30 s, com variação aleatória). Os eventos são validados
 * pelo schema do shared, e o que não for do quadro assinado é descartado.
 *
 * Presença (Fase 3b.1): o `sub` leva `cursors` (o desktop pede o ponteiro e o
 * arraste dos outros), e `send` manda o ponteiro e o arraste, só depois do
 * `ready` da conexão atual. Fora disso, descarta, sem fila.
 */

/** O que a conexão recebe do transporte. */
export interface SocketHandlers {
  onOpen(): void;
  /** Só frames de texto; binário é descartado no transporte. */
  onMessage(text: string): void;
  onClose(code: number): void;
}

export interface SocketConnection {
  send(text: string): void;
  close(code?: number): void;
}

/** Abre o transporte. O real (`browserConnect`) usa o WebSocket do navegador; o dos testes é falso. */
export type ConnectSocket = (url: string, handlers: SocketHandlers) => SocketConnection;

/** WebSocket do navegador. Erro de conexão vira um `close` (o navegador sempre manda os dois). */
export const browserConnect: ConnectSocket = (url, handlers) => {
  const socket = new WebSocket(url);
  socket.onopen = () => handlers.onOpen();
  socket.onmessage = (event: MessageEvent<unknown>) => {
    if (typeof event.data === 'string') handlers.onMessage(event.data);
  };
  socket.onclose = (event: CloseEvent) => handlers.onClose(event.code);
  return {
    send: (text) => socket.send(text),
    close: (code) => socket.close(code),
  };
};

/** `ws://` ou `wss://` na própria origem da página (o Vite faz o proxy no dev). */
export function socketUrl(location: Pick<Location, 'protocol' | 'host'>): string {
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${WS_PATH}`;
}

export const RECONNECT_MIN_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;

/** Espera antes da tentativa `attempt` (0, 1, 2…): dobra a cada vez, com até +50% aleatório, no máximo 30 s. */
export function reconnectDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(attempt, 10));
  return Math.min(RECONNECT_MAX_MS, Math.round(base * (1 + 0.5 * random())));
}

/**
 * - `connecting`: abrindo;
 * - `open`: aberta (o `sub` já foi);
 * - `waiting`: fora do ar, esperando a próxima tentativa ou a rede voltar;
 * - `stopped`: não tenta mais (fechada, ou o quadro saiu do alcance).
 */
export type BoardSocketStatus = 'connecting' | 'open' | 'waiting' | 'stopped';

export interface BoardSocketOptions {
  boardId: number;
  url: string;
  connect: ConnectSocket;
  onEvent(event: ServerEvent): void;
  onStatus?(status: BoardSocketStatus): void;
  /** 4001: a sessão acabou. A reconexão segue com espera; quem chama decide se encerra antes. */
  onSessionEnded?(): void;
  /** 4003 (removido) ou 4004 (sem acesso): não reconecta a este quadro. */
  onBoardLost?(code: typeof WS_CLOSE.REMOVED | typeof WS_CLOSE.NO_ACCESS): void;
  /** Sem rede, nem tenta: espera o `reconnectNow` do evento `online`. */
  isOnline?(): boolean;
  /** Pede o ponteiro e o arraste dos outros no `sub` (o desktop). Padrão: false. */
  cursors?: boolean;
  random?(): number;
}

export interface BoardSocket {
  /** Tenta já (a rede voltou, a aba ficou visível), se não estiver aberta nem parada. */
  reconnectNow(): void;
  /** Encerra de vez. */
  close(): void;
  /**
   * Manda uma mensagem de presença. Só com a conexão aberta e depois do `ready`
   * dela; fora disso, descarta (sem fila) e devolve false.
   */
  send(message: PresenceMessage): boolean;
  /** O layout mudou entre desktop e celular: um `sub` novo com o pedido de cursores, se a conexão estiver aberta. */
  setCursors(cursors: boolean): void;
}

const NORMAL_CLOSURE = 1000;

export function openBoardSocket(options: BoardSocketOptions): BoardSocket {
  const isOnline = options.isOnline ?? (() => true);
  let connection: SocketConnection | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let stopped = false;
  // Cada tentativa tem um número: o que chegar de uma conexão antiga é ignorado.
  let generation = 0;
  // A tentativa que abriu e a que recebeu o `ready` (0 = nenhuma).
  let openedIn = 0;
  let readyIn = 0;
  let cursors = options.cursors ?? false;

  function subscribeMessage(): string {
    return JSON.stringify({ t: 'sub', boardId: options.boardId, cursors });
  }

  function setStatus(status: BoardSocketStatus): void {
    options.onStatus?.(status);
  }

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function scheduleRetry(): void {
    setStatus('waiting');
    clearTimer();
    timer = setTimeout(start, reconnectDelay(attempt, options.random));
    attempt += 1;
  }

  function stop(): void {
    stopped = true;
    clearTimer();
    generation += 1;
    setStatus('stopped');
  }

  function handleClose(code: number): void {
    if (code === WS_CLOSE.REMOVED || code === WS_CLOSE.NO_ACCESS) {
      stop();
      options.onBoardLost?.(code);
      return;
    }
    scheduleRetry();
    if (code === WS_CLOSE.SESSION_ENDED) options.onSessionEnded?.();
  }

  function start(): void {
    timer = null;
    if (stopped || connection) return;
    if (!isOnline()) {
      setStatus('waiting');
      return;
    }
    const mine = ++generation;
    const current = () => mine === generation && !stopped;
    setStatus('connecting');
    try {
      connection = options.connect(options.url, {
        onOpen() {
          if (!current()) return;
          openedIn = mine;
          setStatus('open');
          connection?.send(subscribeMessage());
        },
        onMessage(text) {
          if (!current()) return;
          const event = parseServerEvent(text);
          // O que não passa no schema ou não é deste quadro não entra no cache
          // (nem a tarefa de outro quadro dentro de um evento deste).
          if (!event || event.boardId !== options.boardId) return;
          if ('task' in event && event.task.boardId !== options.boardId) return;
          // A espera só volta ao começo quando a assinatura foi aceita: abrir e
          // fechar logo em seguida (4008, 4400) continua esperando cada vez mais.
          if (event.t === 'ready') {
            attempt = 0;
            readyIn = mine;
          }
          options.onEvent(event);
        },
        onClose(code) {
          if (!current()) return;
          connection = null;
          handleClose(code);
        },
      });
    } catch {
      // URL recusada, limite do navegador: tenta de novo mais tarde.
      connection = null;
      scheduleRetry();
    }
  }

  start();

  return {
    reconnectNow() {
      if (stopped || connection) return;
      clearTimer();
      start();
    },
    close() {
      if (stopped) return;
      const open = connection;
      connection = null;
      stop();
      try {
        open?.close(NORMAL_CLOSURE);
      } catch {
        // Já estava fechada.
      }
    },
    send(message) {
      if (stopped || !connection || readyIn !== generation) return false;
      try {
        connection.send(JSON.stringify(message));
        return true;
      } catch {
        // Fechando: a presença não tem fila.
        return false;
      }
    },
    setCursors(value) {
      if (value === cursors) return;
      cursors = value;
      if (stopped || !connection || openedIn !== generation) return;
      try {
        connection.send(subscribeMessage());
      } catch {
        // Fechando: o próximo `sub` (na reconexão) já leva o valor novo.
      }
    },
  };
}
