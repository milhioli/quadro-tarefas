import { useSyncExternalStore } from 'react';
import { initialOf, personColorClass, personTitle, sameNameIds, usePeople } from './people';
import type { PresenceStore } from './presence';

export interface OnlineAvatarsProps {
  boardId: number;
  presence: PresenceStore;
}

/**
 * Quem mais está com o quadro aberto agora (Fase 3b.1): uma bolinha por
 * pessoa, com a inicial do nome de exibição e a cor dela, no cabeçalho (no
 * desktop e no celular). Só as outras pessoas; sem ninguém, não desenha nada.
 *
 * Lê o store da presença sozinho: quem entra ou sai redesenha só as bolinhas.
 */
export function OnlineAvatars({ boardId, presence }: OnlineAvatarsProps) {
  const online = useSyncExternalStore(presence.subscribe, presence.getOnline, presence.getOnline);
  const people = usePeople(boardId, online);
  const shown = online.flatMap((userId) => {
    const person = people.get(userId);
    return person ? [person] : [];
  });
  if (shown.length === 0) return null;
  // Dois com o mesmo nome: o handle vai junto, para não confundir.
  const repeated = sameNameIds(shown);
  const names = shown.map((p) => (repeated.has(p.userId) ? `${p.displayName} (${p.handle})` : p.displayName));

  return (
    <ul className="online-avatars" aria-label={`Também neste quadro: ${names.join(', ')}`}>
      {shown.map((person) => (
        <li key={person.userId} className={`online-avatar ${personColorClass(person.handle)}`} title={personTitle(person)}>
          <span aria-hidden="true">{initialOf(person.displayName)}</span>
        </li>
      ))}
    </ul>
  );
}
