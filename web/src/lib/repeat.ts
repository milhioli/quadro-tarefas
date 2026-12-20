import { dayName, occupantsOf, type Task } from '@quadro/shared';
import type { BoardColumn } from './board';

export interface RepeatChoice {
  day: number;
  /** Tarefa que já cruza a faixa nesse dia: a cópia não cabe ali. */
  occupant: Task | undefined;
}

/**
 * Os outros dias da semana para "Repetir também em", com quem já ocupa a
 * mesma faixa (slot e span) em cada um. A tarefa em edição não conta, porque
 * ela vai para `day` antes de as cópias serem criadas.
 */
export function repeatChoices(
  columns: readonly BoardColumn[],
  tasks: readonly Task[],
  day: number,
  slot: number,
  span: number,
  selfId?: number,
): RepeatChoice[] {
  return columns
    .filter((column) => column.day !== day)
    .map((column) => ({ day: column.day, occupant: occupantsOf(tasks, column.day, slot, span, selfId)[0] }));
}

/** Dias marcados que ainda estão livres (a faixa pode ter mudado depois da marcação), em ordem. */
export function freeRepeatDays(choices: readonly RepeatChoice[], selected: readonly number[]): number[] {
  return choices.filter((choice) => choice.occupant === undefined && selected.includes(choice.day)).map((c) => c.day);
}

/** "Terça", "Terça e Quarta", "Terça, Quarta e Sábado". */
export function joinDayNames(days: readonly number[]): string {
  const names = days.map((day) => dayName(day));
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

export interface RepeatFailure {
  day: number;
  /** Motivo vindo da API (ex.: "Esse horário já está ocupado"), ou null sem detalhe. */
  message: string | null;
}

export interface RepeatOutcome {
  /** Dias em que a cópia foi criada. */
  done: number[];
  /** Dias em que a cópia falhou (ex.: 409 porque alguém ocupou o horário). */
  failed: RepeatFailure[];
}

export interface RepeatNotice {
  tone: 'info' | 'error';
  text: string;
}

/**
 * Aviso depois de salvar com repetição. `base` é o que aconteceu com a
 * própria tarefa ('criada' ou 'salva'); `null` quando só as cópias foram feitas.
 */
export function repeatNotice(base: 'criada' | 'salva' | null, outcome: RepeatOutcome): RepeatNotice {
  const parts: string[] = [];
  if (outcome.done.length > 0) {
    const repeated = `repetida em ${joinDayNames(outcome.done)}`;
    parts.push(base ? `Tarefa ${base} e ${repeated}` : `Tarefa ${repeated}`);
  } else if (base) {
    parts.push(`Tarefa ${base}`);
  }
  if (outcome.failed.length > 0) {
    const days = joinDayNames(outcome.failed.map((failure) => failure.day));
    const reason = outcome.failed.find((failure) => failure.message)?.message;
    parts.push(reason ? `Não deu para repetir em ${days}: ${reason}` : `Não deu para repetir em ${days}`);
    return { tone: 'error', text: parts.join('. ') };
  }
  return { tone: 'info', text: parts.join('. ') };
}
