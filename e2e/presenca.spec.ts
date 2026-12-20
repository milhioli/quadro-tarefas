import type { Locator, Page } from '@playwright/test';
import {
  boardButton,
  boardCell,
  boardTitle,
  clientHeaders,
  createSharedGroup,
  createTask,
  expect,
  openAs,
  openMenu,
  taskCard,
  test,
} from './fixtures';

// Presença (Fase 3b.1): quem mais está com o grupo aberto aparece em bolinhas
// no cabeçalho e, no desktop, o ponteiro e o fantasma do arraste da outra
// pessoa aparecem sobre o quadro. Quem cria o grupo é a conta da fixture
// ("Teste E2E"); a Bia entra noutro navegador. O celular fica no mobile.spec.ts.

const BIA = { username: 'bia', displayName: 'Bia' };
const ME = 'Teste E2E';
const GROUP = 'Casa E2E';

async function openGroup(page: Page): Promise<void> {
  await page.goto('/');
  await openMenu(page);
  await boardButton(page, GROUP).click();
  await expect(boardTitle(page)).toHaveText(GROUP);
}

/** As bolinhas do cabeçalho: "Também neste quadro: Bia". */
function onlineList(page: Page): Locator {
  return page.getByRole('list', { name: /^Também neste quadro:/ });
}

/** O ponteiro de outra pessoa sobre o quadro (a camada é decorativa: aria-hidden). */
function peerCursor(page: Page, name: string): Locator {
  return page.locator('.peer-cursor').filter({ hasText: name });
}

/** O fantasma da tarefa que outra pessoa arrasta. */
function peerGhost(page: Page, title: string): Locator {
  return page.locator('.peer-ghost').filter({ hasText: title });
}

async function boxOf(locator: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Elemento sem caixa visível');
  return box;
}

async function centerOf(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await boxOf(locator);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Distância (px) entre o canto de um elemento e um ponto; `null` enquanto ele não tem caixa. */
async function distanceTo(locator: Locator, point: { x: number; y: number }): Promise<number | null> {
  const box = await locator.boundingBox();
  return box ? Math.hypot(box.x - point.x, box.y - point.y) : null;
}

test('as bolinhas mostram quem está no grupo, o ponteiro anda com o nome e some quando a pessoa sai', { tag: '@producao' }, async ({
  page,
  request,
  browser,
}, testInfo) => {
  const bia = await openAs(browser, testInfo, 'b', BIA);
  try {
    await createSharedGroup(request, bia.context.request, bia.account.handle, GROUP);
    await openGroup(bia.page);
    await openGroup(page);

    // Cada uma vê só a outra, pelo nome de exibição, com o handle no title.
    await expect(onlineList(page)).toHaveAccessibleName(`Também neste quadro: ${BIA.displayName}`);
    await expect(onlineList(page).getByRole('listitem')).toHaveCount(1);
    // O nome vai isolado (U+2068 e U+2069) no title, como o <bdi> faz no texto.
    await expect(onlineList(page).getByRole('listitem')).toHaveAttribute(
      'title',
      `\u2068${BIA.displayName}\u2069 (${bia.account.handle})`,
    );
    await expect(onlineList(bia.page)).toHaveAccessibleName(`Também neste quadro: ${ME}`);

    // O ponteiro de quem criou o grupo aparece para a Bia na mesma célula, com o nome.
    const target = await centerOf(boardCell(page, 1, 6));
    await page.mouse.move(target.x - 20, target.y - 10);
    await page.mouse.move(target.x, target.y, { steps: 5 });
    const cursor = peerCursor(bia.page, ME);
    await expect(cursor).toBeVisible();
    const seen = await centerOf(boardCell(bia.page, 1, 6));
    await expect.poll(() => distanceTo(cursor, seen)).toBeLessThan(4);

    // Fora do quadro, o ponteiro some.
    await page.mouse.move(5, 5, { steps: 5 });
    await expect(cursor).toHaveCount(0);

    // A Bia fecha a página: a bolinha dela some.
    await bia.page.close();
    await expect(onlineList(page)).toHaveCount(0);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});

test('enquanto uma pessoa arrasta, a outra vê o fantasma no destino; ao soltar, vê a tarefa no lugar', { tag: '@producao' }, async ({
  page,
  request,
  browser,
}, testInfo) => {
  const bia = await openAs(browser, testInfo, 'b', BIA);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, GROUP);
    await createTask(request, { title: 'Feira', span: 2, position: { kind: 'cell', day: 0, slot: 4 } }, group);
    await openGroup(bia.page);
    await openGroup(page);
    // Sem ninguém online, o arraste não é enviado: espera a Bia aparecer.
    await expect(onlineList(page)).toHaveAccessibleName(`Também neste quadro: ${BIA.displayName}`);

    // Arraste real, sem soltar: segunda 07:00 → quarta 10:00.
    const from = await centerOf(taskCard(boardCell(page, 0, 4), 'Feira'));
    const to = await centerOf(boardCell(page, 2, 10));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y + 12, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 15 });

    // A Bia vê o fantasma na célula de destino, com a altura das duas faixas e o nome de quem arrasta.
    const ghost = peerGhost(bia.page, 'Feira');
    await expect(ghost).toBeVisible();
    await expect(ghost).toContainText(ME);
    const cell = await boxOf(boardCell(bia.page, 2, 10));
    await expect.poll(() => distanceTo(ghost, cell)).toBeLessThan(2);
    const ghostBox = await boxOf(ghost);
    expect(Math.abs(ghostBox.height - 2 * cell.height)).toBeLessThan(2);
    // A tarefa ainda não mudou de lugar para a Bia.
    await expect(taskCard(boardCell(bia.page, 0, 4), 'Feira')).toBeVisible();

    // Soltou: a tarefa chega pelo tempo real e o fantasma some.
    await page.mouse.up();
    await expect(taskCard(boardCell(bia.page, 2, 10), 'Feira')).toBeVisible();
    await expect(peerGhost(bia.page, 'Feira')).toHaveCount(0);
    await expect(bia.page.locator('.peer-ghost')).toHaveCount(0);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});

test('removida do grupo, a pessoa não vê mais a bolinha nem o ponteiro de quem ficou', async ({
  page,
  request,
  browser,
}, testInfo) => {
  const bia = await openAs(browser, testInfo, 'b', BIA);
  try {
    const group = await createSharedGroup(request, bia.context.request, bia.account.handle, GROUP);
    await openGroup(bia.page);
    await openGroup(page);
    await expect(onlineList(bia.page)).toHaveAccessibleName(`Também neste quadro: ${ME}`);
    await expect(onlineList(page)).toHaveAccessibleName(`Também neste quadro: ${BIA.displayName}`);
    const target = await centerOf(boardCell(page, 3, 8));
    await page.mouse.move(target.x - 20, target.y - 10);
    await page.mouse.move(target.x, target.y, { steps: 5 });
    await expect(peerCursor(bia.page, ME)).toBeVisible();

    const removed = await request.delete(`/api/boards/${group}/members/${bia.account.userId}`, { headers: clientHeaders() });
    expect(removed.status()).toBe(204);

    await expect(boardTitle(bia.page)).toHaveText('Meu quadro');
    await expect(onlineList(bia.page)).toHaveCount(0);
    await expect(bia.page.locator('.peer-cursor')).toHaveCount(0);
    // Quem ficou também deixa de ver a Bia.
    await expect(onlineList(page)).toHaveCount(0);
    expect(bia.consoleErrors, 'erros no console do navegador da Bia').toEqual([]);
  } finally {
    await bia.context.close();
  }
});
