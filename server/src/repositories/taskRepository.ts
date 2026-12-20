import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_COLOR,
  emptyDoc,
  isRichDoc,
  isTaskColor,
  planMove,
  planPlacement,
  planReset,
  type CreateTaskInput,
  type MoveTarget,
  type Position,
  type PositionChange,
  type RichDoc,
  type ServerEvent,
  type Task,
  type UpdateTaskInput,
} from '@quadro/shared';
import { nowIso, type Now } from '../clock';
import { withTransaction } from '../db/transaction';
import { LimitReachedError, StorageFullError } from '../http/errors';

interface TaskRow {
  id: number;
  board_id: number;
  title: string;
  color: string;
  content: string;
  day: number | null;
  slot: number | null;
  span: number;
  deck_order: number | null;
  created_at: string;
  updated_at: string;
}

interface PositionRow {
  id: number;
  day: number | null;
  slot: number | null;
  span: number;
  deck_order: number | null;
}

function parseContent(raw: string): RichDoc {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRichDoc(parsed) ? parsed : emptyDoc();
  } catch {
    return emptyDoc();
  }
}

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    title: row.title,
    color: isTaskColor(row.color) ? row.color : DEFAULT_COLOR,
    content: parseContent(row.content),
    day: row.day,
    slot: row.slot,
    span: row.span,
    deckOrder: row.deck_order,
    boardId: row.board_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * As tarefas de UM quadro. Toda consulta filtra por board_id: uma tarefa de
 * outro quadro simplesmente não existe aqui (get → null, move → NOT_FOUND).
 */
export interface TaskRepository {
  list(): Task[];
  get(id: number): Task | null;
  /**
   * Com `position` numa faixa que cruza outra tarefa lança MoveError('OCCUPIED');
   * se não couber até 22:00, MoveError('INVALID_TARGET'). Em ambos, nada é gravado.
   */
  create(input: CreateTaskInput): Task;
  /**
   * Idem para `position` e para `span` (inclusive um span que cresce no lugar
   * sobre a tarefa de baixo). Em erro, nenhum campo muda.
   */
  update(id: number, patch: UpdateTaskInput): Task | null;
  remove(id: number): boolean;
  /** Move a tarefa (o arraste, que troca); lança MoveError('NOT_FOUND') se o id não existir neste quadro. */
  move(id: number, to: MoveTarget): Task[];
  reset(): { tasks: Task[]; moved: number };
  /**
   * Versão atual do quadro. Sobe 1 a cada mudança nas tarefas (e só nelas).
   * As rotas a leem logo depois da lista ou da mutação, no mesmo bloco
   * síncrono: o `node:sqlite` é síncrono e nada roda entre as duas leituras,
   * então a versão é exatamente a do estado devolvido.
   */
  version(): number;
}

/**
 * Quem recebe os eventos de tempo real. É chamado DEPOIS do commit, nunca
 * dentro da transação: um evento nunca descreve algo que foi desfeito.
 */
export type BoardPublisher = (boardId: number, event: ServerEvent) => void;

const noPublisher: BoardPublisher = () => {};

/** Só os campos de posição, sem o `span` (que é da tarefa e não muda no arraste). */
function toPositionChange(change: Position): PositionChange {
  return { id: change.id, day: change.day, slot: change.slot, deckOrder: change.deckOrder };
}

/**
 * Tetos das tarefas (Fase 2b): contra um quadro (ou uma conta) encher o disco.
 * O conteúdo conta em bytes do JSON gravado. Os testes trocam os números.
 */
export interface TaskLimits {
  maxTasksPerBoard: number;
  maxContentBytesPerBoard: number;
  /** Somando o quadro pessoal e os grupos de que a pessoa é dona. */
  maxContentBytesPerOwner: number;
  /** Disjuntor global: banco maior que isso não aceita criar nem editar (ler e apagar continuam). */
  maxDbBytes: number;
}

const MIB = 1024 * 1024;
export const DEFAULT_TASK_LIMITS: Readonly<TaskLimits> = Object.freeze({
  maxTasksPerBoard: 500,
  maxContentBytesPerBoard: 8 * MIB,
  maxContentBytesPerOwner: 32 * MIB,
  maxDbBytes: 1024 * MIB,
});

/** Acesso às tarefas de todos os quadros, sempre por um quadro de cada vez. */
export interface TaskStore {
  /** Quadro da tarefa, ou null. Sozinho, não autoriza nada: quem autoriza é o membro do quadro. */
  boardOf(taskId: number): number | null;
  /** As tarefas de um quadro; `actorId` vai para `created_by` nas criações. */
  forBoard(boardId: number, actorId?: number | null): TaskRepository;
}

