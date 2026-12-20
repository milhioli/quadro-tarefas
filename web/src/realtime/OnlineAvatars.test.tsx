import type { Member } from '@quadro/shared';
import { act, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FAKE_USER, createFakeApi } from '../test/fakeApi';
import { renderWithProviders } from '../test/render';
import { OnlineAvatars } from './OnlineAvatars';
import { createPresenceStore } from './presence';

const member = (userId: number, handle: string, displayName: string): Member => ({
  userId,
  handle,
  displayName,
  role: 'editor',
  status: 'active',
});

function setup(members: Member[]) {
  const api = createFakeApi();
  api.setMembers(1, [member(FAKE_USER.id, FAKE_USER.handle, FAKE_USER.displayName), ...members]);
  const presence = createPresenceStore(() => FAKE_USER.id);
  const rendered = renderWithProviders(<OnlineAvatars boardId={1} presence={presence} />, { api });
  return { ...rendered, presence };
}

describe('OnlineAvatars', () => {
  it('sem outra pessoa no quadro, não desenha nada', () => {
    const { presence, container } = setup([member(4, 'bia_02', 'Bia')]);
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [FAKE_USER.id] }));
    expect(container).toBeEmptyDOMElement();
  });

  it('uma bolinha por pessoa, com a inicial, a cor e o nome e o handle ao passar o mouse', async () => {
    const { presence } = setup([member(4, 'bia_02', 'Bia'), member(7, 'joao_07', 'João')]);
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [FAKE_USER.id, 7, 4] }));
    const list = await screen.findByRole('list', { name: 'Também neste quadro: Bia, João' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['B', 'J']);
    // O nome vai isolado (U+2068 e U+2069): um nome da direita para a esquerda não embaralha o handle.
    expect(items[0]).toHaveAttribute('title', '\u2068Bia\u2069 (bia_02)');
    expect(items[0]).toHaveClass('online-avatar', 'person-color--2');
    expect(items[1]).toHaveClass('person-color--7');
    // Nenhum estilo inline: a cor vai por classe (CSP estrita).
    expect(list.querySelector('[style]')).toBeNull();
  });

  it('dois com o mesmo nome de exibição: o handle vai junto no nome da lista', async () => {
    const { presence } = setup([member(4, 'bia_02', 'Bia'), member(9, 'bia_05', 'BIA'), member(7, 'joao_07', 'João')]);
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [4, 7, 9] }));
    expect(
      await screen.findByRole('list', { name: 'Também neste quadro: Bia (bia_02), João, BIA (bia_05)' }),
    ).toBeInTheDocument();
  });

  it('a inicial de um nome que começa com emoji é o emoji inteiro', async () => {
    const { presence } = setup([member(4, 'bia_02', '🦊 Bia')]);
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [4] }));
    const list = await screen.findByRole('list', { name: 'Também neste quadro: 🦊 Bia' });
    expect(within(list).getByRole('listitem').textContent).toBe('🦊');
  });

  it('quem sai some, e quem ainda não tem nome na lista não aparece', async () => {
    const { presence } = setup([member(4, 'bia_02', 'Bia')]);
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [4, 99] }));
    expect(await screen.findByRole('list', { name: 'Também neste quadro: Bia' })).toBeInTheDocument();
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [] }));
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('o reset (conexão fora do ar) tira todas as bolinhas', async () => {
    const { presence } = setup([member(4, 'bia_02', 'Bia')]);
    act(() => presence.apply({ t: 'online', boardId: 1, userIds: [4] }));
    await screen.findByRole('list');
    act(() => presence.reset());
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});
