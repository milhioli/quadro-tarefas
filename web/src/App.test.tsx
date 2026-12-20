import { WS_CLOSE } from '@quadro/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App, announcements, resetNoticeText } from './App';
import { ApiError } from './api/client';
import { LOGGED_OUT, resetSession } from './api/queries';
import { fixedClock } from './lib/clock';
import { createFakeApi, makeTask } from './test/fakeApi';
import { createFakeSocketServer } from './test/fakeSocket';
import { renderWithProviders } from './test/render';
import { setViewport } from './test/viewport';

// Sexta-feira, 13/11/2026, meio-dia local.
const clock = fixedClock(new Date(2026, 10, 13, 12));

function setup(tasks = [makeTask({ id: 1, title: 'No deck' }), makeTask({ id: 2, title: 'No quadro', day: 4, slot: 0 })]) {
  const api = createFakeApi(tasks);
  return renderWithProviders(<App clock={clock} />, { api });
}

const resetButton = () => screen.getByRole('button', { name: 'Resetar quadro' });

/**
 * O aviso (toast) do App. O DndContext também injeta um live region com
 * role="status", então a busca filtra pelo elemento do aviso.
 */
function infoNotice(): HTMLElement {
  const found = screen.getAllByRole('status').find((element) => element.classList.contains('notice'));
  if (!found) throw new Error('Aviso do App não encontrado');
  return found;
}

describe('App', () => {
  it('põe no começo do cabeçalho o que o Shell manda, e o rodapé no fim', async () => {
    renderWithProviders(
      <App clock={clock} headerLead={<button type="button">Menu</button>} footer={<footer>Rodapé</footer>} />,
      { api: createFakeApi() },
    );
    const header = screen.getByRole('banner');
    const buttons = within(header).getAllByRole('button');
    expect(buttons[0]).toHaveAccessibleName('Menu');
    expect(within(header).getByRole('button', { name: 'Nova tarefa' })).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toHaveTextContent('Rodapé');
    await screen.findByRole('region', { name: 'Tarefas (0)' });
  });

  it('carrega e mostra deck, quadro e calendário (sem o título fixo "Quadro de tarefas")', async () => {
    setup();
    expect(screen.getByRole('status')).toHaveTextContent('Carregando tarefas…');

    const deck = await screen.findByRole('region', { name: 'Tarefas (1)' });
    expect(within(deck).getByRole('button', { name: /No deck/ })).toBeInTheDocument();
    expect(screen.queryByText('Quadro de tarefas')).not.toBeInTheDocument();
    const header = screen.getByRole('banner');
    expect(within(header).getByText('Novembro de 2026 · Semana 2 de 5')).toBeInTheDocument();
    expect(within(header).getByText('Hoje: sexta-feira, 13/11')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Sex 13/11' })).toHaveAttribute('aria-current', 'date');

    const cell = screen.getByRole('cell', { name: 'Sexta 13/11, 05:00 – 05:30' });
    expect(within(cell).getByRole('button', { name: /No quadro/ })).toBeInTheDocument();
  });

  it('mostra o erro de carregamento e recarrega ao clicar em "Tentar novamente"', async () => {
    const api = createFakeApi([makeTask({ id: 1, title: 'Voltou' })]);
    api.failNext('listTasks');
    const { user } = renderWithProviders(<App clock={clock} />, { api });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar as tarefas. Erro interno. Tente novamente.');
    await user.click(within(alert).getByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByRole('button', { name: /Voltou/ })).toBeInTheDocument();
  });

  it('cria uma tarefa pelo modal e ela entra no deck', async () => {
    const { user } = setup([]);
    await screen.findByRole('region', { name: 'Tarefas (0)' });

    await user.click(screen.getByRole('button', { name: 'Nova tarefa' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova tarefa' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Título' }), 'Estudar TypeScript');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    const deck = await screen.findByRole('region', { name: 'Tarefas (1)' });
    expect(within(deck).getByRole('button', { name: /Estudar TypeScript/ })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(infoNotice()).toHaveTextContent('Tarefa criada');
  });

  it('clicar num cartão abre a edição da tarefa', async () => {
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: /No deck/ }));
    const dialog = screen.getByRole('dialog', { name: 'Editar tarefa' });
    expect(within(dialog).getByRole('textbox', { name: 'Título' })).toHaveValue('No deck');
  });

  it('"Resetar quadro" fica desabilitado com o quadro vazio', async () => {
    setup([makeTask({ id: 1 })]);
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    expect(resetButton()).toBeDisabled();
  });

  it('resetar pede confirmação; cancelar não muda nada e confirmar devolve tudo ao deck', async () => {
    const { api, user } = setup();
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    expect(resetButton()).toBeEnabled();

    await user.click(resetButton());
    await user.click(within(screen.getByRole('alertdialog', { name: 'Resetar o quadro?' })).getByRole('button', { name: 'Cancelar' }));
    expect(api.calls.some((c) => c.method === 'resetBoard')).toBe(false);
    expect(screen.getByRole('region', { name: 'Tarefas (1)' })).toBeInTheDocument();

    await user.click(resetButton());
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Resetar' }));

    expect(await screen.findByRole('region', { name: 'Tarefas (2)' })).toBeInTheDocument();
    expect(infoNotice()).toHaveTextContent('1 tarefa voltou para o deck.');
    expect(within(screen.getByRole('cell', { name: 'Sexta 13/11, 05:00 – 05:30' })).queryByRole('button')).toBeNull();
    await waitFor(() => expect(resetButton()).toBeDisabled());
  });

  it('erro no reset aparece como alerta', async () => {
    const { api, user } = setup();
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    api.failNext('resetBoard');
    await user.click(resetButton());
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Resetar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível resetar o quadro. Erro interno. Tente novamente.');
  });

  it('excluir uma tarefa do quadro libera a célula', async () => {
    const { user } = setup();
    const cell = await screen.findByRole('cell', { name: 'Sexta 13/11, 05:00 – 05:30' });
    await user.click(within(cell).getByRole('button', { name: /No quadro/ }));
    await user.click(within(screen.getByRole('dialog', { name: 'Editar tarefa' })).getByRole('button', { name: 'Excluir' }));
    await user.click(within(screen.getByRole('alertdialog', { name: 'Excluir tarefa?' })).getByRole('button', { name: 'Excluir' }));

    await waitFor(() => expect(within(cell).queryByRole('button')).toBeNull());
    expect(infoNotice()).toHaveTextContent('Tarefa excluída');
    expect(resetButton()).toBeDisabled();
  });
});

