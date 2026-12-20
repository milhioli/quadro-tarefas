import { WS_CLOSE, type BoardSummary } from '@quadro/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Shell, type ShellProps } from './Shell';
import { ApiError } from './api/client';
import { LOGGED_OUT, tasksKey } from './api/queries';
import { BOARD_STORAGE_KEY } from './lib/boardChoice';
import { fixedClock } from './lib/clock';
import { PERSONAL_BOARD, createFakeApi, makeTask, type FakeApi } from './test/fakeApi';
import { createFakeSocketServer } from './test/fakeSocket';
import { renderWithProviders } from './test/render';

// Sexta-feira, 13/11/2026, meio-dia local.
const clock = fixedClock(new Date(2026, 10, 13, 12));
const GROUP: BoardSummary = { id: 9, name: 'Equipe', kind: 'group', role: 'owner' };

function withBoards(boards: BoardSummary[] = [PERSONAL_BOARD, GROUP]) {
  const api = createFakeApi([
    makeTask({ id: 1, title: 'Tarefa pessoal' }),
    makeTask({ id: 2, title: 'Tarefa do grupo', boardId: 9 }),
  ]);
  api.setBoards(boards);
  return api;
}

function renderShell(api: FakeApi = withBoards(), props: Partial<ShellProps> = {}) {
  return renderWithProviders(<Shell clock={clock} {...props} />, { api, boardId: null });
}

const menuButton = () => screen.getByRole('button', { name: /^Menu/ });
const sidebar = () => screen.queryByRole('dialog', { name: 'Menu' });
const boardsNav = () => screen.getByRole('navigation', { name: 'Quadros' });
const boardTitle = () => screen.getByRole('heading', { level: 1 });

/** O menu lateral começa fechado: quadros, convites e conta só existem depois de abri-lo. */
async function openMenu(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: /^Menu/ }));
  return screen.getByRole('dialog', { name: 'Menu' });
}

const lastListTasks = (api: FakeApi) => api.calls.filter((c) => c.method === 'listTasks').at(-1)?.args;

describe('Shell: qual tela', () => {
  it('sem sessão, mostra o login', async () => {
    const api = createFakeApi();
    api.setMe(LOGGED_OUT);
    renderShell(api);
    expect(await screen.findByRole('link', { name: 'Entrar com Google' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === 'listBoards')).toBe(false);
  });

  it('mostra o aviso do login que não deu certo', async () => {
    const api = createFakeApi();
    api.setMe(LOGGED_OUT);
    renderShell(api, { loginOutcome: 'cancelado' });
    expect(await screen.findByRole('alert')).toHaveTextContent('O login foi cancelado.');
  });

  it('sessão sem perfil: primeiro acesso, com a sugestão de nome', async () => {
    const api = createFakeApi();
    api.setMe({ user: null, pendingProfile: { suggestedName: 'Ana' } });
    renderShell(api);
    expect(await screen.findByRole('textbox', { name: 'Nome de exibição' })).toHaveValue('Ana');
  });

  it('erro ao falar com o servidor mostra Tentar novamente', async () => {
    const api = createFakeApi();
    api.failNext('getMe', new ApiError(0, 'NETWORK', 'Sem rede'));
    const { user } = renderShell(api);
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível falar com o servidor');
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByRole('button', { name: 'Menu' })).toBeInTheDocument();
  });
});

