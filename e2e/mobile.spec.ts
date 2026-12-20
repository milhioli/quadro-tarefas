import type { Browser, Page, TestInfo } from '@playwright/test';
import {
  accountEmail,
  boardButton,
  boardCell,
  boardTitle,
  clientHeaders,
  collectConsoleErrors,
  createSharedGroup,
  createTask,
  dragTo,
  expect,
  openAs,
  openMenu,
  parseRealtimeFrame,
  sidebar,
  signIn,
  slotLabel,
  taskCard,
  test,
  watchRealtime,
} from './fixtures';
import { BASE_URL } from './ports';

// Roda no projeto "mobile" (Pixel 7, ≤ 768 px): o quadro com arraste dá lugar à agenda por toque.

test('as três tags trocam a visualização e a escolha continua depois de recarregar', async ({ page, request }) => {
  await createTask(request, { title: 'Academia', position: { kind: 'cell', day: 0, slot: 4 } });
  await page.goto('/');

  const views = page.getByRole('group', { name: 'Visualização' });
  await expect(views.getByRole('button', { name: 'Dia', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('tab', { name: /^Seg/ }).click();

  // Dia: só o que está agendado.
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('button', { name: `${slotLabel(4)} Academia` })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Agendar em / })).toHaveCount(0);

  // Dia completo: as 34 faixas, 33 livres.
  await views.getByRole('button', { name: 'Dia completo' }).click();
  await expect(views.getByRole('button', { name: 'Dia completo' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('button', { name: /^Agendar em / })).toHaveCount(33);
  await expect(panel.getByRole('button', { name: `${slotLabel(4)} Academia` })).toBeVisible();

  // Semana: os sete dias em lista, de segunda a domingo.
  await views.getByRole('button', { name: 'Semana' }).click();
  await expect(page.getByRole('heading', { name: /^Seg / })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Sex / })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Dom / })).toBeVisible();
  await expect(page.getByRole('button', { name: `${slotLabel(4)} Academia` })).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Semana' }),
  ).toHaveAttribute('aria-pressed', 'true');
});

test('tarefa com duração vira uma linha "05:00 – 20:00" e as faixas cobertas somem do Dia completo', async ({
  page,
  request,
}) => {
  await createTask(request, { title: 'Plantão', span: 30, position: { kind: 'cell', day: 0, slot: 0 } });

  await page.goto('/');
  await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Dia completo' }).click();
  await page.getByRole('tab', { name: /^Seg/ }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('button', { name: '05:00 – 20:00 Plantão' })).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Agendar em / })).toHaveCount(4);

  await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Dia', exact: true }).click();
  await expect(panel.getByRole('button', { name: '05:00 – 20:00 Plantão' })).toBeVisible();
});

test('"+ livre" abre Nova tarefa já com o dia e o horário', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Dia completo' }).click();
  await page.getByRole('tab', { name: /^Seg/ }).click();

  const nine = slotLabel(8);
  await page.getByRole('button', { name: new RegExp(`^Agendar em Segunda \\d{2}/\\d{2}, ${nine}$`) }).click();
  const dialog = page.getByRole('dialog', { name: 'Nova tarefa' });
  await expect(dialog.getByLabel('Dia', { exact: true })).toHaveValue('0');
  await expect(dialog.getByLabel('Horário', { exact: true })).toHaveValue('8');

  await dialog.getByLabel('Título', { exact: true }).fill('Estudar');
  await dialog.getByRole('button', { name: 'Salvar' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('tabpanel').getByRole('button', { name: `${nine} Estudar` })).toBeVisible();
});

test('o menu lateral abre por cima da agenda, com alvos de toque de 44 px, e troca de quadro', async ({ page, request }) => {
  const created = await request.post('/api/boards', { headers: clientHeaders(), data: { name: 'Casa' } });
  expect(created.status()).toBe(201);
  await page.goto('/');
  await expect(boardTitle(page)).toHaveText('Meu quadro');
  await expect(sidebar(page)).toBeHidden();

  // O fundo escuro fecha o menu (o toque fora do painel, que tem no máximo 300 px).
  await openMenu(page);
  await page.getByTestId('sidebar-backdrop').click({ position: { x: 380, y: 400 } });
  await expect(sidebar(page)).toBeHidden();

  const menu = await openMenu(page);
  for (const target of [boardButton(page, 'Casa'), menu.getByRole('button', { name: 'Minha conta' })]) {
    expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
  await boardButton(page, 'Casa').click();
  await expect(sidebar(page)).toBeHidden();
  await expect(boardTitle(page)).toHaveText('Casa');
  await expect(page.getByRole('group', { name: 'Visualização' })).toBeVisible();
});

test('tempo real: a tarefa que a outra pessoa cria no grupo aparece na agenda sem recarregar', async ({
  page,
  request,
  browser,
  account,
}, testInfo) => {
  if (!account) throw new Error('sem conta');
  // A Bia (noutro navegador) é dona do grupo e mexe pela API; quem está no celular só olha.
  const bia = await openAs(browser, testInfo, 'b', { username: 'bia', displayName: 'Bia' });
  try {
    const group = await createSharedGroup(bia.context.request, request, account.handle, 'Casa E2E');
    const realtime = watchRealtime(page);
    await page.goto('/');
    await openMenu(page);
    await boardButton(page, 'Casa E2E').click();
    await expect(boardTitle(page)).toHaveText('Casa E2E');
    // Semana: a tarefa aparece qualquer que seja o dia de hoje.
    await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Semana' }).click();
    await expect.poll(() => realtime.readies(group)).toBe(1);

    await createTask(bia.context.request, { title: 'Feira', position: { kind: 'cell', day: 0, slot: 4 } }, group);
    await expect(page.getByRole('button', { name: `${slotLabel(4)} Feira` })).toBeVisible();
    await createTask(bia.context.request, { title: 'Sem hora' }, group);
    await expect(page.getByRole('region', { name: 'Sem horário (1)' }).getByRole('button', { name: 'Sem hora' })).toBeVisible();
    expect(realtime.readies(group)).toBe(1);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});

/** A Bia num computador (largura de desktop, com mouse), noutro navegador. */
async function biaOnDesktop(browser: Browser, testInfo: TestInfo) {
  const project = testInfo.project.use;
  const context = await browser.newContext({
    baseURL: project.baseURL ?? BASE_URL,
    locale: project.locale,
    timezoneId: project.timezoneId,
    viewport: { width: 1440, height: 900 },
  });
  const account = await signIn(context.request, accountEmail(testInfo, 'b'), { username: 'bia', displayName: 'Bia' });
  const page = await context.newPage();
  return { context, account, page, consoleErrors: collectConsoleErrors(page) };
}

/** Tudo o que a página manda e recebe pelo socket. Registre antes do `goto`. */
function watchSocket(page: Page) {
  const sent: Array<{ t?: unknown; cursors?: unknown }> = [];
  const received: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('framesent', ({ payload }) => {
      if (typeof payload === 'string') sent.push(JSON.parse(payload) as { t?: unknown; cursors?: unknown });
    });
    socket.on('framereceived', ({ payload }) => {
      const event = parseRealtimeFrame(payload);
      if (event) received.push(event.t);
    });
  });
  return { sent, received };
}

