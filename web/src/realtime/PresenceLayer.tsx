import { DAY_COUNT, SLOT_COUNT, roundFraction, type CursorPoint, type Member, type Task } from '@quadro/shared';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { PointerIcon } from '../components/icons';
import { TaskCardView } from '../components/TaskCard';
import { personColorClass, sameNameIds, usePeople } from './people';
import { isTouch, type PresenceEmitter, type PresenceStore } from './presence';

export interface PresenceLayerProps {
  boardId: number;
  presence: PresenceStore;
  emitter: PresenceEmitter;
  /** As tarefas do quadro (o cache): o fantasma desenha a tarefa que a outra pessoa arrasta. */
  tasks: readonly Task[];
}

/** O nome de quem está no quadro; com o handle quando outra pessoa online tem o mesmo nome (O6). */
function PeerName({ person, withHandle }: { person: Member; withHandle: boolean }) {
  return (
    <>
      <bdi>{person.displayName}</bdi>
      {withHandle ? (
        <>
          {' '}
          <bdi>{person.handle}</bdi>
        </>
      ) : null}
    </>
  );
}

/** A célula do quadro com aquele dia e horário (a `<td>` leva `data-day` e `data-slot`). */
function findCell(container: Element, day: number, slot: number): HTMLElement | null {
  return container.querySelector<HTMLElement>(`td[data-day="${day}"][data-slot="${slot}"]`);
}

/** Onde o ponteiro está, em célula e posição dentro dela (independe do tamanho da tela). */
export function pointInCell(cell: HTMLElement, clientX: number, clientY: number): CursorPoint | null {
  const day = Number(cell.dataset.day);
  const slot = Number(cell.dataset.slot);
  if (!Number.isInteger(day) || day < 0 || day >= DAY_COUNT) return null;
  if (!Number.isInteger(slot) || slot < 0 || slot >= SLOT_COUNT) return null;
  const rect = cell.getBoundingClientRect();
  const fx = rect.width > 0 ? (clientX - rect.left) / rect.width : 0.5;
  const fy = rect.height > 0 ? (clientY - rect.top) / rect.height : 0.5;
  return { day, slot, fx: roundFraction(fx), fy: roundFraction(fy) };
}

/**
 * A presença desenhada sobre o quadro, só no desktop (Fase 3b.1): o ponteiro
 * das outras pessoas, com o nome, e o fantasma da tarefa que cada uma arrasta,
 * no horário de destino. Também manda o próprio ponteiro, pelo emissor.
 *
 * Fica dentro da área que rola (`.board__scroll`), com origem no canto do
 * conteúdo: a posição acompanha a rolagem sem recalcular. É decorativa
 * (`aria-hidden`) e não pega o ponteiro (`pointer-events: none` no CSS).
 * Tudo por classe e pelo `style` do React (CSSOM), que a CSP permite.
 */
export function PresenceLayer({ boardId, presence, emitter, tasks }: PresenceLayerProps) {
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const online = useSyncExternalStore(presence.subscribe, presence.getOnline, presence.getOnline);
  const peers = useSyncExternalStore(presence.subscribe, presence.getPeers, presence.getPeers);
  const people = usePeople(boardId, online);
  // Mudou o tamanho do quadro (a janela, o deck recolhido): as células mudaram de lugar.
  const [, setResizes] = useState(0);

  useEffect(() => {
    const container = layer?.parentElement;
    if (!container) return undefined;
    const onMove = (event: PointerEvent) => {
      // O toque nunca é transmitido (R1 da revisão do código).
      if (isTouch(event)) return;
      const target = event.target instanceof Element ? event.target : null;
      const cell = target?.closest('td[data-day]');
      emitter.cursor(cell instanceof HTMLElement ? pointInCell(cell, event.clientX, event.clientY) : null);
    };
    const onLeave = () => emitter.cursor(null);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') emitter.cursor(null);
    };
    const onResize = () => setResizes((n) => n + 1);
    container.addEventListener('pointermove', onMove);
    container.addEventListener('pointerleave', onLeave);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('resize', onResize);
    // Recolher o deck muda a largura do quadro sem mudar a janela (O8 da revisão do código).
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
    observer?.observe(container);
    return () => {
      observer?.disconnect();
      container.removeEventListener('pointermove', onMove);
      container.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('resize', onResize);
      emitter.cursor(null);
    };
  }, [layer, emitter]);

  const container = layer?.parentElement ?? null;
  const items: ReactNode[] = [];
  if (layer && container) {
    const origin = layer.getBoundingClientRect();
    const repeated = sameNameIds(online.flatMap((userId) => people.get(userId) ?? []));
    for (const peer of peers) {
      const person: Member | undefined = people.get(peer.userId);
      if (!person) continue;
      const color = personColorClass(person.handle);
      const over = peer.drag?.over ?? null;
      const task = peer.drag ? tasks.find((t) => t.id === peer.drag?.taskId) : undefined;
      const target = over ? findCell(container, over.day, over.slot) : null;
      if (over && task && target) {
        const rect = target.getBoundingClientRect();
        // Cortado no fim da grade (O6): a faixa não passa da última linha.
        const rows = Math.max(1, Math.min(task.span, SLOT_COUNT - over.slot));
        items.push(
          <div
            key={`ghost-${peer.userId}`}
            className={`peer-ghost ${color}`}
            style={{
              transform: `translate(${rect.left - origin.left}px, ${rect.top - origin.top}px)`,
              width: `${rect.width}px`,
              height: `${rows * rect.height}px`,
            }}
          >
            <TaskCardView task={task} compact />
            <span className="peer-ghost__name">
              <PeerName person={person} withHandle={repeated.has(person.userId)} />
            </span>
          </div>,
        );
      }
      const at = peer.cursor;
      const cell = at ? findCell(container, at.day, at.slot) : null;
      if (at && cell) {
        const rect = cell.getBoundingClientRect();
        const x = rect.left - origin.left + at.fx * rect.width;
        const y = rect.top - origin.top + at.fy * rect.height;
        items.push(
          <div
            key={`cursor-${peer.userId}`}
            className={`peer-cursor ${color}`}
            style={{ transform: `translate(${x}px, ${y}px)` }}
          >
            <PointerIcon />
            <span className="peer-cursor__name">
              <PeerName person={person} withHandle={repeated.has(person.userId)} />
            </span>
          </div>,
        );
      }
    }
  }

  return (
    <div ref={setLayer} className="presence-layer" aria-hidden="true">
      {items}
    </div>
  );
}