describe('Shell: logado', () => {
  it('abre o quadro pessoal, com o nome dele no cabeçalho e o menu fechado', async () => {
    const api = withBoards();
    renderShell(api);
    expect(await screen.findByRole('button', { name: /Tarefa pessoal/ })).toBeInTheDocument();
    expect(boardTitle()).toHaveTextContent('Meu quadro');
    expect(menuButton()).toHaveAttribute('aria-expanded', 'false');
    expect(sidebar()).not.toBeInTheDocument();
    expect(screen.queryByText('admin_00')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Quadro' })).not.toBeInTheDocument();
    expect(lastListTasks(api)).toEqual([1]);
    expect(screen.queryByText('Tarefa do grupo')).not.toBeInTheDocument();
  });

  it('o menu mostra os quadros, com o aberto marcado, e embaixo quem está logado (handle em <bdi>)', async () => {
    const { user } = renderShell();
    await screen.findByRole('button', { name: /Tarefa pessoal/ });
    const panel = await openMenu(user);
    const current = within(boardsNav()).getByRole('button', { name: 'Meu quadro' });
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current).toHaveFocus();
    expect(within(boardsNav()).getByRole('button', { name: 'Equipe' })).not.toHaveAttribute('aria-current');
    expect(within(panel).getByText('admin_00').tagName).toBe('BDI');
    expect(within(panel).getByText('Admin')).toBeInTheDocument();
    // Enquanto o menu está aberto, o resto do app fica fora do foco e do clique.
    expect(screen.getByRole('banner').closest('.app-frame')).toHaveAttribute('inert');
  });

  it('trocar de quadro fecha o menu, abre as tarefas dele e lembra só o id', async () => {
    const api = withBoards();
    const { user } = renderShell(api);
    await screen.findByRole('button', { name: /Tarefa pessoal/ });
    await openMenu(user);
    await user.click(within(boardsNav()).getByRole('button', { name: 'Equipe' }));

    expect(await screen.findByRole('button', { name: /Tarefa do grupo/ })).toBeInTheDocument();
    expect(sidebar()).not.toBeInTheDocument();
    expect(boardTitle()).toHaveTextContent('Equipe');
    expect(screen.queryByText('Tarefa pessoal')).not.toBeInTheDocument();
    expect(lastListTasks(api)).toEqual([9]);
    expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBe('9');
    // O foco volta para o botão do menu (o do App novo, que é um por quadro).
    expect(menuButton()).toHaveFocus();
    expect(screen.getByRole('banner').closest('.app-frame')).not.toHaveAttribute('inert');
  });

  it('Escape e "Fechar menu" fecham o menu e devolvem o foco ao botão', async () => {
    const { user } = renderShell();
    await screen.findByRole('button', { name: /Tarefa pessoal/ });
    await openMenu(user);
    await user.keyboard('{Escape}');
    expect(sidebar()).not.toBeInTheDocument();
    expect(menuButton()).toHaveFocus();

    const panel = await openMenu(user);
    expect(menuButton()).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(panel).getByRole('button', { name: 'Fechar menu' }));
    expect(sidebar()).not.toBeInTheDocument();
    expect(menuButton()).toHaveFocus();
  });

  it('o deck recolhido continua recolhido depois de trocar de quadro', async () => {
    const { user } = renderShell();
    await screen.findByRole('button', { name: /Tarefa pessoal/ });
    await user.click(screen.getByRole('button', { name: 'Recolher tarefas' }));
    expect(screen.getByRole('button', { name: 'Mostrar tarefas (1)' })).toBeInTheDocument();

    await openMenu(user);
    await user.click(within(boardsNav()).getByRole('button', { name: 'Equipe' }));
    await waitFor(() => expect(boardTitle()).toHaveTextContent('Equipe'));
    expect(await screen.findByRole('button', { name: 'Mostrar tarefas (1)' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^Tarefas/ })).not.toBeInTheDocument();
  });

  it('o quadro lembrado só vale se a pessoa ainda o vê', async () => {
    window.localStorage.setItem(BOARD_STORAGE_KEY, '9');
    const first = renderShell(withBoards());
    expect(await screen.findByRole('button', { name: /Tarefa do grupo/ })).toBeInTheDocument();
    first.unmount();

    window.localStorage.setItem(BOARD_STORAGE_KEY, '77');
    renderShell(withBoards());
    expect(await screen.findByRole('button', { name: /Tarefa pessoal/ })).toBeInTheDocument();
    // O id que não está mais na lista é esquecido.
    await waitFor(() => expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBeNull());
  });

  it('removida do grupo (4003 no tempo real): o grupo some na hora e abre o "Meu quadro"', async () => {
    window.localStorage.setItem(BOARD_STORAGE_KEY, '9');
    const api = withBoards();
    const server = createFakeSocketServer();
    const { queryClient } = renderWithProviders(<Shell clock={clock} />, { api, boardId: null, connect: server.connect });
    await screen.findByRole('button', { name: /Tarefa do grupo/ });
    act(() => server.last().open());
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 9, cursors: true }]);

    const groupReads = () => api.calls.filter((c) => c.method === 'listTasks' && c.args[0] === 9).length;
    const readsBefore = groupReads();
    api.setBoards([PERSONAL_BOARD]);
    act(() => server.last().serverClose(WS_CLOSE.REMOVED));
    expect(await screen.findByRole('button', { name: /Tarefa pessoal/ })).toBeInTheDocument();
    expect(boardTitle()).toHaveTextContent('Meu quadro');
    expect(screen.queryByText('Tarefa do grupo')).not.toBeInTheDocument();
    expect(queryClient.getQueryData(tasksKey(9))).toBeUndefined();
    // Nenhum GET do quadro perdido (no servidor real, seria um 404 no console).
    expect(groupReads()).toBe(readsBefore);
    await waitFor(() => expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBeNull());
    // A conexão nova é a do quadro pessoal.
    act(() => server.last().open());
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 1, cursors: true }]);
  });

  it('Sair volta para o login, zera o cache e esquece o quadro', async () => {
    window.localStorage.setItem(BOARD_STORAGE_KEY, '9');
    const { user, queryClient } = renderShell();
    await screen.findByRole('button', { name: /Tarefa do grupo/ });
    const panel = await openMenu(user);
    await user.click(within(panel).getByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('link', { name: 'Entrar com Google' })).toBeInTheDocument();
    expect(queryClient.getQueryData(tasksKey(9))).toBeUndefined();
    expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBeNull();
  });

  it('Sair com o tempo real: o 4001 chega antes da resposta do logout, e a entrada não trava em "Carregando…"', async () => {
    window.localStorage.setItem(BOARD_STORAGE_KEY, '9');
    const api = withBoards();
    const server = createFakeSocketServer();
    const { user } = renderWithProviders(<Shell clock={clock} />, { api, boardId: null, connect: server.connect });
    await screen.findByRole('button', { name: /Tarefa do grupo/ });
    act(() => server.last().open());
    const reads = api.calls.filter((c) => c.method === 'listTasks').length;
    const logout = api.holdNext('logout');
    const methods = api.holdNext('getAuthMethods');

    const panel = await openMenu(user);
    await user.click(within(panel).getByRole('button', { name: 'Sair' }));
    // O servidor apaga a sessão e fecha o socket antes de a resposta do logout chegar.
    api.setMe(LOGGED_OUT);
    act(() => server.last().serverClose(WS_CLOSE.SESSION_ENDED));
    expect(await screen.findByText('Carregando…')).toBeInTheDocument();

    // A resposta do logout chega com a busca da tela de entrada em andamento (o onSuccess esquece o quadro).
    expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBe('9');
    logout.release();
    await waitFor(() => expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBeNull());
    methods.release();
    expect(await screen.findByRole('link', { name: 'Entrar com Google' })).toBeInTheDocument();
    expect(screen.queryByText('Carregando…')).not.toBeInTheDocument();
    // O quadro não foi buscado de novo depois de a sessão acabar (no servidor, seria um 401).
    expect(api.calls.filter((c) => c.method === 'listTasks')).toHaveLength(reads);
  });

  it('um 401 no meio do uso volta para o login', async () => {
    const api = withBoards();
    api.failNext('listTasks', new ApiError(401, 'UNAUTHENTICATED', 'Entre para continuar'));
    renderShell(api);
    expect(await screen.findByRole('link', { name: 'Entrar com Google' })).toBeInTheDocument();
  });

  it('a troca de conta não mostra nada da conta anterior', async () => {
    const api = withBoards();
    api.setMethods({ google: false, dev: true });
    const { user } = renderShell(api);
    await screen.findByRole('button', { name: /Tarefa pessoal/ });

    await user.click(within(await openMenu(user)).getByRole('button', { name: 'Sair' }));
    await user.type(await screen.findByRole('textbox', { name: 'E-mail de teste' }), 'bia@example.com');
    await user.click(screen.getByRole('button', { name: 'Entrar (teste)' }));
    await user.type(await screen.findByRole('textbox', { name: 'Nome de usuário' }), 'bia');
    await user.click(screen.getByRole('button', { name: 'Começar' }));

    await waitFor(() => expect(screen.getByRole('region', { name: 'Tarefas (0)' })).toBeInTheDocument());
    // A conta nova começa com o menu fechado, mesmo que a anterior o tivesse deixado aberto.
    expect(sidebar()).not.toBeInTheDocument();
    const panel = await openMenu(user);
    expect(within(panel).getByText('bia_01')).toBeInTheDocument();
    expect(screen.queryByText('Tarefa pessoal')).not.toBeInTheDocument();
    expect(screen.queryByText('admin_00')).not.toBeInTheDocument();
    expect(lastListTasks(api)).toEqual([100]);
  });
});

