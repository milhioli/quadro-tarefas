/**
 * Colunas do quadro: segunda (0) a domingo (6). Sábado e domingo entraram
 * depois (5 e 6), no fim, para as tarefas de segunda a sexta não mudarem de número.
 */
export const DAY_COUNT = 7;

export const DAY_NAMES = Object.freeze(['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo'] as const);
export const DAY_SHORT_NAMES = Object.freeze(['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'] as const);

export const DAYS: readonly number[] = Object.freeze(Array.from({ length: DAY_COUNT }, (_, day) => day));

export function isValidDay(day: unknown): day is number {
  return typeof day === 'number' && Number.isInteger(day) && day >= 0 && day < DAY_COUNT;
}

export function dayName(day: number): string {
  if (!isValidDay(day)) {
    throw new RangeError(`Dia inválido: ${String(day)}`);
  }
  return DAY_NAMES[day] as string;
}
