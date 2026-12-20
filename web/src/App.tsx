import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type ScreenReaderInstructions,
} from '@dnd-kit/core';
import type { Task } from '@quadro/shared';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { describeError } from './api/client';
import { useBoardId } from './api/BoardContext';
import { useCalendarEvents, useMoveTask, useResetBoard, useResizeTask, useTasks } from './api/queries';
import { Board } from './components/Board';
import { CalendarHeader } from './components/CalendarHeader';
import { ConfirmDialog } from './components/ConfirmDialog';
import { Deck } from './components/Deck';
import { TaskCardView } from './components/TaskCard';
import { TaskModal } from './components/TaskModal';
import { MobileAgenda } from './components/agenda/MobileAgenda';
import { boardColumns, boardLayout, deckTasks } from './lib/board';
import { isoDate } from './lib/calendar';
import { EMPTY_DAY_EVENTS, eventsByDay } from './lib/calendarEvents';
import type { Clock } from './lib/clock';
import {
  POINTER_ACTIVATION,
  describeDropTarget,
  dropToMove,
  keepOverlayUnderPointer,
  parseDropId,
  parseTaskDragId,
} from './lib/dnd';
import { FINE_POINTER_QUERY, useMediaQuery, MOBILE_QUERY } from './lib/useMediaQuery';
import { useToday } from './lib/useToday';
import { ConnectionNotice } from './realtime/ConnectionNotice';
import { OnlineAvatars } from './realtime/OnlineAvatars';
import { PresenceLayer } from './realtime/PresenceLayer';
import { isTouch } from './realtime/presence';
import { useBoardSocket } from './realtime/useBoardSocket';

export const NOTICE_TIMEOUT_MS = 5000;

/** Solta onde o ponteiro está; se ele estiver fora de tudo, usa a maior interseção. */
export const collisionDetection: CollisionDetection = (args) => {
  const underPointer = pointerWithin(args);
  return underPointer.length > 0 ? underPointer : rectIntersection(args);
};

export const announcements: Announcements = {
  onDragStart: () => 'Tarefa selecionada para mover.',
  onDragOver: ({ over }) => (over ? `Sobre ${describeDropTarget(over.id)}.` : 'Fora de uma área de destino.'),
  onDragEnd: ({ over }) =>
    over ? `Tarefa solta em ${describeDropTarget(over.id)}.` : 'Tarefa solta fora do quadro. Nada mudou.',
  onDragCancel: () => 'Movimento cancelado. Nada mudou.',
};

export const screenReaderInstructions: ScreenReaderInstructions = {
  draggable:
    'Pressione Enter ou Espaço para abrir a tarefa. Com o mouse, arraste para uma célula do quadro ou de volta para o deck.',
};

export function resetNoticeText(moved: number): string {
  if (moved === 0) return 'O quadro já estava vazio.';
  if (moved === 1) return '1 tarefa voltou para o deck.';
  return `${moved} tarefas voltaram para o deck.`;
}

type ModalState =
  | { kind: 'closed' }
  | { kind: 'create'; initialPosition?: { day: number; slot: number } }
  | { kind: 'edit'; task: Task };

interface Notice {
  id: number;
  tone: 'info' | 'error';
  text: string;
}

export interface AppProps {
  clock: Clock;
  /** Começo do cabeçalho (botão do menu e nome do quadro aberto), vindo do Shell. */
  headerLead?: ReactNode;
  /** Rodapé (privacidade e contato), depois da área principal, dentro do layout de altura fixa. */
  footer?: ReactNode;
  /**
   * Deck recolhido. O Shell guarda o estado para ele sobreviver à troca de quadro
   * (há um App por quadro); sem ele, o App guarda o próprio.
   */
  deckCollapsed?: boolean;
  onDeckCollapsedChange?: (collapsed: boolean) => void;
}