describe('Shell: grupos e convites', () => {
  it('criar um grupo abre o quadro novo e fecha o menu', async () => {
    const api = withBoards([PERSONAL_BOARD]);
    const { user } = renderShell(api);
    await screen.findByRole('button', { name: /Tarefa pessoal/ });
    await user.click(within(await openMenu(user)).getByRole('button', { name: 'Novo grupo' }));
    await user.type(screen.getByRole('textbox', { name: 'Nome do grupo' }), 'Família');
    await user.click(screen.getByRole('button', { name: 'Criar grupo' }));
    await waitFor(() => expect(boardTitle()).toHaveTextContent('Família'));
    await waitFor(() => expect(lastListTasks(api)).toEqual([100]));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await openMenu(user);
    expect(within(boardsNav()).getByRole('button', { name: 'Família' })).toHaveAttribute('aria-current', 'true');
  });

  it('o botão do menu avisa o convite; aceitar abre o quadro do grupo', async () => {
    const api = withBoards([PERSONAL_BOARD]);
    api.setInvites([{ boardId: 9, boardName: 'Equipe', invitedBy: 'ana_01' }]);
    const { user } = renderShell(api);
    expect(await screen.findByRole('button', { name: 'Menu (1 convite)' })).toBeInTheDocument();
    const panel = await openMenu(user);
    await user.click(within(panel).getByRole('button', { name: 'Convites (1)' }));
    const dialog = screen.getByRole('dialog', { name: 'Convites' });
    expect(within(dialog).getByText('ana_01').tagName).toBe('BDI');
    await user.click(within(dialog).getByRole('button', { name: 'Aceitar o convite para Equipe' }));
    expect(await screen.findByRole('button', { name: /Tarefa do grupo/ })).toBeInTheDocument();
    expect(boardTitle()).toHaveTextContent('Equipe');
    expect(sidebar()).not.toBeInTheDocument();
    expect(menuButton()).toHaveAccessibleName('Menu');
  });

  it('apagar o grupo volta para o quadro pessoal', async () => {
    window.localStorage.setItem(BOARD_STORAGE_KEY, '9');
    const api = withBoards();
    api.setMembers(9, [{ userId: 1, handle: 'admin_00', displayName: 'Admin', role: 'owner', status: 'active' }]);
    const { user } = renderShell(api);
    await screen.findByRole('button', { name: /Tarefa do grupo/ });
    await user.click(within(await openMenu(user)).getByRole('button', { name: 'Pessoas do grupo' }));
    await user.click(within(screen.getByRole('dialog', { name: 'Grupo: Equipe' })).getByRole('button', { name: 'Apagar grupo' }));
    await user.click(within(screen.getByRole('alertdialog', { name: 'Apagar o grupo?' })).getByRole('button', { name: 'Apagar grupo' }));
    expect(await screen.findByRole('button', { name: /Tarefa pessoal/ })).toBeInTheDocument();
    expect(boardTitle()).toHaveTextContent('Meu quadro');

    await openMenu(user);
    expect(within(boardsNav()).getByRole('button', { name: 'Meu quadro' })).toHaveAttribute('aria-current', 'true');
    expect(within(boardsNav()).queryByRole('button', { name: 'Equipe' })).not.toBeInTheDocument();
  });
});

describe('Shell: apagar a conta', () => {
  it('depois de apagar, volta ao login com o aviso e esquece o quadro escolhido', async () => {
    const api = withBoards();
    api.setMe({ user: { id: 7, handle: 'ana_07', displayName: 'Ana', role: 'user', personalBoardId: 1 }, pendingProfile: null });
    window.localStorage.setItem(BOARD_STORAGE_KEY, '9');
    const { user } = renderShell(api);
    await user.click(within(await openMenu(user)).getByRole('button', { name: 'Minha conta' }));
    await user.click(screen.getByRole('button', { name: 'Apagar minha conta' }));
    await user.type(screen.getByRole('textbox', { name: /Para confirmar/ }), 'ana_07');
    await user.click(screen.getByRole('button', { name: 'Apagar minha conta' }));

    expect(await screen.findByText('Sua conta foi apagada.')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Entrar com Google' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(BOARD_STORAGE_KEY)).toBeNull();
  });

  it('o app logado tem o rodapé com a privacidade', async () => {
    renderShell();
    expect(await screen.findByRole('link', { name: 'Privacidade' })).toHaveAttribute('href', '/privacidade');
  });
});
