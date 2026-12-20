import { describe, expect, it } from 'vitest';
import { DAYS, DAY_COUNT, DAY_NAMES, DAY_SHORT_NAMES, dayName, isValidDay } from './days';

describe('days', () => {
  it('define as sete colunas de segunda a domingo (sábado e domingo no fim)', () => {
    expect(DAY_COUNT).toBe(7);
    expect(DAYS).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(DAY_NAMES).toEqual(['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado', 'Domingo']);
    expect(DAY_SHORT_NAMES).toEqual(['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']);
  });

  it('isValidDay aceita apenas 0 a 6', () => {
    expect(isValidDay(0)).toBe(true);
    expect(isValidDay(4)).toBe(true);
    expect(isValidDay(5)).toBe(true);
    expect(isValidDay(6)).toBe(true);
    expect(isValidDay(7)).toBe(false);
    expect(isValidDay(-1)).toBe(false);
    expect(isValidDay(2.5)).toBe(false);
    expect(isValidDay('1')).toBe(false);
  });

  it('dayName devolve o nome ou lança erro', () => {
    expect(dayName(0)).toBe('Segunda');
    expect(dayName(4)).toBe('Sexta');
    expect(dayName(5)).toBe('Sábado');
    expect(dayName(6)).toBe('Domingo');
    expect(() => dayName(7)).toThrow(RangeError);
  });
});
