import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import fastifyCookie from '@fastify/cookie';
import {
  WS_CLOSE,
  WS_MAX_CLIENT_MESSAGE_BYTES,
  WS_PATH,
  parseClientMessage,
  type ClientMessage,
  type PresenceMessage,
} from '@quadro/shared';
import type { FastifyInstance } from 'fastify';
import { WebSocketServer, type RawData, type ServerOptions, type WebSocket } from 'ws';
import { isActiveMember, requireMember } from '../auth/access';
import { isSessionStillValid, resolveSessionUser, type SessionResolverDeps } from '../auth/session';
import type { Now } from '../clock';
import type { GuardOptions } from '../config';
import { HttpError } from '../http/errors';
import { isAllowedHost, isAllowedOrigin } from '../http/guard';
import { ipRateKey, type Limiters } from '../http/rateLimit';
import type { BoardRepository } from '../repositories/boardRepository';
import { hashSessionToken } from '../repositories/sessionRepository';
import { hasProfile } from '../repositories/userRepository';
import type { BoardHub } from './boardHub';
import { clientIp } from './clientIp';
import type { Connection, ConnectionRegistry } from './connections';
import { DEFAULT_PRESENCE_FLUSH_MS, createPresence, type PresenceStats } from './presence';

/**
 * O WebSocket do tempo real (Fase 3a), em `/ws`, fora da tabela de rotas do
 * Fastify: é a segunda porta de entrada do servidor, e o teste dela é uma lista
 * fechada como a das rotas públicas (só `/ws` responde algo diferente de 404).
 *
 * O socket só entrega eventos do servidor. Toda mutação continua por HTTP.
 *
 * No upgrade, nesta ordem (qualquer falha responde HTTP sem corpo e fecha):
 *  1. caminho exatamente `/ws` (igualdade de texto, sem query) → senão 404;
 *  2. `GET` com `Upgrade: websocket` → senão 400 (antes do cookie: outro
 *     protocolo não aciona os efeitos da sessão);
 *  3. limite por IP, só atrás do proxy → 429;
 *  4. Host permitido → 403;
 *  5. Origin presente e exata → 403, ANTES de ler o cookie;
 *  6. sessão pelo cookie → 401; perfil por criar → 403;
 *  7. limite de upgrades por sessão → 429;
 *  8. tetos de conexões (registro) → 429;
 *  9. handshake do `ws`.
 *
 * Nada aqui pode derrubar o processo: todo socket e toda conexão têm ouvinte
 * de `error`, e o upgrade, as mensagens e a varredura ficam em try/catch.
 *
 * Mensagens do cliente (Fase 3b.1), cada tipo com o seu orçamento:
 *  - `sub`: 30 por minuto por socket; revalida a sessão e o vínculo, como o HTTP;
 *  - `cursor` e `drag` (presença): 40 por segundo por socket e 60 por pessoa,
 *    somando os sockets dela. Nunca revalidam nem renovam a sessão (O4): a
 *    varredura e a revogação na hora cobrem. O `drag` só é repassado se a
 *    tarefa é do quadro assinado, com um cache de 32 respostas por socket
 *    (zerado a cada `sub`) e até 60 consultas por minuto; passou disso, o
 *    `drag` não é repassado, e o socket continua.
 *
 * Log: só `{ws:'upgrade', status}`, `{ws:'close', code}` e `{ws, kind}`.
 * Nunca IP, cookie, Origin, quadro nem headers (o `tailscale serve` põe o
 * e-mail da pessoa em `Tailscale-User-*`).
 */