describe('App — deck recolhido', () => {
  const quadroCell = () => screen.getByRole('cell', { name: 'Sexta 13/11, 05:00 – 05:30' });

  it('recolher troca o deck pelo ícone "Mostrar tarefas (n)", e o quadro continua igual', async () => {
    const { user } = setup();
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    await user.click(screen.getByRole('button', { name: 'Recolher tarefas' }));

    expect(screen.queryByRole('region', { name: /^Tarefas/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mostrar tarefas (1)' })).toBeInTheDocument();
    expect(within(quadroCell()).getByRole('button', { name: /No quadro/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mostrar tarefas (1)' }));
    expect(within(screen.getByRole('region', { name: 'Tarefas (1)' })).getByRole('button', { name: /No deck/ })).toBeInTheDocument();
  });

  it('recolhido, o número do ícone acompanha o deck (ex.: depois do reset)', async () => {
    const { user } = setup();
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    await user.click(screen.getByRole('button', { name: 'Recolher tarefas' }));
    await user.click(resetButton());
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Resetar' }));
    expect(await screen.findByRole('button', { name: 'Mostrar tarefas (2)' })).toBeInTheDocument();
  });

  it('quando o Shell guarda o estado, o App só avisa o pedido de abrir', async () => {
    const changes: boolean[] = [];
    const { user } = renderWithProviders(
      <App clock={clock} deckCollapsed onDeckCollapsedChange={(next) => changes.push(next)} />,
      { api: createFakeApi([makeTask({ id: 1, title: 'No deck' })]) },
    );
    await user.click(await screen.findByRole('button', { name: 'Mostrar tarefas (1)' }));
    expect(changes).toEqual([false]);
    expect(screen.getByRole('button', { name: 'Mostrar tarefas (1)' })).toBeInTheDocument();
  });

  it('no celular não há deck para recolher (a agenda tem o "Sem horário")', async () => {
    setViewport('mobile');
    setup();
    await screen.findByRole('group', { name: 'Visualização' });
    expect(screen.queryByRole('button', { name: 'Recolher tarefas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Mostrar tarefas/ })).not.toBeInTheDocument();
  });
});

describe('App — agenda da Apple', () => {
  const dentist = {
    id: 'e1',
    title: 'Dentista',
    start: new Date(2026, 10, 13, 9).toISOString(),
    end: new Date(2026, 10, 13, 10).toISOString(),
    allDay: false,
  };

  it('desligada no servidor: nenhuma bolinha roxa e pede a semana mostrada', async () => {
    const { api } = setup();
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    await waitFor(() => expect(api.calls.some((c) => c.method === 'listCalendarEvents')).toBe(true));
    expect(api.calls.find((c) => c.method === 'listCalendarEvents')?.args).toEqual(['2026-11-09']);
    expect(screen.queryByRole('button', { name: /^Agenda:/ })).not.toBeInTheDocument();
  });

  it('ligada: bolinha roxa no dia do evento, que abre a lista com o horário', async () => {
    const api = createFakeApi([makeTask({ id: 1 })]);
    api.setCalendar({ enabled: true, events: [dentist] });
    const { user } = renderWithProviders(<App clock={clock} />, { api });
    const dot = await screen.findByRole('button', { name: 'Agenda: 1 evento em Sexta, 13/11' });
    await user.click(dot);
    expect(screen.getByRole('dialog', { name: 'Agenda · Sexta, 13/11' })).toHaveTextContent('Dentista09:00 – 10:00');
  });

  it('erro da agenda não quebra o quadro e aparece no topo', async () => {
    const api = createFakeApi([makeTask({ id: 1, title: 'Continua aqui' })]);
    api.failNext(
      'listCalendarEvents',
      new ApiError(502, 'UPSTREAM_AUTH', 'A Apple recusou a senha de app. Gere outra em account.apple.com.'),
    );
    renderWithProviders(<App clock={clock} />, { api });
    expect(await screen.findByRole('button', { name: /Continua aqui/ })).toBeInTheDocument();
    expect(
      await screen.findByText('Agenda da Apple indisponível. A Apple recusou a senha de app. Gere outra em account.apple.com.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('no celular a bolinha aparece no painel do dia', async () => {
    setViewport('mobile');
    const api = createFakeApi([makeTask({ id: 1 })]);
    api.setCalendar({ enabled: true, events: [dentist] });
    renderWithProviders(<App clock={clock} />, { api });
    const panel = await screen.findByRole('tabpanel');
    expect(await within(panel).findByRole('button', { name: 'Agenda: 1 evento em Sexta, 13/11' })).toBeInTheDocument();
  });
});

describe('App — horário pelo modal (desktop)', () => {
  it('escolher dia e horário ao criar agenda a tarefa sem arraste', async () => {
    const { user } = setup([]);
    await screen.findByRole('region', { name: 'Tarefas (0)' });

    await user.click(screen.getByRole('button', { name: 'Nova tarefa' }));
    const dialog = screen.getByRole('dialog', { name: 'Nova tarefa' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Título' }), 'Dentista');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Dia' }), 'Quarta, 11/11');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Horário' }), '08:00 – 08:30');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    const cell = await screen.findByRole('cell', { name: 'Quarta 11/11, 08:00 – 08:30' });
    await waitFor(() => expect(within(cell).getByRole('button', { name: /Dentista/ })).toBeInTheDocument());
    expect(screen.getByRole('region', { name: 'Tarefas (0)' })).toBeInTheDocument();
  });
});

describe('App — celular', () => {
  it('mostra as tags e a agenda no lugar do quadro', async () => {
    setViewport('mobile');
    setup();
    expect(await screen.findByRole('group', { name: 'Visualização' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Sex 13/11 hoje' })).toHaveAttribute('aria-selected', 'true');
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: '05:00 – 05:30 No quadro' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Sem horário (1)' })).getByRole('button', { name: 'No deck' }),
    ).toBeInTheDocument();
  });

  it('"+ livre" abre "Nova tarefa" com o horário e a tarefa aparece na agenda', async () => {
    setViewport('mobile');
    const { user } = setup();
    await screen.findByRole('group', { name: 'Visualização' });
    await user.click(screen.getByRole('button', { name: 'Dia completo' }));
    await user.click(screen.getByRole('button', { name: 'Agendar em Sexta 13/11, 05:30 – 06:00' }));

    const dialog = screen.getByRole('dialog', { name: 'Nova tarefa' });
    expect(within(dialog).getByRole('combobox', { name: 'Dia' })).toHaveValue('4');
    expect(within(dialog).getByRole('combobox', { name: 'Horário' })).toHaveValue('1');
    await user.type(within(dialog).getByRole('textbox', { name: 'Título' }), 'Café');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));

    expect(await screen.findByRole('button', { name: '05:30 – 06:00 Café' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('tocar numa tarefa da agenda abre a edição', async () => {
    setViewport('mobile');
    const { user } = setup();
    await user.click(await screen.findByRole('button', { name: 'No deck' }));
    expect(screen.getByRole('dialog', { name: 'Editar tarefa' })).toBeInTheDocument();
  });

  it('voltar para a tela larga mostra o quadro de novo', async () => {
    setViewport('mobile');
    setup();
    await screen.findByRole('group', { name: 'Visualização' });
    act(() => setViewport('desktop'));
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Visualização' })).not.toBeInTheDocument();
  });
});

describe('App — tempo real', () => {
  it('uma tarefa criada por outra pessoa aparece sem recarregar', async () => {
    const server = createFakeSocketServer();
    const api = createFakeApi([makeTask({ id: 1, title: 'No deck' })]);
    renderWithProviders(<App clock={clock} />, { api, connect: server.connect });
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    act(() => server.last().open());
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 1, cursors: true }]);

    act(() => server.last().receive({ t: 'ready', boardId: 1, version: api.versionOf(1) }));
    act(() =>
      server.last().receive({
        t: 'task.created',
        boardId: 1,
        task: makeTask({ id: 50, title: 'Da outra pessoa' }),
        version: api.versionOf(1) + 1,
      }),
    );
    const deck = await screen.findByRole('region', { name: 'Tarefas (2)' });
    expect(within(deck).getByRole('button', { name: /Da outra pessoa/ })).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === 'listTasks')).toHaveLength(1);
  });

  it('tela larga sem mouse (tablet, celular deitado): o quadro aparece, mas o sub vai sem cursores e não há camada da presença (R1)', async () => {
    setViewport('tablet');
    const server = createFakeSocketServer();
    const api = createFakeApi([makeTask({ id: 1, title: 'No deck' })]);
    const { container } = renderWithProviders(<App clock={clock} />, { api, connect: server.connect });
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    expect(screen.getByRole('table')).toBeInTheDocument();
    act(() => server.last().open());
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 1, cursors: false }]);
    expect(container.querySelector('.presence-layer')).toBeNull();
    // Ganhou um mouse (o layout muda): o sub novo pede os cursores, e a camada aparece.
    act(() => setViewport('desktop'));
    expect(server.last().messages()).toEqual([
      { t: 'sub', boardId: 1, cursors: false },
      { t: 'sub', boardId: 1, cursors: true },
    ]);
    expect(container.querySelector('.presence-layer')).not.toBeNull();
  });

  it('com o cache já zerado (logout), a queda do socket não faz o App buscar as tarefas de novo (seria 401)', async () => {
    const server = createFakeSocketServer();
    const api = createFakeApi([makeTask({ id: 1, title: 'No deck' })]);
    const { queryClient } = renderWithProviders(<App clock={clock} />, { api, connect: server.connect });
    await screen.findByRole('region', { name: 'Tarefas (1)' });
    act(() => server.last().open());
    const reads = () => api.calls.filter((c) => c.method === 'listTasks' || c.method === 'listCalendarEvents').length;
    const before = reads();
    // O onSuccess do logout zera o cache antes de o Shell desmontar o App; o 4001 chega logo depois.
    act(() => resetSession(queryClient, LOGGED_OUT));
    act(() => server.last().serverClose(1006));
    act(() => server.last().serverClose(WS_CLOSE.SESSION_ENDED));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(reads()).toBe(before);
  });

  it('"Reconectando…" aparece no cabeçalho depois de 3 s sem conexão e some ao reconectar', async () => {
    const server = createFakeSocketServer();
    renderWithProviders(<App clock={clock} />, { api: createFakeApi(), connect: server.connect });
    await screen.findByRole('region', { name: 'Tarefas (0)' });
    act(() => server.last().open());
    vi.useFakeTimers();
    try {
      act(() => server.last().serverClose(1006));
      expect(screen.queryByText('Reconectando…')).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(3000));
      const notice = within(screen.getByRole('banner')).getByText('Reconectando…');
      expect(notice).toHaveAttribute('aria-live', 'polite');
      expect(notice).not.toHaveAttribute('role');
      act(() => vi.advanceTimersByTime(30_000));
      act(() => server.last().open());
      expect(screen.queryByText('Reconectando…')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('textos do App', () => {
  it('resetNoticeText', () => {
    expect(resetNoticeText(0)).toBe('O quadro já estava vazio.');
    expect(resetNoticeText(1)).toBe('1 tarefa voltou para o deck.');
    expect(resetNoticeText(3)).toBe('3 tarefas voltaram para o deck.');
  });

  it('anúncios de arraste em pt-BR', () => {
    const active = { id: 'task:1' } as never;
    expect(announcements.onDragStart({ active })).toBe('Tarefa selecionada para mover.');
    expect(announcements.onDragOver({ active, over: { id: 'deck' } as never })).toBe('Sobre o deck de tarefas.');
    expect(announcements.onDragEnd({ active, over: { id: 'cell:0:0' } as never })).toBe(
      'Tarefa solta em Segunda, 05:00 – 05:30.',
    );
    expect(announcements.onDragEnd({ active, over: null })).toBe('Tarefa solta fora do quadro. Nada mudou.');
    expect(announcements.onDragCancel({ active, over: null })).toBe('Movimento cancelado. Nada mudou.');
  });
});
