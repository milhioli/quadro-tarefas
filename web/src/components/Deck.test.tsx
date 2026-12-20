import type { Task } from '@quadro/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TestDndContext } from '../test/dnd';
import { makeTask } from '../test/fakeApi';
import { Deck, showDeckLabel } from './Deck';

/** Deck com o estado de recolhido guardado aqui, como o App faz. */
function CollapsibleDeck({ tasks, initial = false }: { tasks: readonly Task[]; initial?: boolean }) {
  const [collapsed, setCollapsed] = useState(initial);
  return (
    <TestDndContext>
      <Deck tasks={tasks} onOpenTask={() => {}} collapsed={collapsed} onCollapsedChange={setCollapsed} />
    </TestDndContext>
  );
}

describe('Deck', () => {
  it('mostra o título com a contagem e as tarefas na ordem recebida', () => {
    render(
      <TestDndContext>
        <Deck tasks={[makeTask({ id: 2, title: 'B' }), makeTask({ id: 1, title: 'A' })]} onOpenTask={() => {}} />
      </TestDndContext>,
    );
    const deck = screen.getByRole('region', { name: 'Tarefas (2)' });
    const items = within(deck).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['B', 'A']);
  });

  it('estado vazio em pt-BR', () => {
    render(
      <TestDndContext>
        <Deck tasks={[]} onOpenTask={() => {}} />
      </TestDndContext>,
    );
    expect(screen.getByRole('region', { name: 'Tarefas (0)' })).toBeInTheDocument();
    expect(screen.getByText(/Nenhuma tarefa no deck/)).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('clicar numa tarefa abre o modal dela', async () => {
    const onOpenTask = vi.fn();
    render(
      <TestDndContext>
        <Deck tasks={[makeTask({ id: 7, title: 'Ler' })]} onOpenTask={onOpenTask} />
      </TestDndContext>,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: /Ler/ }));
    expect(onOpenTask).toHaveBeenCalledWith(7);
  });

  it('sem quem guarde o estado, não oferece recolher', () => {
    render(
      <TestDndContext>
        <Deck tasks={[]} onOpenTask={() => {}} />
      </TestDndContext>,
    );
    expect(screen.queryByRole('button', { name: 'Recolher tarefas' })).not.toBeInTheDocument();
  });
});

describe('Deck recolhido', () => {
  it('o nome do botão diz quantas tarefas há no deck', () => {
    expect(showDeckLabel(0)).toBe('Mostrar tarefas (0)');
    expect(showDeckLabel(3)).toBe('Mostrar tarefas (3)');
  });

  it('recolher troca a coluna pelo ícone, com o número de tarefas, e o foco vai para ele', async () => {
    const user = userEvent.setup();
    render(<CollapsibleDeck tasks={[makeTask({ id: 1, title: 'A' }), makeTask({ id: 2, title: 'B' })]} />);
    const collapse = screen.getByRole('button', { name: 'Recolher tarefas' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    await user.click(collapse);

    expect(screen.queryByRole('region', { name: /^Tarefas/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^A/ })).not.toBeInTheDocument();
    const show = screen.getByRole('button', { name: 'Mostrar tarefas (2)' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(show).toHaveFocus();
    expect(show.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(show.querySelector('.deck-toggle__count')).toHaveTextContent('2');
  });

  it('abrir de novo mostra as tarefas, e o foco volta para "Recolher tarefas"', async () => {
    const user = userEvent.setup();
    render(<CollapsibleDeck tasks={[makeTask({ id: 1, title: 'A' })]} initial />);
    // Recolhido desde o começo: nada rouba o foco ao montar.
    expect(screen.getByRole('button', { name: 'Mostrar tarefas (1)' })).not.toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Mostrar tarefas (1)' }));
    expect(within(screen.getByRole('region', { name: 'Tarefas (1)' })).getByRole('button', { name: /^A/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Recolher tarefas' })).toHaveFocus();
  });

  it('deck vazio recolhido não mostra o número', () => {
    render(<CollapsibleDeck tasks={[]} initial />);
    expect(screen.getByRole('button', { name: 'Mostrar tarefas (0)' }).querySelector('.deck-toggle__count')).toBeNull();
  });
});
