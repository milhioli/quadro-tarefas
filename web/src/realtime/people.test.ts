import type { Member } from '@quadro/shared';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFakeApi } from '../test/fakeApi';
import { createTestQueryClient, createWrapper } from '../test/render';
import { PERSON_COLOR_COUNT, initialOf, personColorClass, personTitle, sameNameIds, usePeople } from './people';

const member = (userId: number, handle: string, displayName: string): Member => ({
  userId,
  handle,
  displayName,
  role: 'editor',
  status: 'active',
});

describe('personColorClass', () => {
  it('a cor sai do número do handle, numa paleta de 8', () => {
    expect(PERSON_COLOR_COUNT).toBe(8);
    expect(personColorClass('bia_02')).toBe('person-color--2');
    expect(personColorClass('joao_10')).toBe('person-color--2');
    expect(personColorClass('ana_07')).toBe('person-color--7');
    expect(personColorClass('admin_00')).toBe('person-color--0');
  });

  it('handle fora do formato cai na primeira cor', () => {
    expect(personColorClass('sem-numero')).toBe('person-color--0');
  });
});

describe('initialOf', () => {
  it('a primeira letra, em maiúscula, sem os espaços da frente', () => {
    expect(initialOf('bia')).toBe('B');
    expect(initialOf('  élcio')).toBe('É');
  });

  it('um emoji conta como um caractere só', () => {
    expect(initialOf('🦊 Raposa')).toBe('🦊');
  });

  it('nome vazio vira "?"', () => {
    expect(initialOf('   ')).toBe('?');
  });
});

describe('sameNameIds', () => {
  it('marca quem tem o nome de outra pessoa da lista, sem diferenciar maiúsculas nem espaços nas pontas', () => {
    const people = [
      member(4, 'bia_02', 'Bia'),
      member(9, 'bia_05', ' BIA '),
      member(7, 'joao_07', 'João'),
      member(8, 'joao_08', 'Joana'),
    ];
    expect([...sameNameIds(people)].sort()).toEqual([4, 9]);
    expect(sameNameIds([member(4, 'bia_02', 'Bia')]).size).toBe(0);
    expect(sameNameIds([]).size).toBe(0);
  });
});

describe('personTitle', () => {
  it('o nome isolado (U+2068 e U+2069) e o handle entre parênteses', () => {
    expect(personTitle(member(4, 'bia_02', 'Bia'))).toBe('\u2068Bia\u2069 (bia_02)');
    // Um nome da direita para a esquerda fica preso no isolamento.
    expect(personTitle(member(5, 'dana_05', 'دانا'))).toBe('\u2068دانا\u2069 (dana_05)');
  });
});

describe('usePeople', () => {
  function setup(members: Member[]) {
    const api = createFakeApi();
    api.setMembers(1, members);
    const queryClient = createTestQueryClient();
    const wrapper = createWrapper(api, queryClient, 1);
    const listCalls = () => api.calls.filter((c) => c.method === 'listMembers').length;
    return { api, queryClient, wrapper, listCalls };
  }

  it('sem ninguém online, não busca a lista de membros', async () => {
    const { wrapper, listCalls } = setup([member(4, 'bia_02', 'Bia')]);
    const { result } = renderHook(() => usePeople(1, []), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.size).toBe(0);
    expect(listCalls()).toBe(0);
  });

  it('com alguém online, busca a lista e dá nome a cada id', async () => {
    const { wrapper, listCalls } = setup([member(4, 'bia_02', 'Bia')]);
    const { result } = renderHook(() => usePeople(1, [4]), { wrapper });
    await waitFor(() => expect(result.current.get(4)?.displayName).toBe('Bia'));
    expect(listCalls()).toBe(1);
  });

  it('um id que não está na lista faz buscar de novo uma vez só', async () => {
    const { api, wrapper, listCalls } = setup([member(4, 'bia_02', 'Bia')]);
    const { result, rerender } = renderHook(({ online }: { online: number[] }) => usePeople(1, online), {
      wrapper,
      initialProps: { online: [4] },
    });
    await waitFor(() => expect(result.current.get(4)).toBeDefined());
    expect(listCalls()).toBe(1);
    // A pessoa 7 acabou de entrar no grupo e abriu o quadro: a lista em cache
    // ainda não a tem, e a segunda busca já a traz.
    api.setMembers(1, [member(4, 'bia_02', 'Bia'), member(7, 'cris_03', 'Cris')]);
    rerender({ online: [4, 7] });
    expect(result.current.has(7)).toBe(false);
    await waitFor(() => expect(result.current.get(7)?.displayName).toBe('Cris'));
    expect(listCalls()).toBe(2);

    // Um id que nunca aparece na lista não vira busca em laço.
    rerender({ online: [4, 7, 99] });
    await waitFor(() => expect(listCalls()).toBe(3));
    rerender({ online: [4, 7, 99] });
    rerender({ online: [99, 4, 7] });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(listCalls()).toBe(3);
    expect(result.current.has(99)).toBe(false);
  });
});