export interface RealtimeOptions {
  /** Intervalo do ping e da revalidação da sessão. 0 = sem timer (os testes chamam `sweep`). */
  pingIntervalMs?: number;
  /** `sub` por minuto, por socket. */
  subsPerMinute?: number;
  /** Mensagens de presença (`cursor` e `drag`) por segundo, por socket. */
  presencePerSecond?: number;
  /** Mensagens de presença por segundo, por pessoa, somando todos os sockets dela (R4). */
  presencePerUserPerSecond?: number;
  /** Consultas ao banco para validar o `taskId` do `drag`, por minuto, por socket. */
  taskChecksPerMinute?: number;
  /** Intervalo do envio da presença. 0 = sem timer (os testes chamam `flushPresence`). */
  presenceFlushMs?: number;
  /** Quanto o desligamento espera os clientes responderem ao 1001 antes de derrubar. */
  shutdownGraceMs?: number;
}

export const DEFAULT_PING_INTERVAL_MS = 30_000;
export const DEFAULT_SUBS_PER_MINUTE = 30;
export const DEFAULT_PRESENCE_PER_SECOND = 40;
export const DEFAULT_PRESENCE_PER_USER_PER_SECOND = 60;
export const DEFAULT_TASK_CHECKS_PER_MINUTE = 60;
export const DEFAULT_SHUTDOWN_GRACE_MS = 500;
/** Respostas guardadas por socket na validação do `drag` (B1 da revisão da 3b.1). */
export const TASK_CHECK_CACHE_SIZE = 32;
const SECOND = 1000;
const MINUTE = 60_000;
/** Quanto o `ws` espera o fechamento do cliente depois do nosso, antes de derrubar o TCP. */
export const CLOSE_TIMEOUT_MS = 5000;

/**
 * O `closeTimeout` existe no `ws` 8.23 (o servidor repassa as opções a cada
 * socket, que guarda `_closeTimeout`), mas o `@types/ws` 8.18 ainda não o
 * declara. Ao atualizar os tipos, troque por `ServerOptions` puro.
 */
type ServerOptionsWithCloseTimeout = ServerOptions & { closeTimeout: number };

export interface RealtimeDeps {
  guard: GuardOptions;
  /** Nome do cookie da sessão (`quadro_session` ou `__Host-quadro_session`). */
  cookieName: string;
  /** Atrás do proxy em 127.0.0.1: liga o limite e o teto por IP. */
  behindProxy: boolean;
  session: SessionResolverDeps;
  boards: BoardRepository;
  /** Versão atual do quadro, para o `ready`. */
  boardVersion: (boardId: number) => number;
  registry: ConnectionRegistry;
  hub: BoardHub;
  limits: Pick<Limiters, 'wsUpgradeIp' | 'wsUpgradeSession'>;
  now: Now;
}

export interface RealtimeHandle {
  hub: BoardHub;
  registry: ConnectionRegistry;
  /** Uma varredura: ping, quem não respondeu cai, e a sessão de cada conexão é revalidada. */
  sweep(): void;
  /** Manda a presença pendente agora (com `presenceFlushMs: 0`, os testes chamam). */
  flushPresence(): void;
  /** Tamanho do estado da presença na memória, com os orçamentos por pessoa (`budgets`). */
  presenceStats(): RealtimePresenceStats;
}

export interface RealtimePresenceStats extends PresenceStats {
  /** Pessoas com orçamento de presença na memória (sai quando ela fica sem conexões). */
  budgets: number;
}

/** Janela fixa de um orçamento. */
interface Budget {
  start: number;
  count: number;
}

/** Conta mais uma no orçamento; false = passou do limite. */
function spend(budget: Budget, at: number, windowMs: number, max: number): boolean {
  // O relógio que volta (um ajuste do NTP) também reinicia a janela (O4 da revisão do código).
  if (at < budget.start || at - budget.start >= windowMs) {
    budget.start = at;
    budget.count = 0;
  }
  budget.count += 1;
  return budget.count <= max;
}

interface SocketState {
  subs: Budget;
  presence: Budget;
  taskChecks: Budget;
  /** taskId → é do quadro assinado. Zerado a cada `sub`; o mais antigo sai primeiro. */
  tasks: Map<number, boolean>;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** O tempo real: o hub (publicar e revogar), o registro e a varredura. */
    realtime: RealtimeHandle;
  }
}