export function App({ clock, headerLead, footer, deckCollapsed, onDeckCollapsedChange }: AppProps) {
  const today = useToday(clock);
  // Celular: agenda por toque. Desktop: deck + quadro com arraste.
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const tasksQuery = useTasks();
  // Tempo real: o que outra pessoa faz no quadro chega por aqui, sem recarregar.
  // O status vai só para o aviso: mudar de status não redesenha o App.
  // O desktop com mouse pede, manda e desenha o ponteiro e o arraste. O celular,
  // o tablet e o celular deitado só mostram quem está no quadro (R1 da revisão).
  const finePointer = useMediaQuery(FINE_POINTER_QUERY);
  const drawsPresence = !isMobile && finePointer;
  const boardId = useBoardId();
  const realtime = useBoardSocket(boardId, { cursors: drawsPresence });
  const { emitter } = realtime;
  const moveTask = useMoveTask();
  const resizeTask = useResizeTask();
  const resetBoard = useResetBoard();

  // A edição guarda uma cópia da tarefa: o modal não desmonta no meio da exclusão.
  const [modal, setModal] = useState<ModalState>({ kind: 'closed' });
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<number | null>(null);
  const [ownDeckCollapsed, setOwnDeckCollapsed] = useState(false);
  const isDeckCollapsed = deckCollapsed ?? ownDeckCollapsed;
  const setDeckCollapsed = onDeckCollapsedChange ?? setOwnDeckCollapsed;

  // Só ponteiro: Enter/Espaço no cartão abrem a tarefa.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: POINTER_ACTIVATION }));

  const tasks = tasksQuery.data;
  const columns = useMemo(() => boardColumns(today), [today]);

  // Agenda da Apple da semana mostrada (desligada no servidor = nenhuma bolinha).
  const monday = isoDate(columns[0]?.date ?? today);
  const calendarQuery = useCalendarEvents(monday);
  const calendarData = calendarQuery.data;
  const calendarEvents = useMemo(
    () => (calendarData?.enabled ? eventsByDay(calendarData.events, columns) : EMPTY_DAY_EVENTS),
    [calendarData, columns],
  );
  const calendarError = calendarQuery.isError
    ? describeError(calendarQuery.error, 'Agenda da Apple indisponível')
    : null;
  const deck = useMemo(() => deckTasks(tasks ?? []), [tasks]);
  const layout = useMemo(() => boardLayout(tasks ?? []), [tasks]);
  const activeTask = activeTaskId === null ? undefined : tasks?.find((task) => task.id === activeTaskId);

  const notify = useCallback((tone: Notice['tone'], text: string) => {
    setNotice((previous) => ({ id: (previous?.id ?? 0) + 1, tone, text }));
  }, []);
  const notifyInfo = useCallback((text: string) => notify('info', text), [notify]);
  const notifyError = useCallback((text: string) => notify('error', text), [notify]);

  useEffect(() => {
    if (!notice || notice.tone !== 'info') return undefined;
    const timer = window.setTimeout(() => {
      setNotice((current) => (current?.id === notice.id ? null : current));
    }, NOTICE_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const openTask = useCallback(
    (id: number) => {
      const task = tasks?.find((t) => t.id === id);
      if (task) setModal({ kind: 'edit', task });
    },
    [tasks],
  );
  const closeModal = useCallback(() => setModal({ kind: 'closed' }), []);

  function handleDragStart(event: DragStartEvent): void {
    const taskId = parseTaskDragId(event.active.id);
    setActiveTaskId(taskId);
    // Presença: as outras pessoas veem o fantasma da tarefa no destino, antes de soltar.
    // O arraste pelo toque nunca é transmitido.
    if (taskId !== null && !isTouch(event.activatorEvent)) emitter.drag({ taskId, over: null });
  }

  function handleDragOver(event: DragOverEvent): void {
    const taskId = parseTaskDragId(event.active.id);
    if (taskId === null || isTouch(event.activatorEvent)) return;
    const target = parseDropId(event.over?.id);
    // Fora de uma célula (o deck, fora de tudo): sem fantasma no quadro.
    emitter.drag({ taskId, over: target?.kind === 'cell' ? { day: target.day, slot: target.slot } : null });
  }

  function handleDragCancel(): void {
    setActiveTaskId(null);
    emitter.drag(null);
  }

  function handleDragEnd(event: DragEndEvent): void {
    setActiveTaskId(null);
    emitter.drag(null);
    const intent = dropToMove(tasks ?? [], event.active.id, event.over?.id);
    if (!intent) return;
    moveTask.mutate(intent, {
      onError: (error) => notify('error', describeError(error, 'Não foi possível mover a tarefa')),
    });
  }

  function handleResize(id: number, span: number): void {
    resizeTask.mutate(
      { id, span },
      { onError: (error) => notify('error', describeError(error, 'Não foi possível mudar a duração')) },
    );
  }

  function handleReset(): void {
    resetBoard.mutate(undefined, {
      onSuccess: (result) => {
        setConfirmReset(false);
        notify('info', resetNoticeText(result.moved));
      },
      onError: (error) => {
        setConfirmReset(false);
        notify('error', describeError(error, 'Não foi possível resetar o quadro'));
      },
    });
  }

  let content: ReactNode;
  if (tasks === undefined) {
    content = tasksQuery.isError ? (
      <div className="app-status app-status--error" role="alert">
        <p>{describeError(tasksQuery.error, 'Não foi possível carregar as tarefas')}</p>
        <button type="button" className="button" onClick={() => void tasksQuery.refetch()}>
          Tentar novamente
        </button>
      </div>
    ) : (
      <p className="app-status" role="status">
        Carregando tarefas…
      </p>
    );
  } else if (isMobile) {
    content = (
      <MobileAgenda
        tasks={tasks}
        columns={columns}
        onOpenTask={openTask}
        onCreateAt={(position) => setModal({ kind: 'create', initialPosition: position })}
        eventsByDay={calendarEvents}
      />
    );
  } else {
    content = (
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
        accessibility={{ announcements, screenReaderInstructions }}
      >
        <Deck
          tasks={deck}
          onOpenTask={openTask}
          collapsed={isDeckCollapsed}
          onCollapsedChange={setDeckCollapsed}
        />
        <Board
          columns={columns}
          layout={layout}
          onOpenTask={openTask}
          onResizeTask={handleResize}
          eventsByDay={calendarEvents}
          overlay={
            drawsPresence ? (
              <PresenceLayer boardId={boardId} presence={realtime.presence} emitter={emitter} tasks={tasks} />
            ) : undefined
          }
        />
        <DragOverlay dropAnimation={null} modifiers={[keepOverlayUnderPointer]}>
          {activeTask ? <TaskCardView task={activeTask} overlay /> : null}
        </DragOverlay>
      </DndContext>
    );
  }

  return (
    <div className="app">
      {/* Uma linha só: menu e quadro, o calendário lado a lado e as ações. */}
      <header className="app-header">
        <div className="app-header__lead">
          {headerLead}
          <OnlineAvatars boardId={boardId} presence={realtime.presence} />
          <ConnectionNotice status={realtime.status} />
        </div>
        <CalendarHeader today={today} calendarError={calendarError} />
        <div className="app-header__actions">
          <button type="button" className="button button--primary" onClick={() => setModal({ kind: 'create' })}>
            Nova tarefa
          </button>
          <button
            type="button"
            className="button"
            onClick={() => setConfirmReset(true)}
            disabled={layout.starts.size === 0 || resetBoard.isPending}
          >
            Resetar quadro
          </button>
        </div>
      </header>

      <main className={isMobile ? 'app-main app-main--mobile' : 'app-main'}>{content}</main>
      {footer}

      {notice ? (
        <div className={`notice notice--${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <button type="button" className="icon-button" aria-label="Fechar aviso" onClick={() => setNotice(null)}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
      ) : null}

      {modal.kind === 'create' ? (
        <TaskModal
          columns={columns}
          tasks={tasks ?? []}
          initialPosition={modal.initialPosition}
          onClose={closeModal}
          onNotify={notifyInfo}
          onNotifyError={notifyError}
        />
      ) : null}
      {modal.kind === 'edit' ? (
        <TaskModal
          key={modal.task.id}
          task={modal.task}
          columns={columns}
          tasks={tasks ?? []}
          onClose={closeModal}
          onNotify={notifyInfo}
          onNotifyError={notifyError}
        />
      ) : null}

      {confirmReset ? (
        <ConfirmDialog
          title="Resetar o quadro?"
          message="Todas as tarefas do quadro voltam para o deck. Nenhuma tarefa é apagada."
          confirmLabel="Resetar"
          busy={resetBoard.isPending}
          onConfirm={handleReset}
          onCancel={() => setConfirmReset(false)}
        />
      ) : null}
    </div>
  );
}
