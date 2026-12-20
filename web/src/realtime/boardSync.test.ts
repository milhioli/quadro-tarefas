import type { Task } from '@quadro/shared';
import { describe, expect, it } from 'vitest';
import { makeTask } from '../test/fakeApi';
import {
  applyBoardEvent,
  applyMutationResult,
  applyServerSnapshot,
  upsertTask,
  type BoardSnapshot,
} from './boardSync';

const a = makeTask({ id: 1, title: 'A', day: 0, slot: 0 });
const b = makeTask({ id: 2, title: 'B' });
const at = (version: number | null, tasks = [a, b]): BoardSnapshot => ({ tasks, version });

describe('upsertTask', () => {
  it('troca pelo id mantendo a ordem, ou acrescenta no fim', () => {
    const a2 = { ...a, title: 'A2' };
    expect(upsertTask([a, b], a2)).toEqual([a2, b]);
    const c = makeTask({ id: 3 });
    expect(upsertTask([a, b], c)).toEqual([a, b, c]);
  });
});

describe('applyBoardEvent', () => {
  it('o próximo evento (local + 1) é aplicado: criar, editar, apagar e posições', () => {
    const c = makeTask({ id: 3, title: 'C' });
    expect(applyBoardEvent(at(5), { t: 'task.created', boardId: 1, task: c, version: 6 })).toEqual({
      action: 'apply',
      snapshot: { tasks: [a, b, c], version: 6 },
    });
    const a2 = { ...a, title: 'A2', span: 3 };
    expect(applyBoardEvent(at(5), { t: 'task.updated', boardId: 1, task: a2, version: 6 })).toEqual({
      action: 'apply',
      snapshot: { tasks: [a2, b], version: 6 },
    });
    expect(applyBoardEvent(at(5), { t: 'task.deleted', boardId: 1, id: 1, version: 6 })).toEqual({
      action: 'apply',
      snapshot: { tasks: [b], version: 6 },
    });
    const moved = applyBoardEvent(at(5), {
      t: 'positions',
      boardId: 1,
      changes: [
        { id: 1, day: null, slot: null, deckOrder: 7 },
        { id: 2, day: 4, slot: 33, deckOrder: null },
      ],
      version: 6,
    });
    expect(moved).toEqual({
      action: 'apply',
      snapshot: {
        tasks: [
          { ...a, day: null, slot: null, deckOrder: 7 },
          { ...b, day: 4, slot: 33, deckOrder: null },
        ],
        version: 6,
      },
    });
  });

  it('evento já visto (inclusive o eco da própria mutação) é ignorado', () => {
    expect(applyBoardEvent(at(5), { t: 'task.deleted', boardId: 1, id: 1, version: 5 })).toEqual({ action: 'ignore' });
    expect(applyBoardEvent(at(5), { t: 'task.deleted', boardId: 1, id: 1, version: 2 })).toEqual({ action: 'ignore' });
  });

  it('faltou evento no meio: refaz o GET', () => {
    expect(applyBoardEvent(at(5), { t: 'task.deleted', boardId: 1, id: 1, version: 7 })).toEqual({ action: 'refetch' });
  });

  it('sem foto ou sem versão: refaz o GET', () => {
    expect(applyBoardEvent(undefined, { t: 'task.deleted', boardId: 1, id: 1, version: 1 })).toEqual({ action: 'refetch' });
    expect(applyBoardEvent(at(null), { t: 'task.deleted', boardId: 1, id: 1, version: 1 })).toEqual({ action: 'refetch' });
    expect(applyBoardEvent(undefined, { t: 'ready', boardId: 1, version: 0 })).toEqual({ action: 'refetch' });
  });

  it('ready: a mesma versão dispensa o GET; mais nova refaz; mais velha descarta a foto', () => {
    expect(applyBoardEvent(at(5), { t: 'ready', boardId: 1, version: 5 })).toEqual({ action: 'ignore' });
    expect(applyBoardEvent(at(5), { t: 'ready', boardId: 1, version: 9 })).toEqual({ action: 'refetch' });
    expect(applyBoardEvent(at(5), { t: 'ready', boardId: 1, version: 2 })).toEqual({ action: 'reset' });
  });

  it('não muda a foto de entrada', () => {
    const local = at(5);
    applyBoardEvent(local, { t: 'task.deleted', boardId: 1, id: 1, version: 6 });
    expect(local).toEqual(at(5));
  });
});

describe('applyServerSnapshot', () => {
  it('fica a lista mais nova; na mesma versão, a do servidor', () => {
    const fresh = at(6, [b]);
    expect(applyServerSnapshot(at(5), fresh)).toBe(fresh);
    const same = at(5, [b]);
    expect(applyServerSnapshot(at(5), same)).toBe(same);
    const local = at(7);
    expect(applyServerSnapshot(local, at(6, [b]))).toBe(local);
  });

  it('sem foto ou sem versão, vale a que chegou', () => {
    const incoming = at(3);
    expect(applyServerSnapshot(undefined, incoming)).toBe(incoming);
    expect(applyServerSnapshot(at(null), incoming)).toBe(incoming);
    const unversioned = at(null, [b]);
    expect(applyServerSnapshot(at(9), unversioned)).toBe(unversioned);
  });
});

describe('applyMutationResult', () => {
  const remove = (tasks: readonly Task[]) => tasks.filter((t) => t.id !== 1);

  it('local + 1: aplica e avança', () => {
    expect(applyMutationResult(at(5), 6, remove)).toEqual({ tasks: [b], version: 6 });
  });

  it('versão já vista (o eco chegou antes): ignora', () => {
    const local = at(6, [b]);
    expect(applyMutationResult(local, 6, remove)).toBe(local);
    expect(applyMutationResult(local, 4, remove)).toBe(local);
  });

  it('mais à frente: aplica os dados e mantém a versão local, para os eventos do meio convergirem', () => {
    expect(applyMutationResult(at(5), 8, remove)).toEqual({ tasks: [b], version: 5 });
  });

  it('sem foto, nada; sem versão, aplica sem mexer na versão', () => {
    expect(applyMutationResult(undefined, 6, remove)).toBeUndefined();
    expect(applyMutationResult(at(null), 6, remove)).toEqual({ tasks: [b], version: null });
    expect(applyMutationResult(at(5), null, remove)).toEqual({ tasks: [b], version: 5 });
  });
});
