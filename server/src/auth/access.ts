import type { MemberRole } from '@quadro/shared';
import { forbidden, notFound } from '../http/errors';
import type { BoardRepository, MembershipRecord } from '../repositories/boardRepository';

export const BOARD_NOT_FOUND = 'Quadro não encontrado';

/** A regra "membro ativo", sem lançar: a varredura do tempo real usa a mesma do `requireMember`. */
export function isActiveMember(membership: MembershipRecord | null | undefined): membership is MembershipRecord {
  return membership?.status === 'active';
}

/**
 * A única checagem de acesso a um quadro.
 * - Quem não é membro ATIVO recebe 404, o mesmo de "não existe": não dá para
 *   descobrir quais quadros existem.
 * - `minRole: 'owner'` exige o dono; um editor recebe 403 (ele já sabe que o quadro existe).
 */
export function requireMember(
  boards: BoardRepository,
  boardId: number,
  userId: number,
  minRole: MemberRole = 'editor',
): MembershipRecord {
  const membership = boards.membership(boardId, userId);
  if (!isActiveMember(membership)) throw notFound(BOARD_NOT_FOUND);
  if (minRole === 'owner' && membership.role !== 'owner') throw forbidden();
  return membership;
}
