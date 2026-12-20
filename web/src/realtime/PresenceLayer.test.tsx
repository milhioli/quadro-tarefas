import type { Member, Task } from '@quadro/shared';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FAKE_USER, createFakeApi, makeTask } from '../test/fakeApi';
import { renderWithProviders } from '../test/render';
import { PresenceLayer, pointInCell } from './PresenceLayer';
import { createPresenceStore, type PresenceEmitter } from './presence';

const ROW = 46;
const COL = 110;
const BIA: Member = { userId: 4, handle: 'bia_02', displayName: 'Bia', role: 'editor', status: 'active' };

/** Uma grade mínima: as células têm o retângulo de um quadro de verdade (o jsdom não faz layout). */
function Grid({ cells, children }: { cells: Array<[number, number]>; children: ReactNode }) {
  return (
    <div className="board__scroll" data-testid="scroll">
      <table>
        <tbody>
          <tr>
            {cells.map(([day, slot]) => (
              <td key={`${day}:${slot}`} data-day={day} data-slot={slot} data-testid={`cell-${day}-${slot}`} />
            ))}
          </tr>
        </tbody>
      </table>
      {children}
    </div>
  );
}

function stubCell(day: number, slot: number): void {
  vi.spyOn(screen.getByTestId(`cell-${day}-${slot}`), 'getBoundingClientRect').mockReturnValue(
    new DOMRect(100 + day * COL, 200 + slot * ROW, COL, ROW),
  );
}

function fakeEmitter() {
  return {
    cursor: vi.fn<PresenceEmitter['cursor']>(),
    drag: vi.fn<PresenceEmitter['drag']>(),
    reset: vi.fn<PresenceEmitter['reset']>(),
    dispose: vi.fn<PresenceEmitter['dispose']>(),
  } satisfies PresenceEmitter;
}

function setup({ tasks = [] as Task[], cells = [[2, 3]] as Array<[number, number]>, members = [BIA] } = {}) {
  const api = createFakeApi();
  api.setMembers(1, members);
  const presence = createPresenceStore(() => FAKE_USER.id);
  const emitter = fakeEmitter();
  const rendered = renderWithProviders(
    <Grid cells={cells}>
      <PresenceLayer boardId={1} presence={presence} emitter={emitter} tasks={tasks} />
    </Grid>,
    { api },
  );
  for (const [day, slot] of cells) stubCell(day, slot);
  const layer = rendered.container.querySelector('.presence-layer') as HTMLElement;
  return { ...rendered, presence, emitter, layer };
}

describe('pointInCell', () => {
  it('lê a célula pelo data-day e data-slot e arredonda a posição dentro dela', () => {
    const cell = document.createElement('td');
    cell.dataset.day = '6';
    cell.dataset.slot = '33';
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 200, 50));
    expect(pointInCell(cell, 150, 210)).toEqual({ day: 6, slot: 33, fx: 0.25, fy: 0.2 });
    expect(pointInCell(cell, 333.33, 200)).toEqual({ day: 6, slot: 33, fx: 1, fy: 0 });
  });

  it('célula fora da grade ou sem os dados não vira ponteiro', () => {
    const cell = document.createElement('td');
    expect(pointInCell(cell, 0, 0)).toBeNull();
    cell.dataset.day = '7';
    cell.dataset.slot = '0';
    expect(pointInCell(cell, 0, 0)).toBeNull();
    cell.dataset.day = '0';
    cell.dataset.slot = '34';
    expect(pointInCell(cell, 0, 0)).toBeNull();
  });
});

