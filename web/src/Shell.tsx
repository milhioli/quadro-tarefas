import type { MeUser } from '@quadro/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { App } from './App';
import { useBoards, useInvites, useMe } from './api/account';
import { BoardProvider } from './api/BoardContext';
import { describeError } from './api/client';
import { AppFooter } from './components/AppFooter';
import { LoginScreen } from './components/auth/LoginScreen';
import { ProfileScreen } from './components/auth/ProfileScreen';
import { boardLabel } from './components/session/BoardPicker';
import { MenuButton } from './components/session/MenuButton';
import { Sidebar } from './components/session/Sidebar';
import {
  browserBoardStorage,
  clearBoardChoice,
  loadBoardChoice,
  pickBoard,
  saveBoardChoice,
  type BoardStorage,
} from './lib/boardChoice';
import type { Clock } from './lib/clock';
import type { LoginNotice, LoginOutcome } from './lib/login';

export interface ShellProps {
  clock: Clock;
  /** Resultado do último login Google, quando não deu certo (`?login=...`). */
  loginOutcome?: LoginOutcome | null;
  /** Para onde voltar depois do login Google. */
  next?: string;
  storage?: BoardStorage;
}

/**
 * Decide a tela pela sessão: entrar, primeiro acesso (nome de usuário) ou o
 * quadro. Quem decide o acesso é o servidor; aqui só se escolhe o que mostrar.
 */
export function Shell({ clock, loginOutcome = null, next = '/', storage = browserBoardStorage }: ShellProps) {
  const me = useMe();
  const [outcome, setOutcome] = useState<LoginNotice | null>(loginOutcome);
  const forgetBoard = useCallback(() => clearBoardChoice(storage), [storage]);
  // Antes de o cache ser zerado: a tela de entrada já abre com o aviso.
  const accountDeleted = useCallback(() => {
    clearBoardChoice(storage);
    setOutcome('conta-apagada');
  }, [storage]);
  const data = me.data;

  // O aviso do último login só vale até alguém entrar.
  useEffect(() => {
    if (data?.user || data?.pendingProfile) setOutcome(null);
  }, [data]);

  if (data === undefined) {
    if (me.isError) {
      return (
        <main className="auth-screen">
          <div className="app-status app-status--error" role="alert">
            <p>{describeError(me.error, 'Não foi possível falar com o servidor')}</p>
            <button type="button" className="button" onClick={() => void me.refetch()}>
              Tentar novamente
            </button>
          </div>
        </main>
      );
    }
    return (
      <p className="app-status" role="status">
        Carregando…
      </p>
    );
  }
  if (data.pendingProfile) return <ProfileScreen suggestedName={data.pendingProfile.suggestedName} onLoggedOut={forgetBoard} />;
  if (!data.user) return <LoginScreen outcome={outcome} next={next} />;
  // A chave por conta garante que nada da conta anterior sobreviva à troca.
  return (
    <SignedIn
      key={data.user.id}
      user={data.user}
      clock={clock}
      storage={storage}
      onLoggedOut={forgetBoard}
      onAccountDeleted={accountDeleted}
    />
  );
}

interface SignedInProps {
  user: MeUser;
  clock: Clock;
  storage: BoardStorage;
  onLoggedOut: () => void;
  onAccountDeleted: () => void;
}

function SignedIn({ user, clock, storage, onLoggedOut, onAccountDeleted }: SignedInProps) {
  const boards = useBoards();
  const invites = useInvites();
  const [chosen, setChosen] = useState<number | null>(() => loadBoardChoice(storage));
  // Menu e deck ficam aqui, fora do App (que é um por quadro), e só na memória:
  // o menu começa sempre fechado e nada disso vai para o localStorage.
  const [menuOpen, setMenuOpen] = useState(false);
  const [deckCollapsed, setDeckCollapsed] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuWasOpen = useRef(false);

  // Fechou o menu (X, Escape, fundo ou um quadro escolhido): o foco volta para o botão "Menu".
  useEffect(() => {
    if (menuWasOpen.current && !menuOpen) menuButtonRef.current?.focus();
    menuWasOpen.current = menuOpen;
  }, [menuOpen]);

  // O quadro lembrado saiu da lista (removida do grupo, grupo apagado, outra conta): esquece a escolha.
  const listed = boards.data;
  useEffect(() => {
    if (listed === undefined || chosen === null || listed.some((board) => board.id === chosen)) return;
    setChosen(null);
    clearBoardChoice(storage);
  }, [listed, chosen, storage]);

  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const choose = useCallback(
    (boardId: number) => {
      setChosen(boardId);
      saveBoardChoice(storage, boardId);
      setMenuOpen(false);
    },
    [storage],
  );

  if (boards.data === undefined) {
    return boards.isError ? (
      <div className="app-status app-status--error" role="alert">
        <p>{describeError(boards.error, 'Não foi possível carregar seus quadros')}</p>
        <button type="button" className="button" onClick={() => void boards.refetch()}>
          Tentar novamente
        </button>
      </div>
    ) : (
      <p className="app-status" role="status">
        Carregando quadros…
      </p>
    );
  }

  const boardId = pickBoard(boards.data, chosen, user.personalBoardId);
  const current = boards.data.find((board) => board.id === boardId);
  return (
    <BoardProvider boardId={boardId}>
      {/* Com o menu aberto, o resto do app sai do foco e do clique (o menu age como um modal). */}
      <div className="app-frame" inert={menuOpen}>
        {/* Um App por quadro: trocar de quadro não leva estado (modal, arraste) de um para o outro. */}
        <App
          key={boardId}
          clock={clock}
          headerLead={
            <>
              <MenuButton
                ref={menuButtonRef}
                expanded={menuOpen}
                pendingInvites={invites.data?.length ?? 0}
                onClick={() => setMenuOpen(true)}
              />
              <h1 className="app-title">{current ? boardLabel(current) : 'Meu quadro'}</h1>
            </>
          }
          deckCollapsed={deckCollapsed}
          onDeckCollapsedChange={setDeckCollapsed}
          footer={<AppFooter />}
        />
      </div>
      {menuOpen ? (
        <Sidebar
          user={user}
          boards={boards.data}
          boardId={boardId}
          onChooseBoard={choose}
          onClose={closeMenu}
          onLoggedOut={onLoggedOut}
          onAccountDeleted={onAccountDeleted}
        />
      ) : null}
    </BoardProvider>
  );
}
