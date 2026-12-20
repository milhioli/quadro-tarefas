import { maxSpanAt, type Task } from '@quadro/shared';
import { currentWeek, formatDayHeader, holidaysForDates, isoDate, sameDate, type Holiday } from './calendar';

export interface BoardColumn {
  /** 0 = segunda … 4 = sexta, 5 = sábado, 6 = domingo (mesma numeração do banco). */
  day: number;
  date: Date;
  /** "Seg 09/11". */
  label: string;
  isToday: boolean;
  holidays: Holiday[];
}

/** Colunas do quadro para a semana (segunda a domingo) que contém `today`. */
export function boardColumns(today: Date): BoardColumn[] {
  const dates = currentWeek(today);
  const holidays = holidaysForDates(dates);
  return dates.map((date, day) => ({
    day,
    date,
    label: formatDayHeader(date),
    isToday: sameDate(date, today),
    holidays: holidays.get(isoDate(date)) ?? [],
  }));
}

export function cellKey(day: number, slot: number): string {
  return `${day}:${slot}`;
}

export function isOnBoard(task: Task): boolean {
  return task.day !== null && task.slot !== null;
}

/** Tarefas do deck, na ordem do deck. */
export function deckTasks(tasks: readonly Task[]): Task[] {
  return tasks
    .filter((task) => !isOnBoard(task))
    .sort((a, b) => (a.deckOrder ?? 0) - (b.deckOrder ?? 0) || a.id - b.id);
}

export interface BoardStart {
  task: Task;
  /** Até quantos slots a tarefa pode crescer sem cruzar a de baixo nem passar de 22:00. */
  maxSpan: number;
}

export interface BoardLayout {
  /** Célula onde cada tarefa do quadro começa (é onde o cartão é desenhado). */
  starts: Map<string, BoardStart>;
  /** Células cobertas pela continuação de uma tarefa de vários slots. */
  covered: Map<string, Task>;
}

/** Onde cada tarefa do quadro começa e quais células ela cobre, por `cellKey(day, slot)`. */
export function boardLayout(tasks: readonly Task[]): BoardLayout {
  const starts = new Map<string, BoardStart>();
  const covered = new Map<string, Task>();
  for (const task of tasks) {
    if (task.day === null || task.slot === null) continue;
    starts.set(cellKey(task.day, task.slot), { task, maxSpan: maxSpanAt(tasks, task.day, task.slot, task.id) });
    for (let slot = task.slot + 1; slot < task.slot + task.span; slot++) covered.set(cellKey(task.day, slot), task);
  }
  return { starts, covered };
}
