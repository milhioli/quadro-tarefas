import { describe, expect, it } from 'vitest';
import { makeTask } from '../test/fakeApi';
import { boardColumns } from './board';
import { parseIsoDate } from './calendar';
import { freeRepeatDays, joinDayNames, repeatChoices, repeatNotice } from './repeat';

const columns = boardColumns(parseIsoDate('2026-11-18') as Date);

describe('repeatChoices', () => {
  it('lista os outros seis dias, de segunda a domingo, sem o dia escolhido', () => {
    const choices = repeatChoices(columns, [], 2, 4, 2);
    expect(choices.map((c) => c.day)).toEqual([0, 1, 3, 4, 5, 6]);
    expect(choices.every((c) => c.occupant === undefined)).toBe(true);
  });

  it('marca o dia em que outra tarefa cruza a faixa, inclusive só por cobrir', () => {
    const longa = makeTask({ id: 1, title: 'Longa', day: 1, slot: 2, span: 4 }); // 2..5
    const depois = makeTask({ id: 2, title: 'Depois', day: 3, slot: 6 }); // encosta, não cruza
    const sabado = makeTask({ id: 3, title: 'Feira', day: 5, slot: 5 });
    const choices = repeatChoices(columns, [longa, depois, sabado], 0, 4, 2); // 4..5
    const byDay = new Map(choices.map((c) => [c.day, c.occupant?.title]));
    expect(byDay.get(1)).toBe('Longa');
    expect(byDay.get(3)).toBeUndefined();
    expect(byDay.get(5)).toBe('Feira');
    expect(byDay.get(6)).toBeUndefined();
  });

  it('não conta a própria tarefa em edição, que vai para o dia escolhido', () => {
    const propria = makeTask({ id: 7, day: 1, slot: 4 });
    expect(repeatChoices(columns, [propria], 0, 4, 1, 7).find((c) => c.day === 1)?.occupant).toBeUndefined();
    expect(repeatChoices(columns, [propria], 0, 4, 1).find((c) => c.day === 1)?.occupant?.id).toBe(7);
  });
});

describe('freeRepeatDays', () => {
  it('mantém só os dias marcados que continuam livres, na ordem da semana', () => {
    const ocupada = makeTask({ id: 1, day: 3, slot: 4 });
    const choices = repeatChoices(columns, [ocupada], 0, 4, 1);
    expect(freeRepeatDays(choices, [6, 3, 1])).toEqual([1, 6]);
    expect(freeRepeatDays(choices, [0])).toEqual([]); // o próprio dia não é escolha
  });
});

describe('joinDayNames', () => {
  it('junta os nomes em português', () => {
    expect(joinDayNames([])).toBe('');
    expect(joinDayNames([1])).toBe('Terça');
    expect(joinDayNames([1, 2])).toBe('Terça e Quarta');
    expect(joinDayNames([1, 2, 5, 6])).toBe('Terça, Quarta, Sábado e Domingo');
  });
});

describe('repeatNotice', () => {
  const conflito = 'Esse horário já está ocupado';

  it('cópias todas criadas: aviso informativo', () => {
    expect(repeatNotice('criada', { done: [1, 5], failed: [] })).toEqual({
      tone: 'info',
      text: 'Tarefa criada e repetida em Terça e Sábado',
    });
    expect(repeatNotice('salva', { done: [6], failed: [] })).toEqual({
      tone: 'info',
      text: 'Tarefa salva e repetida em Domingo',
    });
    expect(repeatNotice(null, { done: [2], failed: [] })).toEqual({ tone: 'info', text: 'Tarefa repetida em Quarta' });
  });

  it('alguma cópia falhou: aviso de erro com os dias e o motivo', () => {
    expect(repeatNotice('criada', { done: [1], failed: [{ day: 2, message: conflito }] })).toEqual({
      tone: 'error',
      text: `Tarefa criada e repetida em Terça. Não deu para repetir em Quarta: ${conflito}`,
    });
    expect(
      repeatNotice('salva', {
        done: [],
        failed: [
          { day: 3, message: conflito },
          { day: 4, message: conflito },
        ],
      }),
    ).toEqual({ tone: 'error', text: `Tarefa salva. Não deu para repetir em Quinta e Sexta: ${conflito}` });
    expect(repeatNotice(null, { done: [], failed: [{ day: 5, message: conflito }] })).toEqual({
      tone: 'error',
      text: `Não deu para repetir em Sábado: ${conflito}`,
    });
  });

  it('falha sem detalhe (ex.: rede): só os dias', () => {
    expect(repeatNotice('criada', { done: [], failed: [{ day: 6, message: null }] })).toEqual({
      tone: 'error',
      text: 'Tarefa criada. Não deu para repetir em Domingo',
    });
  });
});
