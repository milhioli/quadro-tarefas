import {
  boardButton,
  boardTitle,
  clientHeaders,
  createSharedGroup,
  createTask,
  expect,
  openAs,
  openMenu,
  sidebar,
  slotLabel,
  test,
  watchRealtime,
} from './fixtures';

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