export function createTaskStore(
  db: DatabaseSync,
  now: Now,
  overrides: Partial<TaskLimits> = {},
  publish: BoardPublisher = noPublisher,
): TaskStore {
  const limits: TaskLimits = { ...DEFAULT_TASK_LIMITS, ...overrides };
  const statements = {
    list: db.prepare(
      `SELECT * FROM tasks WHERE board_id = ?
       ORDER BY (day IS NOT NULL), deck_order, day, slot, id`,
    ),
    get: db.prepare('SELECT * FROM tasks WHERE id = ? AND board_id = ?'),
    boardOf: db.prepare('SELECT board_id FROM tasks WHERE id = ?'),
    positions: db.prepare('SELECT id, day, slot, span, deck_order FROM tasks WHERE board_id = ?'),
    nextDeckOrder: db.prepare(
      'SELECT COALESCE(MAX(deck_order), -1) + 1 AS next FROM tasks WHERE board_id = ? AND deck_order IS NOT NULL',
    ),
    insert: db.prepare(
      `INSERT INTO tasks (board_id, created_by, title, color, content, span, day, slot, deck_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
    ),
    update: db.prepare(
      'UPDATE tasks SET title = ?, color = ?, content = ?, span = ?, updated_at = ? WHERE id = ? AND board_id = ?',
    ),
    remove: db.prepare('DELETE FROM tasks WHERE id = ? AND board_id = ?'),
    setPosition: db.prepare(
      'UPDATE tasks SET day = ?, slot = ?, deck_order = ?, updated_at = ? WHERE id = ? AND board_id = ?',
    ),
    /** Versão do quadro: sobe 1 a cada mudança real nas tarefas (o tempo real compara com ela). */
    bump: db.prepare('UPDATE boards SET version = version + 1 WHERE id = ? RETURNING version'),
    version: db.prepare('SELECT version FROM boards WHERE id = ?'),
    countBoard: db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE board_id = ?'),
    boardBytes: db.prepare('SELECT COALESCE(SUM(length(CAST(content AS BLOB))), 0) AS n FROM tasks WHERE board_id = ?'),
    ownerBytes: db.prepare(
      `SELECT COALESCE(SUM(length(CAST(t.content AS BLOB))), 0) AS n FROM tasks t
       WHERE t.board_id IN (
         SELECT o.board_id FROM board_members o
         WHERE o.role = 'owner' AND o.user_id = (SELECT user_id FROM board_members WHERE board_id = ? AND role = 'owner')
       )`,
    ),
    pageCount: db.prepare('PRAGMA page_count'),
    pageSize: db.prepare('PRAGMA page_size'),
  };

  /** Disjuntor de disco: antes de criar ou editar. */
  function assertRoom(): void {
    const { page_count } = statements.pageCount.get() as { page_count: number };
    const { page_size } = statements.pageSize.get() as { page_size: number };
    if (page_count * page_size > limits.maxDbBytes) throw new StorageFullError();
  }

  function forBoard(boardId: number, actorId: number | null = null): TaskRepository {
    function readPositions(): Position[] {
      return (statements.positions.all(boardId) as unknown as PositionRow[]).map((row) => ({
        id: row.id,
        day: row.day,
        slot: row.slot,
        span: row.span,
        deckOrder: row.deck_order,
      }));
    }

    /**
     * Grava as mudanças em duas fases para nunca violar o índice único de célula
     * nem os triggers de sobreposição:
     * 1) toda tarefa que muda vai provisoriamente ao deck (deck_order = -id);
     * 2) `between`, se houver (ex.: gravar o span novo enquanto a tarefa está fora do quadro);
     * 3) cada uma recebe a posição final.
     * Em qualquer momento o quadro é um subconjunto do estado final, que não se sobrepõe.
     */
    function writePositions(changes: readonly Position[], timestamp: string, between?: () => void): void {
      for (const change of changes) {
        statements.setPosition.run(null, null, -change.id, timestamp, change.id, boardId);
      }
      between?.();
      for (const change of changes) {
        statements.setPosition.run(change.day, change.slot, change.deckOrder, timestamp, change.id, boardId);
      }
    }

    function list(): Task[] {
      return (statements.list.all(boardId) as unknown as TaskRow[]).map(toTask);
    }

    function get(id: number): Task | null {
      const row = statements.get.get(id, boardId) as unknown as TaskRow | undefined;
      return row ? toTask(row) : null;
    }

    const bump = (): number => (statements.bump.get(boardId) as { version: number }).version;

    /** Depois do commit. Uma falha aqui nunca derruba a resposta HTTP: quem publica já registra o erro. */
    function emit(event: ServerEvent): void {
      try {
        publish(boardId, event);
      } catch {
        // O cliente que perdeu o evento converge no próximo (versão pulada → GET) ou ao reconectar.
      }
    }

    /** Depois de gravar, ainda dentro da transação: passou do teto, desfaz tudo. */
    function assertContentWithinLimits(): void {
      const { n: board } = statements.boardBytes.get(boardId) as { n: number };
      if (board > limits.maxContentBytesPerBoard) {
        throw new LimitReachedError('O conteúdo das tarefas deste quadro chegou ao limite. Apague ou encurte alguma tarefa.');
      }
      const { n: owner } = statements.ownerBytes.get(boardId) as { n: number };
      if (owner > limits.maxContentBytesPerOwner) {
        throw new LimitReachedError(
          'Os quadros de quem é dono deste quadro chegaram ao limite de conteúdo. Apague ou encurte alguma tarefa.',
        );
      }
    }

    return {
      list,
      get,

      create(input) {
        const created = withTransaction(db, () => {
          assertRoom();
          const { n } = statements.countBoard.get(boardId) as { n: number };
          if (n >= limits.maxTasksPerBoard) {
            throw new LimitReachedError(
              `Este quadro chegou ao limite de ${limits.maxTasksPerBoard} tarefas. Apague alguma para criar outra.`,
            );
          }
          const timestamp = nowIso(now);
          const { next } = statements.nextDeckOrder.get(boardId) as { next: number };
          // Nasce no deck (onde qualquer span é válido) e só depois vai para a célula.
          const result = statements.insert.run(
            boardId,
            actorId,
            input.title,
            input.color ?? DEFAULT_COLOR,
            JSON.stringify(input.content ?? emptyDoc()),
            input.span ?? 1,
            next,
            timestamp,
            timestamp,
          );
          const id = Number(result.lastInsertRowid);
          // Na mesma transação: se a faixa estiver ocupada, o INSERT é desfeito.
          if (input.position) writePositions(planPlacement(readPositions(), id, input.position), timestamp);
          assertContentWithinLimits();
          const version = bump();
          return { task: get(id) as Task, version };
        });
        emit({ t: 'task.created', boardId, task: created.task, version: created.version });
        return created.task;
      },

      update(id, patch) {
        const updated = withTransaction(db, () => {
          const current = get(id);
          if (!current) return null;
          assertRoom();
          const timestamp = nowIso(now);
          const span = patch.span ?? current.span;

          // Valida tudo em memória, já com o span novo, antes de gravar qualquer coisa.
          // Span que muda sem `position` é checado na própria célula (redimensionar).
          const positions = readPositions().map((p) => (p.id === id ? { ...p, span } : p));
          const keepCell =
            patch.span !== undefined && current.day !== null && current.slot !== null
              ? ({ kind: 'cell', day: current.day, slot: current.slot } as const)
              : undefined;
          const target = patch.position ?? keepCell;
          const changes = target ? planPlacement(positions, id, target) : [];

          writePositions(changes, timestamp, () => {
            statements.update.run(
              patch.title ?? current.title,
              patch.color ?? current.color,
              JSON.stringify(patch.content ?? current.content),
              span,
              timestamp,
              id,
              boardId,
            );
          });
          if (patch.content !== undefined) assertContentWithinLimits();
          const version = bump();
          return { task: get(id) as Task, version };
        });
        if (!updated) return null;
        emit({ t: 'task.updated', boardId, task: updated.task, version: updated.version });
        return updated.task;
      },

      remove(id) {
        const version = withTransaction(db, () => {
          const removed = Number(statements.remove.run(id, boardId).changes) > 0;
          return removed ? bump() : null;
        });
        if (version === null) return false;
        emit({ t: 'task.deleted', boardId, id, version });
        return true;
      },

      move(id, to) {
        const moved = withTransaction(db, () => {
          const changes = planMove(readPositions(), id, to);
          if (changes.length === 0) return null;
          writePositions(changes, nowIso(now));
          return { changes, version: bump() };
        });
        if (moved) emit({ t: 'positions', boardId, changes: moved.changes.map(toPositionChange), version: moved.version });
        return list();
      },

      reset() {
        const reset = withTransaction(db, () => {
          const changes = planReset(readPositions());
          if (changes.length === 0) return null;
          writePositions(changes, nowIso(now));
          return { changes, version: bump() };
        });
        if (reset) emit({ t: 'positions', boardId, changes: reset.changes.map(toPositionChange), version: reset.version });
        return { tasks: list(), moved: reset ? reset.changes.length : 0 };
      },

      version() {
        const row = statements.version.get(boardId) as { version: number } | undefined;
        return row ? row.version : 0;
      },
    };
  }

  return {
    boardOf(taskId) {
      const row = statements.boardOf.get(taskId) as { board_id: number } | undefined;
      return row ? row.board_id : null;
    },
    forBoard,
  };
}
