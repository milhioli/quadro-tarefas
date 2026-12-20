import type { DatabaseSync } from 'node:sqlite';
import type { PublicInfo } from '@quadro/shared';
import fastifyCookie from '@fastify/cookie';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyServerOptions,
  type RouteOptions,
} from 'fastify';
import type { IdentityProvider } from './auth/identity';
import { createNameSuggestions } from './auth/nameSuggestions';
import { createPendingLogins, type PendingLogins } from './auth/pendingLogins';
import { registerSession, sessionCookie } from './auth/session';
import { disabledCalendarService, type CalendarService } from './calendar/calendarService';
import { systemNow, type Now } from './clock';
import { DEFAULT_GUARD_OPTIONS, type GuardOptions } from './config';
import { registerErrorHandling } from './http/errors';
import { registerGuard } from './http/guard';
import { createLimiters, registerMutationLimit, type LimitName, type RateRule } from './http/rateLimit';
import { registerWebRoutes, type WebDist } from './http/webDist';
import { createAccountRepository } from './repositories/accountRepository';
import { createAuditRepository } from './repositories/auditRepository';
import { createBoardRepository } from './repositories/boardRepository';
import { createSessionRepository } from './repositories/sessionRepository';
import { createTaskStore, type TaskLimits } from './repositories/taskRepository';
import { createUserRepository } from './repositories/userRepository';
import { registerAdminRoutes } from './routes/admin';
import { registerAuthRoutes } from './routes/auth';
import { registerBoardRoutes } from './routes/boards';
import { registerCalendarRoutes } from './routes/calendar';
import { registerHealthRoutes } from './routes/health';
import { registerInfoRoutes } from './routes/info';
import { registerInviteRoutes } from './routes/invites';
import { registerTaskRoutes } from './routes/tasks';
import { createBoardHub, type BoardHubOptions } from './realtime/boardHub';
import { createConnectionRegistry, type ConnectionLimits } from './realtime/connections';
import { createRealtimeNotifier } from './realtime/notifier';
import { registerRealtime, type RealtimeOptions } from './realtime/wsServer';
import { registerRetention } from './retention';

export const BODY_LIMIT_BYTES = 256 * 1024;

export const API_SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
});

export interface BuildAppOptions {
  db: DatabaseSync;
  now?: Now;
  logger?: FastifyServerOptions['logger'];
  guard?: GuardOptions;
  /** Observa cada rota registrada (usado para auditar o guard em teste). */
  onRoute?: (route: RouteOptions) => void;
  /** Agenda da Apple. Ausente = desligada. Recebe o logger do app. */
  calendar?: (log: FastifyBaseLogger) => CalendarService;
  auth?: AuthOptions;
  /** Contato e responsável, para `GET /api/info`. Padrão: os dois nulos. */
  info?: PublicInfo;
  /** Build do web (deploy e E2E de produção). Ausente = só a API, como no dev (o Vite serve o web). */
  webDist?: WebDist;
  /**
   * Atrás do proxy em 127.0.0.1 (o Caddy no deploy, o `tailscale serve` na
   * versão de casa): o IP do cliente vem do X-Forwarded-For que o proxy grava.
   * Só no modo público; nunca `true`.
   */
  behindProxy?: boolean;
  /** Troca pontual dos limites de taxa (testes). Padrão: RATE_LIMITS. */
  rateLimits?: Partial<Record<LimitName, RateRule>>;
  /** Tetos das tarefas e o disjuntor de disco. Padrão: DEFAULT_TASK_LIMITS (o index.ts lê QUADRO_DB_MAX_MB). */
  taskLimits?: Partial<TaskLimits>;
  /** Job diário de retenção (servidor normal). Desligado nos testes e no E2E. */
  retention?: boolean;
  /** Tempo real: o ping e os tetos de conexões e do hub. Padrão: os do plano (os testes trocam). */
  realtime?: RealtimeOptions & { connections?: Partial<ConnectionLimits>; hub?: Partial<BoardHubOptions> };
}

export interface AuthOptions {
  /** Origem pública do app. Padrão: http://127.0.0.1:5173. */
  appOrigin?: string | URL;
  /** E-mail que recebe o seq 0 e o papel de admin, uma vez só. */
  adminEmail?: string | null;
  /** Login Google (ou um falso, nos testes). Ausente = sem login Google. */
  identity?: IdentityProvider | null;
  /** Login de desenvolvimento (`POST /api/auth/dev/login`). Só o entrypoint de E2E e os testes ligam. */
  devLogin?: boolean;
  /** Logins Google em andamento. Padrão: um mapa em memória novo (os testes passam um com teto menor). */
  pendingLogins?: PendingLogins;
}

export const DEFAULT_APP_ORIGIN = 'http://127.0.0.1:5173';

