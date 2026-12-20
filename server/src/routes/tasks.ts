import {
  BOARD_VERSION_HEADER,
  MoveError,
  moveBodySchema,
  taskIdParamsSchema,
  updateTaskSchema,
  type TaskListResponse,
} from '@quadro/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError, conflict, notFound } from '../http/errors';
import { validate } from '../http/validate';
import type { BoardRepository } from '../repositories/boardRepository';
import type { TaskRepository, TaskStore } from '../repositories/taskRepository';
import type { UserRecord } from '../repositories/userRepository';

/** Converte erros de posição em respostas HTTP; outros erros seguem adiante. */
export function moveErrorToHttp(error: unknown): unknown {
  if (!(error instanceof MoveError)) return error;
  switch (error.code) {
    case 'NOT_FOUND':
      return notFound();
    case 'OCCUPIED':
      return conflict();
    case 'INVALID_TARGET':
      return new HttpError(400, 'VALIDATION', error.message);
  }
}

export function withMoveErrors<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw moveErrorToHttp(error);
  }
}

/**
 * Põe a versão do quadro na resposta. Só é chamado no caminho de sucesso, logo
 * depois da lista ou da mutação e no mesmo bloco síncrono: o `node:sqlite` é
 * síncrono e nenhuma outra requisição roda no meio, então a versão é a do
 * estado devolvido (e um erro nunca leva o header).
 */
export function setBoardVersion(reply: FastifyReply, repo: TaskRepository): void {
  reply.header(BOARD_VERSION_HEADER, String(repo.version()));
}

export interface TaskRouteDeps {
  store: TaskStore;
  boards: BoardRepository;
}

/**
 * Rotas de UMA tarefa (`/api/tasks/:id`). O quadro vem da própria linha, e não
 * do cliente: uma consulta só decide se a tarefa existe e se a pessoa é membro
 * ativo do quadro dela. Qualquer "não" é 404 (o mesmo de "não existe").
 * As rotas da lista e da criação ficam em `/api/boards/:boardId/...` (routes/boards.ts).
 */
export function registerTaskRoutes(app: FastifyInstance, deps: TaskRouteDeps): void {
  function taskRepo(request: FastifyRequest, id: number): TaskRepository {
    const user = request.user as UserRecord;
    const boardId = deps.boards.taskBoardForMember(id, user.id);
    if (boardId === null) throw notFound();
    return deps.store.forBoard(boardId, user.id);
  }

  app.get('/api/tasks/:id', async (request) => {
    const { id } = validate(taskIdParamsSchema, request.params);
    const task = taskRepo(request, id).get(id);
    if (!task) throw notFound();
    return task;
  });

  app.patch('/api/tasks/:id', async (request, reply) => {
    const { id } = validate(taskIdParamsSchema, request.params);
    const repo = taskRepo(request, id);
    const patch = validate(updateTaskSchema, request.body);
    const task = withMoveErrors(() => repo.update(id, patch));
    if (!task) throw notFound();
    setBoardVersion(reply, repo);
    return task;
  });

  app.delete('/api/tasks/:id', async (request, reply) => {
    const { id } = validate(taskIdParamsSchema, request.params);
    const repo = taskRepo(request, id);
    if (!repo.remove(id)) throw notFound();
    setBoardVersion(reply, repo);
    return reply.status(204).send();
  });

  app.put('/api/tasks/:id/position', async (request, reply): Promise<TaskListResponse> => {
    const { id } = validate(taskIdParamsSchema, request.params);
    const repo = taskRepo(request, id);
    const { to } = validate(moveBodySchema, request.body);
    const tasks = withMoveErrors(() => repo.move(id, to));
    setBoardVersion(reply, repo);
    return { tasks };
  });
}
