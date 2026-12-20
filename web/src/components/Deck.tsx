import { useDroppable } from '@dnd-kit/core';
import type { Task } from '@quadro/shared';
import { useEffect, useId, useRef } from 'react';
import { DECK_DROP_ID } from '../lib/dnd';
import { CollapseIcon, InboxIcon } from './icons';
import { TaskCard } from './TaskCard';

export interface DeckProps {
  /** Tarefas do deck, já na ordem do deck. */
  tasks: readonly Task[];
  onOpenTask: (id: number) => void;
  /** Recolhido: o deck vira um ícone de caixa de entrada à esquerda do quadro. */
  collapsed?: boolean;
  /** Sem isto, o deck não oferece o botão de recolher. */
  onCollapsedChange?: (collapsed: boolean) => void;
}

/** Nome do botão do deck recolhido: abre o deck e diz quantas tarefas há nele. */
export function showDeckLabel(count: number): string {
  return `Mostrar tarefas (${count})`;
}

/**
 * Coluna da esquerda: tarefas fora do quadro. Toda a área aceita soltar.
 * Recolhido, sobra uma faixa estreita com o ícone, e ela continua sendo o
 * destino "deck" do arraste: soltar ali devolve a tarefa ao deck.
 */
export function Deck({ tasks, onOpenTask, collapsed = false, onCollapsedChange }: DeckProps) {
  const { setNodeRef, isOver } = useDroppable({ id: DECK_DROP_ID });
  const headingId = useId();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const toggledHere = useRef(false);

  // O botão de recolher e o de abrir trocam de lugar: o foco segue para o que apareceu.
  useEffect(() => {
    if (!toggledHere.current) return;
    toggledHere.current = false;
    toggleRef.current?.focus();
  }, [collapsed]);

  function toggle(next: boolean): void {
    toggledHere.current = true;
    onCollapsedChange?.(next);
  }

  if (collapsed) {
    return (
      <div ref={setNodeRef} className={isOver ? 'deck-collapsed is-over' : 'deck-collapsed'}>
        <button
          ref={toggleRef}
          type="button"
          className="deck-toggle"
          aria-label={showDeckLabel(tasks.length)}
          aria-expanded="false"
          onClick={() => toggle(false)}
        >
          <InboxIcon />
          {tasks.length > 0 ? (
            <span className="deck-toggle__count" aria-hidden="true">
              {tasks.length}
            </span>
          ) : null}
        </button>
      </div>
    );
  }

  return (
    <section ref={setNodeRef} className={isOver ? 'deck is-over' : 'deck'} aria-labelledby={headingId}>
      <div className="deck__header">
        <h2 id={headingId} className="panel-title">{`Tarefas (${tasks.length})`}</h2>
        {onCollapsedChange ? (
          <button
            ref={toggleRef}
            type="button"
            className="icon-button deck__collapse"
            aria-label="Recolher tarefas"
            aria-expanded="true"
            onClick={() => toggle(true)}
          >
            <CollapseIcon />
          </button>
        ) : null}
      </div>
      {tasks.length === 0 ? (
        <p className="deck__empty">
          Nenhuma tarefa no deck. Crie uma em “Nova tarefa” ou arraste uma do quadro para cá.
        </p>
      ) : (
        <ul className="deck__list">
          {tasks.map((task) => (
            <li key={task.id} className="deck__item">
              <TaskCard task={task} onOpen={onOpenTask} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