/** Só o tipo do erro vai para o log, nunca a mensagem (pode levar dado). */
function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  try {
    return fastifyCookie.parse(header)[name] ?? null;
  } catch {
    return null;
  }
}

function toText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8');
}

const ignoreSocketError = (): void => {
  // Conexão resetada pelo cliente: o socket some sozinho, e não há o que registrar.
};

export function registerRealtime(app: FastifyInstance, deps: RealtimeDeps, options: RealtimeOptions = {}): RealtimeHandle {
  const pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
  const subsPerMinute = options.subsPerMinute ?? DEFAULT_SUBS_PER_MINUTE;
  const presencePerSecond = options.presencePerSecond ?? DEFAULT_PRESENCE_PER_SECOND;
  const presencePerUserPerSecond = options.presencePerUserPerSecond ?? DEFAULT_PRESENCE_PER_USER_PER_SECOND;
  const taskChecksPerMinute = options.taskChecksPerMinute ?? DEFAULT_TASK_CHECKS_PER_MINUTE;
  const shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  const { registry, hub } = deps;
  const presence = createPresence(hub, {
    flushMs: options.presenceFlushMs ?? DEFAULT_PRESENCE_FLUSH_MS,
    onError: (error) => logError('presence', error),
  });
  /** O orçamento de presença de cada pessoa, somando os sockets dela. Sai quando ela fica sem conexões. */
  const userBudgets = new Map<number, Budget>();
  registry.onRemove((connection) => {
    if (registry.forUser(connection.userId).length === 0) userBudgets.delete(connection.userId);
  });
  const serverOptions: ServerOptionsWithCloseTimeout = {
    noServer: true,
    maxPayload: WS_MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
    clientTracking: false,
    // O navegador nunca manda ping: sem resposta automática, sem pong para amplificar.
    autoPong: false,
    // Depois do nosso close, o `ws` ainda espera o do cliente: 5 s, e não 30, com o TCP aberto.
    closeTimeout: CLOSE_TIMEOUT_MS,
  };
  const wss = new WebSocketServer(serverOptions);
  /** Os `WebSocket` abertos, para o desligamento derrubar quem não respondeu ao 1001. */
  const live = new Set<WebSocket>();

  function logError(where: string, error: unknown): void {
    app.log.warn({ ws: where, kind: errorKind(error) });
  }

  function refuse(socket: Duplex, status: number): void {
    app.log.info({ ws: 'upgrade', status });
    if (socket.destroyed) return;
    if (!socket.writable) {
      socket.destroy();
      return;
    }
    socket.once('finish', () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  function onMessage(connection: Connection, state: SocketState, data: RawData, isBinary: boolean) {
    // Já fechada pelo servidor (4400, 4004, 4008…): o `ws` ainda entrega o que
    // estava no caminho, e um `sub` agora a poria num quadro de onde ninguém a tiraria.
    if (!registry.has(connection)) return;
    const message = isBinary ? null : parseClientMessage(toText(data));
    if (!message) {
      registry.close(connection, WS_CLOSE.INVALID_MESSAGE);
      return;
    }
    const at = deps.now().getTime();
    if (message.t === 'sub') onSub(connection, state, message, at);
    else onPresence(connection, state, message, at);
  }

  function onSub(connection: Connection, state: SocketState, message: Extract<ClientMessage, { t: 'sub' }>, at: number) {
    if (!spend(state.subs, at, MINUTE, subsPerMinute)) {
      registry.close(connection, WS_CLOSE.RATE_LIMITED);
      return;
    }
    // A sessão ainda vale e a pessoa é membro ativo, a mesma checagem do HTTP.
    if (!isSessionStillValid(deps.session, connection.tokenHash, connection.userId)) {
      registry.close(connection, WS_CLOSE.SESSION_ENDED);
      return;
    }
    try {
      requireMember(deps.boards, message.boardId, connection.userId);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      registry.close(connection, WS_CLOSE.NO_ACCESS);
      return;
    }
    if (!hub.subscribe(connection, message.boardId, message.cursors === true)) {
      registry.close(connection, WS_CLOSE.RATE_LIMITED);
      return;
    }
    // As respostas da validação do `drag` eram do quadro anterior (R3).
    state.tasks.clear();
    // Síncrono: nenhuma mutação roda entre o subscribe e a leitura da versão.
    hub.send(connection, { t: 'ready', boardId: message.boardId, version: deps.boardVersion(message.boardId) });
    presence.sendSnapshot(connection);
  }

  function onPresence(connection: Connection, state: SocketState, message: PresenceMessage, at: number) {
    // Presença sem quadro assinado: o cliente não segue o protocolo.
    if (connection.boardId === null) {
      registry.close(connection, WS_CLOSE.INVALID_MESSAGE);
      return;
    }
    if (!spend(state.presence, at, SECOND, presencePerSecond)) {
      registry.close(connection, WS_CLOSE.RATE_LIMITED);
      return;
    }
    let userBudget = userBudgets.get(connection.userId);
    if (!userBudget) {
      userBudget = { start: at, count: 0 };
      userBudgets.set(connection.userId, userBudget);
    }
    if (!spend(userBudget, at, SECOND, presencePerUserPerSecond)) {
      registry.close(connection, WS_CLOSE.RATE_LIMITED);
      return;
    }
    if (message.t === 'cursor') {
      presence.update(connection, { cursor: message.at });
      return;
    }
    // A tarefa pode ter sido apagada no meio do arraste: um `drag` inválido é só descartado.
    if (message.drag !== null && !taskInBoard(connection, state, message.drag.taskId, at)) return;
    presence.update(connection, { drag: message.drag });
  }

  /** A tarefa é do quadro assinado, e a pessoa é membro ativo dele. */
  function taskInBoard(connection: Connection, state: SocketState, taskId: number, at: number): boolean {
    const cached = state.tasks.get(taskId);
    if (cached !== undefined) {
      // Volta para o fim: é o mais recente.
      state.tasks.delete(taskId);
      state.tasks.set(taskId, cached);
      return cached;
    }
    // Toda consulta conta, inclusive a de um id que não existe.
    if (!spend(state.taskChecks, at, MINUTE, taskChecksPerMinute)) return false;
    const valid = deps.boards.taskBoardForMember(taskId, connection.userId) === connection.boardId;
    state.tasks.set(taskId, valid);
    if (state.tasks.size > TASK_CHECK_CACHE_SIZE) {
      const oldest = state.tasks.keys().next();
      if (!oldest.done) state.tasks.delete(oldest.value);
    }
    return valid;
  }

  function accept(connection: Connection, ws: WebSocket): void {
    live.add(ws);
    app.log.info({ ws: 'upgrade', status: 101 });
    const start = deps.now().getTime();
    const state: SocketState = {
      subs: { start, count: 0 },
      presence: { start, count: 0 },
      taskChecks: { start, count: 0 },
      tasks: new Map(),
    };
    // Frame grande demais (1009), UTF-8 inválido, frame sem máscara: o `ws` fecha sozinho depois do `error`.
    ws.on('error', (error) => logError('socket', error));
    ws.on('pong', () => {
      connection.alive = true;
    });
    ws.on('close', (code) => {
      live.delete(ws);
      registry.remove(connection);
      // Mesmo que já tivesse saído do registro: nenhuma conexão fechada fica num quadro.
      hub.unsubscribe(connection);
      app.log.info({ ws: 'close', code });
    });
    ws.on('message', (data, isBinary) => {
      try {
        onMessage(connection, state, data, isBinary);
      } catch (error) {
        logError('message', error);
        registry.close(connection, 1011);
      }
    });
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (req.url !== WS_PATH) return refuse(socket, 404);
    if (req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket') return refuse(socket, 400);
    const ipKey = deps.behindProxy ? ipRateKey(clientIp(req, true)) : null;
    if (ipKey !== null && !deps.limits.wsUpgradeIp.hit(ipKey)) return refuse(socket, 429);
    if (!isAllowedHost(req.headers.host, deps.guard)) return refuse(socket, 403);
    if (!isAllowedOrigin(req.headers.origin, deps.guard, true)) return refuse(socket, 403);

    const token = readCookie(req.headers.cookie, deps.cookieName);
    const user = token === null ? null : resolveSessionUser(deps.session, token);
    if (token === null || user === null) return refuse(socket, 401);
    if (!hasProfile(user)) return refuse(socket, 403);
    const tokenHash = hashSessionToken(token);
    if (!deps.limits.wsUpgradeSession.hit(tokenHash)) return refuse(socket, 429);

    const reservation = registry.reserve({ userId: user.id, tokenHash, ipKey });
    if (typeof reservation === 'string') return refuse(socket, 429);
    // Handshake recusado pelo `ws` (chave inválida, versão) ou socket que caiu no meio: a vaga volta.
    socket.once('close', () => reservation.release());
    wss.handleUpgrade(req, socket, head, (ws) => {
      const connection = reservation.open(ws);
      if (connection) accept(connection, ws);
    });
  }

  function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', ignoreSocketError);
    try {
      upgrade(req, socket, head);
    } catch (error) {
      logError('upgrade', error);
      refuse(socket, 500);
    }
  }

  function sweep(): void {
    // Uma consulta por sessão e uma por par quadro/pessoa, não por socket.
    const verdicts = new Map<string, boolean>();
    const memberships = new Map<string, boolean>();
    for (const connection of registry.connections()) {
      try {
        if (!connection.alive) {
          registry.terminate(connection);
          continue;
        }
        let valid = verdicts.get(connection.tokenHash);
        if (valid === undefined) {
          valid = isSessionStillValid(deps.session, connection.tokenHash, connection.userId);
          verdicts.set(connection.tokenHash, valid);
        }
        if (!valid) {
          registry.close(connection, WS_CLOSE.SESSION_ENDED);
          continue;
        }
        // O vínculo com o quadro assinado também é reconferido: uma remoção que
        // não passou pelo notifier (SQL num incidente, uma rota que esqueceu) cai aqui.
        const boardId = connection.boardId;
        if (boardId !== null) {
          const key = `${boardId}:${connection.userId}`;
          let member = memberships.get(key);
          if (member === undefined) {
            member = isActiveMember(deps.boards.membership(boardId, connection.userId));
            memberships.set(key, member);
          }
          if (!member) {
            registry.close(connection, WS_CLOSE.NO_ACCESS);
            continue;
          }
        }
        connection.alive = false;
        connection.socket.ping();
      } catch (error) {
        logError('sweep', error);
        registry.terminate(connection);
      }
    }
  }

  app.server.on('upgrade', onUpgrade);
  const timer = pingIntervalMs > 0 ? setInterval(sweep, pingIntervalMs) : null;
  timer?.unref();

  // No `preClose`, e não no `onClose`: o `server.close()` do Fastify espera as
  // conexões abertas, e um socket de WebSocket seguraria o desligamento.
  app.addHook('preClose', async () => {
    if (timer) clearInterval(timer);
    presence.close();
    app.server.off('upgrade', onUpgrade);
    const open = [...live];
    for (const connection of registry.connections()) registry.close(connection, WS_CLOSE.GOING_AWAY);
    const pending = open.filter((ws) => ws.readyState !== ws.CLOSED);
    if (pending.length > 0) {
      let wait: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all(pending.map((ws) => new Promise<void>((resolve) => ws.once('close', () => resolve())))),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, shutdownGraceMs);
        }),
      ]);
      clearTimeout(wait);
    }
    for (const ws of live) ws.terminate();
  });

  return {
    hub,
    registry,
    sweep,
    flushPresence: presence.flush,
    presenceStats: () => ({ ...presence.stats(), budgets: userBudgets.size }),
  };
}
