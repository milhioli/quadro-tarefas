import type { BoardSummary, MeUser } from '@quadro/shared';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { useLogout } from '../../api/account';
import { describeError } from '../../api/client';
import { AccountModal } from './AccountModal';
import { AccountsModal } from './AccountsModal';
import { BoardPicker } from './BoardPicker';

export interface SidebarProps {
  user: MeUser;
  boards: readonly BoardSummary[];
  boardId: number;
  onChooseBoard: (boardId: number) => void;
  onClose: () => void;
  /** Chamado depois de sair (para esquecer o quadro escolhido). */
  onLoggedOut?: () => void;
  /** Chamado depois de apagar a conta (o Shell mostra o aviso na tela de entrada). */
  onAccountDeleted?: () => void;
}

/**
 * Menu lateral, aberto pelo botão "Menu" do cabeçalho: os quadros em cima e a
 * conta embaixo. Abre por cima do app, que o Shell deixa `inert` enquanto isso.
 * Fecham o menu: o X, o clique no fundo, Escape e a escolha de um quadro.
 * Os modais abertos daqui vão por portal e tratam o próprio Escape.
 */
export function Sidebar({ user, boards, boardId, onChooseBoard, onClose, onLoggedOut, onAccountDeleted }: SidebarProps) {
  const logout = useLogout(onLoggedOut);
  const [showAccount, setShowAccount] = useState(false);
  const [showAccounts, setShowAccounts] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // Ao abrir, o foco vai para o quadro aberto (quem abre o menu quase sempre quer trocar de quadro).
  useEffect(() => {
    const panel = panelRef.current;
    const current = panel?.querySelector<HTMLElement>('[aria-current="true"]');
    (current ?? panel)?.focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    onClose();
  }

  // Sem o preventDefault, o navegador tiraria o foco do botão "Menu" logo depois que ele o recebe.
  function handleBackdropMouseDown(event: MouseEvent<HTMLDivElement>): void {
    event.preventDefault();
    onClose();
  }

  return (
    <>
      <div
        className="sidebar-backdrop"
        data-testid="sidebar-backdrop"
        aria-hidden="true"
        onMouseDown={handleBackdropMouseDown}
      />
      <div
        ref={panelRef}
        className="sidebar"
        role="dialog"
        aria-modal="true"
        aria-label="Menu"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="sidebar__top">
          <button type="button" className="icon-button" aria-label="Fechar menu" onClick={onClose}>
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <BoardPicker user={user} boards={boards} boardId={boardId} onChoose={onChooseBoard} />

        <div className="sidebar__account">
          <p className="sidebar__who">
            <span className="sidebar__name">{user.displayName}</span>{' '}
            <bdi className="sidebar__handle">{user.handle}</bdi>
          </p>
          <div className="sidebar__account-actions">
            <button type="button" className="button" onClick={() => setShowAccount(true)}>
              Minha conta
            </button>
            {/* Só esconde o botão: quem decide é o servidor (404 para quem não é admin). */}
            {user.role === 'admin' ? (
              <button type="button" className="button" onClick={() => setShowAccounts(true)}>
                Contas
              </button>
            ) : null}
            <button type="button" className="button" disabled={logout.isPending} onClick={() => logout.mutate()}>
              Sair
            </button>
          </div>
          {logout.isError ? (
            <p className="form-error" role="alert">
              {describeError(logout.error, 'Não foi possível sair')}
            </p>
          ) : null}
        </div>

        {showAccount ? (
          <AccountModal
            user={user}
            boards={boards}
            onClose={() => setShowAccount(false)}
            onAccountDeleted={() => onAccountDeleted?.()}
          />
        ) : null}
        {showAccounts ? <AccountsModal user={user} onClose={() => setShowAccounts(false)} /> : null}
      </div>
    </>
  );
}
