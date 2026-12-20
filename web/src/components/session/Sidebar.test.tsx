import type { BoardSummary, MeUser } from '@quadro/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { LOGGED_OUT, ME_KEY } from '../../api/queries';
import { FAKE_USER, PERSONAL_BOARD, createFakeApi, type FakeApi } from '../../test/fakeApi';
import { renderWithProviders } from '../../test/render';
import { Sidebar } from './Sidebar';

const GROUP: BoardSummary = { id: 9, name: 'Equipe', kind: 'group', role: 'owner' };

function renderSidebar(api: FakeApi = createFakeApi(), user: MeUser = FAKE_USER, boardId = 9) {
  const boards = [PERSONAL_BOARD, GROUP];
  api.setBoards(boards);
  const onChooseBoard = vi.fn();
  const onClose = vi.fn();
  const onLoggedOut = vi.fn();
  const result = renderWithProviders(
    <Sidebar
      user={user}
      boards={boards}
      boardId={boardId}
      onChooseBoard={onChooseBoard}
      onClose={onClose}
      onLoggedOut={onLoggedOut}
    />,
    { api, boardId: null },
  );
  return { ...result, onChooseBoard, onClose, onLoggedOut };
}

const panel = () => screen.getByRole('dialog', { name: 'Menu' });

describe('Sidebar', () => {
  it('é um diálogo "Menu" com os quadros em cima e a conta embaixo', () => {
    renderSidebar();
    expect(panel()).toHaveAttribute('aria-modal', 'true');
    const nav = within(panel()).getByRole('navigation', { name: 'Quadros' });
    const account = within(panel()).getByRole('button', { name: 'Minha conta' });
    // A conta vem depois dos quadros na ordem do documento (fica no pé do menu).
    expect(nav.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('ao abrir, o foco vai para o quadro aberto', () => {
    renderSidebar();
    expect(within(panel()).getByRole('button', { name: 'Equipe' })).toHaveFocus();
  });

  it('mostra o nome de exibição e o handle isolado em <bdi>, com espaço entre eles', () => {
    renderSidebar();
    const handle = screen.getByText('admin_00');
    expect(handle.tagName).toBe('BDI');
    expect(handle.parentElement?.textContent).toBe('Admin admin_00');
  });

  it('o X, o clique no fundo e Escape fecham', async () => {
    const { user, onClose } = renderSidebar();
    await user.click(screen.getByRole('button', { name: 'Fechar menu' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByTestId('sidebar-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(2);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('Escape num modal aberto pelo menu fecha só o modal', async () => {
    const { user, onClose } = renderSidebar();
    await user.click(screen.getByRole('button', { name: 'Minha conta' }));
    expect(screen.getByRole('dialog', { name: 'Minha conta' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Minha conta' })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('escolher um quadro avisa quem chamou', async () => {
    const { user, onChooseBoard } = renderSidebar();
    await user.click(screen.getByRole('button', { name: 'Meu quadro' }));
    expect(onChooseBoard).toHaveBeenCalledWith(1);
  });

  it('Sair encerra a sessão e avisa quem chamou', async () => {
    const { api, user, queryClient, onLoggedOut } = renderSidebar();
    await user.click(screen.getByRole('button', { name: 'Sair' }));
    await waitFor(() => expect(queryClient.getQueryData(ME_KEY)).toEqual(LOGGED_OUT));
    expect(api.calls.some((c) => c.method === 'logout')).toBe(true);
    expect(onLoggedOut).toHaveBeenCalledOnce();
  });

  it('falha ao sair mostra o erro e mantém a sessão', async () => {
    const api = createFakeApi();
    api.failNext('logout', new ApiError(0, 'NETWORK', 'Sem rede'));
    const { user, onLoggedOut } = renderSidebar(api);
    await user.click(screen.getByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível sair');
    expect(onLoggedOut).not.toHaveBeenCalled();
  });

  it('"Contas" só aparece para o admin; "Minha conta" aparece para todos', () => {
    renderSidebar();
    expect(screen.getByRole('button', { name: 'Contas' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Minha conta' })).toBeInTheDocument();
  });

  it('quem não é admin não vê "Contas"', () => {
    renderSidebar(createFakeApi(), { ...FAKE_USER, role: 'user' });
    expect(screen.queryByRole('button', { name: 'Contas' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Minha conta' })).toBeInTheDocument();
  });

  it('"Minha conta" e "Contas" abrem os modais', async () => {
    const { user } = renderSidebar();
    await user.click(screen.getByRole('button', { name: 'Minha conta' }));
    expect(screen.getByRole('dialog', { name: 'Minha conta' })).toBeInTheDocument();
    // O modal tem dois "Fechar" (o X do cabeçalho e o do rodapé): qualquer um fecha.
    await user.click(screen.getAllByRole('button', { name: 'Fechar' })[0] as HTMLElement);
    expect(screen.queryByRole('dialog', { name: 'Minha conta' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Contas' }));
    expect(screen.getByRole('dialog', { name: 'Contas' })).toBeInTheDocument();
  });
});