describe('PresenceLayer', () => {
  it('é decorativa e sem estilo inline quando não há ninguém', () => {
    const { layer } = setup();
    expect(layer).toHaveAttribute('aria-hidden', 'true');
    expect(layer).toBeEmptyDOMElement();
    expect(layer).not.toHaveAttribute('style');
  });

  it('o ponteiro da outra pessoa fica na célula certa, na posição dentro dela, com o nome e a cor', async () => {
    const { presence, layer } = setup();
    act(() => {
      presence.apply({ t: 'online', boardId: 1, userIds: [FAKE_USER.id, 4] });
      presence.apply({
        t: 'presence',
        boardId: 1,
        users: [{ userId: 4, cursor: { day: 2, slot: 3, fx: 0.5, fy: 0.25 }, drag: null }],
      });
    });
    const cursor = await waitFor(() => {
      const found = layer.querySelector<HTMLElement>('.peer-cursor');
      if (!found) throw new Error('sem cursor');
      return found;
    });
    const left = 100 + 2 * COL + 0.5 * COL;
    const top = 200 + 3 * ROW + 0.25 * ROW;
    expect(cursor.style.transform).toBe(`translate(${left}px, ${top}px)`);
    expect(cursor).toHaveClass('person-color--2');
    expect(cursor).toHaveTextContent('Bia');
    expect(cursor.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');

    // Saiu do quadro: o ponteiro some.
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [FAKE_USER.id] }));
    expect(layer.querySelector('.peer-cursor')).toBeNull();
  });

  it('o fantasma da tarefa arrastada fica no destino, com a altura da duração, cortada no fim da grade', async () => {
    const tasks = [makeTask({ id: 7, title: 'Academia', span: 3 })];
    const { presence, layer } = setup({ tasks, cells: [[1, 32]] });
    act(() => {
      presence.apply({ t: 'online', boardId: 1, userIds: [4] });
      presence.apply({
        t: 'presence',
        boardId: 1,
        users: [{ userId: 4, cursor: null, drag: { taskId: 7, over: { day: 1, slot: 32 } } }],
      });
    });
    const ghost = await waitFor(() => {
      const found = layer.querySelector<HTMLElement>('.peer-ghost');
      if (!found) throw new Error('sem fantasma');
      return found;
    });
    expect(ghost.style.transform).toBe(`translate(${100 + COL}px, ${200 + 32 * ROW}px)`);
    expect(ghost.style.width).toBe(`${COL}px`);
    // Começa no penúltimo horário: 3 slots viram 2.
    expect(ghost.style.height).toBe(`${2 * ROW}px`);
    expect(ghost).toHaveTextContent('Academia');
    expect(ghost).toHaveTextContent('Bia');
    expect(ghost).toHaveClass('person-color--2');

    // Fora de uma célula (sobre o deck) e o fim do arraste: o fantasma some.
    act(() =>
      presence.apply({ t: 'presence', boardId: 1, users: [{ userId: 4, cursor: null, drag: { taskId: 7, over: null } }] }),
    );
    expect(layer.querySelector('.peer-ghost')).toBeNull();
  });

  it('tarefa fora do cache e pessoa sem nome não são desenhadas', async () => {
    const { presence, layer } = setup({ members: [] });
    act(() => {
      presence.apply({ t: 'online', boardId: 1, userIds: [4] });
      presence.apply({
        t: 'presence',
        boardId: 1,
        users: [{ userId: 4, cursor: { day: 2, slot: 3, fx: 0, fy: 0 }, drag: { taskId: 99, over: { day: 2, slot: 3 } } }],
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(layer).toBeEmptyDOMElement();
  });

  it('manda o próprio ponteiro: posição na célula, null fora dela, ao sair do quadro e ao desmontar', () => {
    const { emitter, unmount } = setup();
    const cell = screen.getByTestId('cell-2-3');
    fireEvent.pointerMove(cell, { clientX: 100 + 2 * COL + COL / 4, clientY: 200 + 3 * ROW + ROW / 2 });
    expect(emitter.cursor).toHaveBeenLastCalledWith({ day: 2, slot: 3, fx: 0.25, fy: 0.5 });
    fireEvent.pointerMove(screen.getByRole('table'), { clientX: 0, clientY: 0 });
    expect(emitter.cursor).toHaveBeenLastCalledWith(null);
    fireEvent.pointerMove(cell, { clientX: 100 + 2 * COL, clientY: 200 + 3 * ROW });
    fireEvent.pointerLeave(screen.getByTestId('scroll'));
    expect(emitter.cursor).toHaveBeenLastCalledWith(null);
    emitter.cursor.mockClear();
    unmount();
    expect(emitter.cursor).toHaveBeenCalledWith(null);
  });

  it('o toque nunca vira ponteiro (R1 da revisão do código)', () => {
    const { emitter } = setup();
    const cell = screen.getByTestId('cell-2-3');
    fireEvent.pointerMove(cell, { pointerType: 'touch', clientX: 100 + 2 * COL + 5, clientY: 200 + 3 * ROW + 5 });
    expect(emitter.cursor).not.toHaveBeenCalled();
    fireEvent.pointerMove(cell, { pointerType: 'pen', clientX: 100 + 2 * COL, clientY: 200 + 3 * ROW });
    expect(emitter.cursor).toHaveBeenLastCalledWith({ day: 2, slot: 3, fx: 0, fy: 0 });
  });

  it('dois online com o mesmo nome: o ponteiro e o fantasma levam o handle junto (O6)', async () => {
    const tasks = [makeTask({ id: 7, title: 'Academia' })];
    const other: Member = { userId: 9, handle: 'bia_05', displayName: 'bia', role: 'editor', status: 'active' };
    const { presence, layer } = setup({ tasks, cells: [[2, 3], [1, 1]], members: [BIA, other] });
    act(() => {
      presence.apply({ t: 'online', boardId: 1, userIds: [4, 9] });
      presence.apply({
        t: 'presence',
        boardId: 1,
        users: [
          { userId: 4, cursor: { day: 2, slot: 3, fx: 0, fy: 0 }, drag: null },
          { userId: 9, cursor: null, drag: { taskId: 7, over: { day: 1, slot: 1 } } },
        ],
      });
    });
    const cursor = await waitFor(() => {
      const found = layer.querySelector<HTMLElement>('.peer-cursor');
      if (!found) throw new Error('sem cursor');
      return found;
    });
    expect(cursor.querySelector('.peer-cursor__name')).toHaveTextContent('Bia bia_02');
    expect(layer.querySelector('.peer-ghost__name')).toHaveTextContent('bia bia_05');
    // A outra sai: o nome volta a ir sozinho.
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [4] }));
    expect(layer.querySelector('.peer-cursor__name')?.textContent).toBe('Bia');
  });

  it('o quadro muda de tamanho sem mudar a janela (deck recolhido): o ponteiro se reposiciona (O8)', async () => {
    const observers: Array<() => void> = [];
    class FakeResizeObserver {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    try {
      const { presence, layer } = setup();
      act(() => {
        presence.apply({ t: 'online', boardId: 1, userIds: [4] });
        presence.apply({
          t: 'presence',
          boardId: 1,
          users: [{ userId: 4, cursor: { day: 2, slot: 3, fx: 0, fy: 0 }, drag: null }],
        });
      });
      const cursor = await waitFor(() => {
        const found = layer.querySelector<HTMLElement>('.peer-cursor');
        if (!found) throw new Error('sem cursor');
        return found;
      });
      expect(cursor.style.transform).toBe(`translate(${100 + 2 * COL}px, ${200 + 3 * ROW}px)`);
      // A célula andou 40 px para a esquerda (o deck recolheu).
      vi.spyOn(screen.getByTestId('cell-2-3'), 'getBoundingClientRect').mockReturnValue(
        new DOMRect(60 + 2 * COL, 200 + 3 * ROW, COL, ROW),
      );
      expect(observers.length).toBeGreaterThan(0);
      act(() => {
        for (const callback of observers) callback();
      });
      expect(layer.querySelector<HTMLElement>('.peer-cursor')?.style.transform).toBe(
        `translate(${60 + 2 * COL}px, ${200 + 3 * ROW}px)`,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('aba oculta apaga o próprio ponteiro', () => {
    const { emitter } = setup();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(emitter.cursor).toHaveBeenLastCalledWith(null);
    visibility.mockRestore();
  });
});
