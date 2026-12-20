import type { Page, WebSocketRoute } from '@playwright/test';
import {
  boardButton,
  boardCell,
  boardTitle,
  clientHeaders,
  createSharedGroup,
  createTask,
  deckRegion,
  expect,
  openAs,
  openMenu,
  parseRealtimeFrame,
  taskCard,
  test,
  watchRealtime,
} from './fixtures';

// Tempo real (Fase 3a): quem cria o grupo mexe pela API pública; a Bia, noutro
// navegador, vê tudo sem recarregar. Roda no `desktop` e, a primeira, também no
// `producao` (sob a CSP estrita, com o connect-src do /ws).

const BIA = { username: 'bia', displayName: 'Bia' };
const GROUP = 'Casa E2E';

async function openGroup(page: Page): Promise<void> {
  await page.goto('/');
  await openMenu(page);
  await boardButton(page, GROUP).click();
  await expect(boardTitle(page)).toHaveText(GROUP);
}

test('o que uma pessoa faz no grupo aparece para a outra na hora, sem recarregar', { tag: '@producao' }, async ({
  request,
  browser,
}, testInfo) => {
  const bia = await openAs(browser, testInfo, 'b', BIA);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, GROUP);
    const realtime = watchRealtime(bia.page);
    await openGroup(bia.page);
    await expect.poll(() => realtime.readies(group)).toBe(1);
    const deck = deckRegion(bia.page);

    // Criar.
    const task = await createTask(request, { title: 'Comprar pão' }, group);
    await expect(taskCard(deck, 'Comprar pão')).toBeVisible();

    // Editar.
    const edited = await request.patch(`/api/tasks/${task.id}`, { headers: clientHeaders(), data: { title: 'Comprar pão e leite' } });
    expect(edited.status()).toBe(200);
    await expect(taskCard(deck, 'Comprar pão e leite')).toBeVisible();

    // Mover (arraste) para segunda, 07:00.
    const moved = await request.put(`/api/tasks/${task.id}/position`, {
      headers: clientHeaders(),
      data: { to: { kind: 'cell', day: 0, slot: 4 } },
    });
    expect(moved.status()).toBe(200);
    await expect(taskCard(boardCell(bia.page, 0, 4), 'Comprar pão e leite')).toBeVisible();
    await expect(deck).toHaveAccessibleName('Tarefas (0)');

    // Resetar o quadro devolve ao deck.
    expect((await request.post(`/api/boards/${group}/reset`, { headers: clientHeaders() })).status()).toBe(200);
    await expect(taskCard(deck, 'Comprar pão e leite')).toBeVisible();
    await expect(taskCard(boardCell(bia.page, 0, 4), 'Comprar pão e leite')).toHaveCount(0);

    // Apagar.
    expect((await request.delete(`/api/tasks/${task.id}`, { headers: clientHeaders() })).status()).toBe(204);
    await expect(taskCard(bia.page, 'Comprar pão e leite')).toHaveCount(0);
    await expect(deck).toHaveAccessibleName('Tarefas (0)');

    // Tudo pela mesma assinatura: a página não recarregou nem reconectou.
    expect(realtime.readies(group)).toBe(1);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});

test('removida do grupo, a pessoa deixa de ver o quadro na hora e volta ao "Meu quadro"', async ({
  request,
  browser,
}, testInfo) => {
  const bia = await openAs(browser, testInfo, 'b', BIA);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, GROUP);
    await createTask(request, { title: 'Segredo do grupo' }, group);
    const realtime = watchRealtime(bia.page);
    await openGroup(bia.page);
    await expect(taskCard(deckRegion(bia.page), 'Segredo do grupo')).toBeVisible();
    await expect.poll(() => realtime.readies(group)).toBe(1);

    const removed = await request.delete(`/api/boards/${group}/members/${bia.account.userId}`, { headers: clientHeaders() });
    expect(removed.status()).toBe(204);

    await expect(boardTitle(bia.page)).toHaveText('Meu quadro');
    await expect(bia.page.getByText('Segredo do grupo')).toHaveCount(0);
    await openMenu(bia.page);
    await expect(boardButton(bia.page, 'Meu quadro')).toHaveAttribute('aria-current', 'true');
    await expect(boardButton(bia.page, GROUP)).toHaveCount(0);
    // Sem GET do quadro perdido: um 404 apareceria no console.
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});

test('a conexão cai sem rede: a mudança perdida chega ao voltar, e as seguintes chegam pelo socket', async ({
  request,
  browser,
}, testInfo) => {
  const bia = await openAs(browser, testInfo, 'b', BIA);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, GROUP);
    // Cada conexão da Bia passa por aqui, para o teste poder derrubá-la.
    const connections: Array<{ page: WebSocketRoute; server: WebSocketRoute }> = [];
    let readies = 0;
    await bia.page.routeWebSocket(/\/ws$/, (route) => {
      const server = route.connectToServer();
      server.onMessage((message) => {
        if (parseRealtimeFrame(message)?.t === 'ready') readies += 1;
        route.send(message);
      });
      connections.push({ page: route, server });
    });
    await openGroup(bia.page);
    await expect.poll(() => readies).toBeGreaterThanOrEqual(1);
    const deck = deckRegion(bia.page);

    // Sem rede, a conexão cai (como o Wi-Fi desligado) e o cliente não tenta de novo.
    await bia.context.setOffline(true);
    const dropped = connections.at(-1);
    if (!dropped) throw new Error('a Bia não abriu conexão');
    await dropped.page.close({ code: 1001 });
    await dropped.server.close();
    await expect(bia.page.getByText('Reconectando…')).toBeVisible();
    const opened = connections.length;

    await createTask(request, { title: 'Feita enquanto caía' }, group);
    await expect(taskCard(deck, 'Feita enquanto caía')).toHaveCount(0);
    expect(connections).toHaveLength(opened);

    // A rede volta: reconecta, e o `ready` com a versão nova faz o GET que traz a mudança perdida.
    await bia.context.setOffline(false);
    await expect(taskCard(deck, 'Feita enquanto caía')).toBeVisible();
    await expect.poll(() => connections.length).toBe(opened + 1);
    await expect(bia.page.getByText('Reconectando…')).toHaveCount(0);

    // A conexão nova está viva: a próxima mudança chega sem recarregar.
    await createTask(request, { title: 'Depois da volta' }, group);
    await expect(taskCard(deck, 'Depois da volta')).toBeVisible();

    // Sem rede, o Chromium pode registrar a falha de uma busca; só essa é aceita.
    const unexpected = bia.consoleErrors.filter((text) => !/net::ERR_INTERNET_DISCONNECTED/.test(text));
    expect(unexpected, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});
