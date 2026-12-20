import type { DeletedAccount } from '../repositories/accountRepository';
import { hashSessionToken } from '../repositories/sessionRepository';
import type { BoardHub } from './boardHub';

/**
 * O que as rotas e a retenção avisam ao tempo real (Fase 3a: B4 e R8 da
 * revisão). Sempre depois do commit.
 *
 * Uma falha aqui não desfaz nada nem muda a resposta HTTP: cada ação roda
 * isolada, e o erro vai para o log só como `{ws: 'notify', kind}`.
 */
export interface RealtimeNotifier {
  /** A lista de membros, o nome ou o dono dos quadros mudou: `members.changed` para quem está neles. */
  membersChanged(boardIds: Iterable<number>): void;
  /** A pessoa saiu ou foi removida: as conexões dela no quadro fecham com 4003, e os outros recebem `members.changed`. */
  memberRemoved(boardId: number, userId: number): void;
  /** O quadro foi apagado: quem estava nele fecha com 4004. */
  boardDeleted(boardId: number): void;
  /**
   * A sessão acabou (logout ou login por cima): as conexões dela fecham com
   * 4001, inclusive as que não assinaram nada. Recebe o token cru e só usa o hash.
   */
  sessionEnded(token: string): void;
  /** A conta foi desativada: todas as conexões dela fecham com 4001. */
  userDisabled(userId: number): void;
  /**
   * A conta foi apagada: 4001 para as conexões dela, 4004 nos grupos apagados
   * e `members.changed` nos que continuam.
   */
  accountDeleted(userId: number, result: DeletedAccount): void;
}

export interface NotifierLog {
  warn(entry: { ws: 'notify'; kind: string }): void;
}

export function createRealtimeNotifier(hub: BoardHub, log: NotifierLog): RealtimeNotifier {
  function safely(action: () => void): void {
    try {
      action();
    } catch (error) {
      log.warn({ ws: 'notify', kind: error instanceof Error ? error.name : typeof error });
    }
  }

  function membersChanged(boardIds: Iterable<number>): void {
    for (const boardId of new Set(boardIds)) {
      safely(() => hub.publish(boardId, { t: 'members.changed', boardId }));
    }
  }

  return {
    membersChanged,

    memberRemoved(boardId, userId) {
      // Primeiro a expulsão: quem saiu não recebe o aviso dos que ficaram.
      safely(() => hub.evict(boardId, userId));
      membersChanged([boardId]);
    },

    boardDeleted(boardId) {
      safely(() => hub.evictBoard(boardId));
    },

    sessionEnded(token) {
      safely(() => hub.evictSession(hashSessionToken(token)));
    },

    userDisabled(userId) {
      safely(() => hub.evictUser(userId));
    },

    accountDeleted(userId, result) {
      safely(() => hub.evictUser(userId));
      for (const boardId of result.deleted) safely(() => hub.evictBoard(boardId));
      membersChanged(result.membersChanged);
    },
  };
}
