import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MenuButton, menuButtonLabel } from './MenuButton';

describe('menuButtonLabel', () => {
  it('sem convite é só "Menu"; com convite, diz quantos', () => {
    expect(menuButtonLabel(0)).toBe('Menu');
    expect(menuButtonLabel(1)).toBe('Menu (1 convite)');
    expect(menuButtonLabel(3)).toBe('Menu (3 convites)');
  });
});

describe('MenuButton', () => {
  it('diz se o menu está aberto e avisa o clique', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<MenuButton expanded={false} pendingInvites={0} onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Menu' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await userEvent.setup().click(button);
    expect(onClick).toHaveBeenCalledOnce();

    rerender(<MenuButton expanded pendingInvites={0} onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Menu' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('com convites, mostra o selo com o número (escondido do leitor, que já ouve pelo nome)', () => {
    render(<MenuButton expanded={false} pendingInvites={2} onClick={() => {}} />);
    const button = screen.getByRole('button', { name: 'Menu (2 convites)' });
    const badge = button.querySelector('.menu-button__badge');
    expect(badge).toHaveTextContent('2');
    expect(badge).toHaveAttribute('aria-hidden', 'true');
  });

  it('sem convites, nenhum selo', () => {
    render(<MenuButton expanded={false} pendingInvites={0} onClick={() => {}} />);
    expect(screen.getByRole('button', { name: 'Menu' }).querySelector('.menu-button__badge')).toBeNull();
  });
});
