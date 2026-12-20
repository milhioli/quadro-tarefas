import type { BoardSummary, MeUser } from '@quadro/shared';
import { useId, useState } from 'react';
import { useInvites } from '../../api/account';
import { GroupModal } from './GroupModal';
import { InvitesModal } from './InvitesModal';
import { NewGroupModal } from './NewGroupModal';

export interface BoardPickerProps {
  user: MeUser;
  boards: readonly BoardSummary[];
  boardId: number;
  onChoose: (boardId: number) => void;
}

export function boardLabel(board: BoardSummary): string {
  return board.kind === 'personal' ? 'Meu quadro' : board.name;
}

type PickerModal = 'none' | 'new' | 'group' | 'invites';

/**
 * Seção "Quadros" do menu lateral: um botão por quadro (o aberto com
 * `aria-current`), criar grupo, as pessoas do grupo aberto e os convites recebidos.
 */
export function BoardPicker({ user, boards, boardId, onChoose }: BoardPickerProps) {
  const [modal, setModal] = useState<PickerModal>('none');
  const invites = useInvites();
  const headingId = useId();
  const current = boards.find((board) => board.id === boardId);
  const pending = invites.data?.length ?? 0;

  return (
    <nav className="board-picker" aria-labelledby={headingId}>
      <h2 id={headingId} className="sidebar__heading">
        Quadros
      </h2>
      <ul className="board-picker__list">
        {boards.map((board) => (
          <li key={board.id}>
            <button
              type="button"
              className="board-picker__board"
              aria-current={board.id === boardId ? 'true' : undefined}
              onClick={() => onChoose(board.id)}
            >
              {boardLabel(board)}
            </button>
          </li>
        ))}
      </ul>
      <div className="board-picker__actions">
        {current?.kind === 'group' ? (
          <button type="button" className="sidebar__link" onClick={() => setModal('group')}>
            Pessoas do grupo
          </button>
        ) : null}
        <button type="button" className="sidebar__link" onClick={() => setModal('new')}>
          Novo grupo
        </button>
        {pending > 0 ? (
          <button type="button" className="sidebar__link" onClick={() => setModal('invites')}>
            {`Convites (${pending})`}
          </button>
        ) : null}
      </div>

      {modal === 'new' ? (
        <NewGroupModal
          onClose={() => setModal('none')}
          onCreated={(board) => {
            setModal('none');
            onChoose(board.id);
          }}
        />
      ) : null}
      {modal === 'group' && current ? (
        <GroupModal
          board={current}
          user={user}
          onClose={() => setModal('none')}
          onLeft={() => {
            setModal('none');
            onChoose(user.personalBoardId);
          }}
        />
      ) : null}
      {modal === 'invites' ? (
        <InvitesModal
          onClose={() => setModal('none')}
          onAccepted={(board) => {
            setModal('none');
            onChoose(board.id);
          }}
        />
      ) : null}
    </nav>
  );
}
