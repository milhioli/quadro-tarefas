import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { makeTask } from '../test/fakeApi';
import { RepeatDays } from './RepeatDays';

const livres = [1, 2, 3, 4, 5, 6].map((day) => ({ day, occupant: undefined }));

describe('RepeatDays', () => {
  it('mostra um checkbox por dia, com o nome completo, num grupo "Repetir também em"', () => {
    render(<RepeatDays choices={livres} value={[2]} onChange={() => {}} />);
    const group = screen.getByRole('group', { name: 'Repetir também em' });
    expect(group).toHaveAccessibleDescription('Cria uma cópia no mesmo horário em cada dia marcado.');
    expect(screen.getAllByRole('checkbox')).toHaveLength(6);
    expect(screen.getByRole('checkbox', { name: 'Terça' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Quarta' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Sábado' })).toBeEnabled();
    expect(screen.getByRole('checkbox', { name: 'Domingo' })).toBeEnabled();
    expect(screen.queryByRole('checkbox', { name: 'Segunda' })).not.toBeInTheDocument();
    // Na tela aparece o nome curto.
    expect(group).toHaveTextContent('Sáb');
  });

  it('marca e desmarca, mantendo a ordem da semana', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(<RepeatDays choices={livres} value={[5]} onChange={onChange} />);
    await user.click(screen.getByRole('checkbox', { name: 'Terça' }));
    expect(onChange).toHaveBeenLastCalledWith([1, 5]);

    rerender(<RepeatDays choices={livres} value={[1, 5]} onChange={onChange} />);
    await user.click(screen.getByRole('checkbox', { name: 'Sábado' }));
    expect(onChange).toHaveBeenLastCalledWith([1]);
  });

  it('dia ocupado fica desabilitado e desmarcado, com o título de quem ocupa', () => {
    const academia = makeTask({ id: 9, title: 'Academia', day: 3, slot: 4 });
    const choices = livres.map((c) => (c.day === 3 ? { day: 3, occupant: academia } : c));
    render(<RepeatDays choices={choices} value={[3]} onChange={() => {}} />);
    const quinta = screen.getByRole('checkbox', { name: 'Quinta (ocupado: Academia)' });
    expect(quinta).toBeDisabled();
    expect(quinta).not.toBeChecked();
  });
});