async function openGroup(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await openMenu(page);
  await boardButton(page, name).click();
  await expect(boardTitle(page)).toHaveText(name);
}

test('presença no celular: só as bolinhas, e o celular não manda ponteiro nem arraste', async ({
  page,
  request,
  account,
  browser,
}, testInfo) => {
  if (!account) throw new Error('sem conta');
  // A Bia está no computador, com o ponteiro sobre o quadro.
  const bia = await biaOnDesktop(browser, testInfo);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, 'Casa E2E');
    const socket = watchSocket(page);
    await openGroup(bia.page, 'Casa E2E');
    await openGroup(page, 'Casa E2E');
    await expect(page.getByRole('list', { name: 'Também neste quadro: Bia' })).toBeVisible();
    await expect(bia.page.getByRole('list', { name: 'Também neste quadro: Teste E2E' })).toBeVisible();

    // A Bia mexe o ponteiro no quadro; quem está no celular mexe na agenda.
    const cell = await boardCell(bia.page, 2, 4).boundingBox();
    if (!cell) throw new Error('célula sem caixa');
    await bia.page.mouse.move(cell.x + 5, cell.y + 5);
    await bia.page.mouse.move(cell.x + cell.width / 2, cell.y + cell.height / 2, { steps: 5 });
    await page.mouse.move(100, 400, { steps: 5 });

    // Ponto de sincronia: uma tarefa criada depois chega ao celular pelo mesmo socket.
    await createTask(bia.context.request, { title: 'Depois do ponteiro' }, group);
    await page.getByRole('group', { name: 'Visualização' }).getByRole('button', { name: 'Semana' }).click();
    await expect(page.getByRole('region', { name: 'Sem horário (1)' }).getByRole('button', { name: 'Depois do ponteiro' })).toBeVisible();

    // O celular não desenha ponteiro nem fantasma, não recebe `presence` e só mandou `sub` sem `cursors`.
    await expect(page.locator('.presence-layer')).toHaveCount(0);
    await expect(page.locator('.peer-cursor')).toHaveCount(0);
    expect(socket.received).toContain('online');
    expect(socket.received).not.toContain('presence');
    expect(socket.sent.length).toBeGreaterThan(0);
    expect(socket.sent.every((message) => message.t === 'sub' && message.cursors === false)).toBe(true);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});

test('celular deitado: o quadro aparece, mas sem mouse nada da presença sai (R1 da revisão)', async ({
  page,
  request,
  account,
  browser,
}, testInfo) => {
  if (!account) throw new Error('sem conta');
  // Deitado, o Pixel 7 passa de 768 px e ganha o layout do quadro, mas continua sem mouse.
  await page.setViewportSize({ width: 915, height: 412 });
  const bia = await biaOnDesktop(browser, testInfo);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, 'Casa E2E');
    await createTask(request, { title: 'Feira', position: { kind: 'cell', day: 0, slot: 0 } }, group);
    const socket = watchSocket(page);
    await openGroup(bia.page, 'Casa E2E');
    await openGroup(page, 'Casa E2E');
    await expect(page.getByRole('list', { name: 'Também neste quadro: Bia' })).toBeVisible();
    await expect(bia.page.getByRole('list', { name: 'Também neste quadro: Teste E2E' })).toBeVisible();

    // O quadro está lá (tela larga), sem a camada da presença.
    await expect(page.getByRole('region', { name: 'Quadro da semana' })).toBeVisible();
    await expect(page.locator('.presence-layer')).toHaveCount(0);

    // Arrasta a tarefa para terça 05:30: a mudança chega à Bia, sem ponteiro nem fantasma no caminho.
    await dragTo(page, taskCard(boardCell(page, 0, 0), 'Feira'), boardCell(page, 1, 1));
    await expect(taskCard(boardCell(bia.page, 1, 1), 'Feira')).toBeVisible();
    await expect(bia.page.locator('.peer-cursor')).toHaveCount(0);
    await expect(bia.page.locator('.peer-ghost')).toHaveCount(0);
    expect(socket.sent.length).toBeGreaterThan(0);
    expect(socket.sent.every((message) => message.t === 'sub' && message.cursors === false)).toBe(true);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});