/** Headers de segurança em toda resposta (inclusive erros e 403 do guard). */
export function registerSecurityHeaders(app: FastifyInstance): void {
  app.addHook('onRequest', async (_request, reply) => {
    reply.headers(API_SECURITY_HEADERS);
  });
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger: safeLoggerOptions(options.logger ?? false),
    bodyLimit: BODY_LIMIT_BYTES,
    trustProxy: options.behindProxy ? '127.0.0.1' : false,
    onProtoPoisoning: 'error',
    onConstructorPoisoning: 'error',
  });

  // Só JSON é aceito como corpo; text/plain viraria 415.
  app.removeContentTypeParser('text/plain');

  const onRoute = options.onRoute;
  if (onRoute) app.addHook('onRoute', (route) => onRoute(route));

  // Ordem importa (é a ordem de execução dos hooks): headers, guard, erros, cookie, sessão, rotas.
  registerSecurityHeaders(app);
  registerGuard(app, options.guard ?? DEFAULT_GUARD_OPTIONS);
  registerErrorHandling(app);
  app.register(fastifyCookie);

  const now = options.now ?? systemNow;
  const auth = options.auth ?? {};
  const appOrigin = new URL(auth.appOrigin ?? DEFAULT_APP_ORIGIN);
  const cookie = sessionCookie(appOrigin);
  const devLogin = auth.devLogin ?? false;
  const users = createUserRepository(options.db, now);
  const sessions = createSessionRepository(options.db, now);
  const audit = createAuditRepository(options.db, now);
  const suggestions = createNameSuggestions();
  const accounts = createAccountRepository(options.db);
  registerSession(app, { users, sessions, cookie, allowDevUsers: devLogin, now });
  const limits = createLimiters(now, options.rateLimits);
  registerMutationLimit(app, limits.mutation);

  // Tempo real: o repositório publica depois do commit, o hub entrega aos inscritos,
  // e as rotas de membros, sessão e conta avisam pelo notifier (revogação e members.changed).
  const registry = createConnectionRegistry(options.realtime?.connections);
  const hub = createBoardHub(registry, options.realtime?.hub);
  const realtime = createRealtimeNotifier(hub, app.log);

  registerAuthRoutes(app, {
    users,
    sessions,
    audit,
    cookie,
    suggestions,
    adminEmail: auth.adminEmail ?? null,
    devLogin,
    appOrigin,
    identity: auth.identity ?? null,
    pending: auth.pendingLogins ?? createPendingLogins(now),
    limits,
    accounts,
    realtime,
    now,
  });

  const store = createTaskStore(options.db, now, options.taskLimits, (boardId, event) => {
    try {
      hub.publish(boardId, event);
    } catch (error) {
      app.log.warn({ ws: 'publish', kind: error instanceof Error ? error.name : typeof error });
    }
  });
  const boards = createBoardRepository(options.db, now);
  app.decorate(
    'realtime',
    registerRealtime(
      app,
      {
        guard: options.guard ?? DEFAULT_GUARD_OPTIONS,
        cookieName: cookie.name,
        behindProxy: options.behindProxy ?? false,
        session: { users, sessions, allowDevUsers: devLogin, now },
        boards,
        boardVersion: (boardId) => store.forBoard(boardId).version(),
        registry,
        hub,
        limits,
        now,
      },
      options.realtime,
    ),
  );
  registerHealthRoutes(app);
  registerInfoRoutes(app, options.info ?? { contactEmail: null, operatorName: null });
  registerBoardRoutes(app, { boards, store, users, audit, limits, realtime });
  registerTaskRoutes(app, { store, boards });
  registerInviteRoutes(app, { boards, audit, realtime });
  registerAdminRoutes(app, { users, audit, accounts, suggestions, realtime });
  registerCalendarRoutes(app, options.calendar ? options.calendar(app.log) : disabledCalendarService, now);
  if (options.webDist) registerWebRoutes(app, options.webDist, appOrigin);
  if (options.retention) {
    registerRetention(app, {
      db: options.db,
      now,
      accounts,
      audit,
      suggestions,
      onAccountDeleted: (userId, result) => realtime.accountDeleted(userId, result),
      onMembersChanged: (boardIds) => realtime.membersChanged(boardIds),
    });
  }

  return app;
}

/**
 * Serializadores do log: só método e caminho, nunca a query (o callback do
 * Google traz `code` e `state`), headers (cookie) nem corpo.
 */
export const SAFE_LOG_SERIALIZERS = Object.freeze({
  req(request: { method: string; url: string }) {
    return { method: request.method, url: request.url.split('?')[0] };
  },
  res(reply: { statusCode: number }) {
    return { statusCode: reply.statusCode };
  },
});

export function safeLoggerOptions(logger: FastifyServerOptions['logger']): FastifyServerOptions['logger'] {
  if (!logger) return false;
  const base = logger === true ? {} : logger;
  return { ...base, serializers: { ...SAFE_LOG_SERIALIZERS } };
}
