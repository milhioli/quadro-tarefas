import type { Ref } from 'react';
import { MenuIcon } from '../icons';

export interface MenuButtonProps {
  /** O menu lateral está aberto. */
  expanded: boolean;
  /** Convites pendentes. O menu começa fechado, então o botão avisa que há convite. */
  pendingInvites: number;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}

/** Nome acessível do botão: "Menu", ou "Menu (n convites)" quando há convite esperando. */
export function menuButtonLabel(pendingInvites: number): string {
  if (pendingInvites <= 0) return 'Menu';
  return pendingInvites === 1 ? 'Menu (1 convite)' : `Menu (${pendingInvites} convites)`;
}

/** Botão do cabeçalho que abre o menu lateral (quadros e conta). */
export function MenuButton({ expanded, pendingInvites, onClick, ref }: MenuButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      className="menu-button"
      aria-label={menuButtonLabel(pendingInvites)}
      aria-expanded={expanded}
      aria-haspopup="dialog"
      onClick={onClick}
    >
      <MenuIcon />
      {pendingInvites > 0 ? (
        <span className="menu-button__badge" aria-hidden="true">
          {pendingInvites}
        </span>
      ) : null}
    </button>
  );
}
