import { parseHandle, type Member } from '@quadro/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { useMembers } from '../api/account';
import { membersKey } from '../api/queries';

/** Quantas cores a paleta das pessoas tem (`person-color--0` a `--7` no app.css). */
export const PERSON_COLOR_COUNT = 8;

/**
 * A classe da cor da pessoa. Sai do número do handle, que é único por conta:
 * a mesma pessoa tem a mesma cor em todo lugar, e nada vem do outro cliente.
 */
export function personColorClass(handle: string): string {
  const seq = parseHandle(handle)?.seq ?? 0;
  return `person-color--${seq % PERSON_COLOR_COUNT}`;
}

/** A inicial do nome de exibição, em maiúscula. Um emoji conta como um caractere só (O6 da revisão). */
export function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? '?' : first.toLocaleUpperCase('pt-BR');
}

function nameKey(name: string): string {
  return name.normalize('NFC').trim().toLocaleLowerCase('pt-BR');
}

/**
 * Quem tem o mesmo nome de exibição que outra pessoa da lista. O nome não é
 * único: nesses casos o handle vai junto, para uma pessoa não se passar pela
 * outra no ponteiro e no fantasma (O6 da revisão do código).
 */
export function sameNameIds(people: readonly Member[]): ReadonlySet<number> {
  const count = new Map<string, number>();
  for (const person of people) count.set(nameKey(person.displayName), (count.get(nameKey(person.displayName)) ?? 0) + 1);
  return new Set(people.filter((person) => (count.get(nameKey(person.displayName)) ?? 0) > 1).map((p) => p.userId));
}

/**
 * O nome e o handle num atributo (`title`). O nome vai isolado (U+2068 e
 * U+2069, o `<bdi>` de um atributo): um nome da direita para a esquerda não
 * embaralha o handle.
 */
export function personTitle(person: Member): string {
  return `\u2068${person.displayName}\u2069 (${person.handle})`;
}

/**
 * Os membros do quadro, para dar nome e cor a quem está online. O socket só
 * leva o `userId`: o nome vem da lista de membros, atrás do `requireMember`.
 *
 * Só busca a lista quando há alguém online. Um id que ainda não está nela
 * (alguém que acabou de entrar no grupo) faz a lista ser buscada de novo, uma
 * vez por id; até lá, a pessoa não aparece.
 */
export function usePeople(boardId: number, ids: readonly number[]): ReadonlyMap<number, Member> {
  const queryClient = useQueryClient();
  const members = useMembers(boardId, { enabled: ids.length > 0 });
  const data = members.data;
  const byId = useMemo(() => new Map((data ?? []).map((member) => [member.userId, member])), [data]);
  const asked = useRef(new Set<number>());
  const ready = members.isSuccess && !members.isFetching;

  useEffect(() => {
    if (!ready) return;
    const missing = ids.filter((id) => !byId.has(id) && !asked.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) asked.current.add(id);
    // Sem cancelar uma busca em andamento: as duas camadas que usam isto pedem juntas.
    void queryClient.invalidateQueries({ queryKey: membersKey(boardId) }, { cancelRefetch: false });
  }, [boardId, byId, ids, queryClient, ready]);

  return byId;
}
