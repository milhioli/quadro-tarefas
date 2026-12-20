import type { BoardSummary, MeResponse, ServerEvent } from '@quadro/shared';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApi } from '../api/ApiContext';
import type { BoardSnapshot } from '../api/client';
import { BOARDS_KEY, ME_KEY, membersKey, resetSession, tasksKey } from '../api/queries';
import { applyBoardEvent } from './boardSync';
import { openBoardSocket, socketUrl, type BoardSocket, type BoardSocketStatus } from './boardSocket';
import {
  createPresenceEmitter,
  createPresenceStore,
  type PresenceEmitter,
  type PresenceStore,
  type WritablePresenceStore,
} from './presence';
import { useSocketConnect } from './SocketContext';

/** O aviso "Reconectando…" só aparece depois disso sem conexão: uma queda rápida não pisca na tela. */
export const RECONNECTING_NOTICE_MS = 3000;

/**
 * O status da conexão, fora do estado do React: quem chama `useBoardSocket`
 * (o App) não redesenha quando ele muda; só quem o lê com `useReconnecting`
 * (o aviso). Assim o 4001 do logout não redesenha o App com o cache já zerado,
 * o que recriaria as consultas dele e as buscaria de novo (401).
 */
export interface SocketStatusStore {
  get(): BoardSocketStatus | null;
  subscribe(listener: () => void): () => void;
}

export function createSocketStatusStore(): SocketStatusStore & { set(status: BoardSocketStatus): void } {
  let current: BoardSocketStatus | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(status) {
      if (status === current) return;
      current = status;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Um evento do quadro no cache: tarefas pelas regras de versão; membros e quadros são recarregados. */
export function applySocketEvent(queryClient: QueryClient, boardId: number, event: ServerEvent): void {
  if (event.t === 'members.changed') {
    // Uma rajada de avisos não vira uma rajada de GETs: a busca em andamento serve.
    void queryClient.invalidateQueries({ queryKey: membersKey(boardId) }, { cancelRefetch: false });
    void queryClient.invalidateQueries({ queryKey: BOARDS_KEY }, { cancelRefetch: false });
    return;
  }
  // A presença não mexe no cache das tarefas (Fase 3b.1: vai para um store próprio).
  if (event.t === 'online' || event.t === 'presence') return;
  const key = tasksKey(boardId);
  const result = applyBoardEvent(queryClient.getQueryData<BoardSnapshot>(key), event);
  if (result.action === 'apply') queryClient.setQueryData<BoardSnapshot>(key, result.snapshot);
  else if (result.action === 'refetch') void queryClient.invalidateQueries({ queryKey: key });
  // Volta ao estado inicial (sem a foto velha) e refaz o GET de quem está olhando.
  else if (result.action === 'reset') void queryClient.resetQueries({ queryKey: key });
}

/** O que o App recebe do tempo real. Tudo fora do estado do React: nada disso redesenha o App. */
export interface BoardRealtime {
  /** O status da conexão (só o aviso "Reconectando…" lê). */
  status: SocketStatusStore;
  /** Quem mais está no quadro e, no desktop, o ponteiro e o arraste delas (Fase 3b.1). */
  presence: PresenceStore;
  /** O único caminho do ponteiro e do arraste para o socket. */
  emitter: PresenceEmitter;
}

interface RealtimeState extends BoardRealtime {
  status: ReturnType<typeof createSocketStatusStore>;
  presence: WritablePresenceStore;
  /** A conexão atual, para o emissor (null fora do efeito). */
  socket: { current: BoardSocket | null };
  /** O layout pede os cursores (desktop com mouse): só então algo da presença sai. */
  cursors: { current: boolean };
}

function createRealtimeState(queryClient: QueryClient): RealtimeState {
  const socket: { current: BoardSocket | null } = { current: null };
  const cursors = { current: false };
  const presence = createPresenceStore(() => queryClient.getQueryData<MeResponse>(ME_KEY)?.user?.id ?? null);
  return {
    status: createSocketStatusStore(),
    presence,
    emitter: createPresenceEmitter({
      send: (message) => socket.current?.send(message) ?? false,
      // Sem cursores (celular, tablet), nada sai; os finais (null) saem sempre.
      hasAudience: () => cursors.current && presence.getOnline().length > 0,
    }),
    socket,
    cursors,
  };
}

export interface BoardSocketHookOptions {
  /** O desktop pede o ponteiro e o arraste dos outros; o celular, não. */
  cursors?: boolean;
}

/**
 * A conexão de tempo real do quadro aberto (Fase 3a). Fica no topo do App, que
 * é um por quadro: trocar de quadro fecha a conexão e abre outra.
 *
 * A presença (Fase 3b.1) vai para um store próprio, nunca para o cache das
 * consultas, e é zerada sempre que a conexão não está aberta (R8): ninguém
 * fica "online" na tela com a conexão caída ou a sessão em dúvida.
 */
export function useBoardSocket(boardId: number, { cursors = false }: BoardSocketHookOptions = {}): BoardRealtime {
  const connect = useSocketConnect();
  const api = useApi();
  const queryClient = useQueryClient();
  const [realtime] = useState(() => {
    const state = createRealtimeState(queryClient);
    state.cursors.current = cursors;
    return state;
  });
  const { status, presence, emitter } = realtime;
  // O valor atual, para a conexão que abrir depois (o efeito não reabre ao mudar).
  const cursorsRef = useRef(cursors);

  useEffect(() => {
    cursorsRef.current = cursors;
    realtime.cursors.current = cursors;
    realtime.socket.current?.setCursors(cursors);
    if (!cursors) {
      // Virou celular: o que o servidor tem de nós sai.
      emitter.cursor(null);
      emitter.drag(null);
    }
  }, [cursors, emitter, realtime]);

  useEffect(() => {
    if (!connect) return undefined;
    // O quadro saiu do alcance (4003/4004): as tarefas dele saem do cache quando este App desmontar.
    let lost = false;
    // A sessão acabou (4001 e o `/api/me` sem ninguém): o cache da conta sai quando este App desmontar.
    let endedAs: MeResponse | null = null;
    let disposed = false;
    const socket = openBoardSocket({
      boardId,
      url: socketUrl(window.location),
      connect,
      isOnline: () => navigator.onLine !== false,
      cursors: cursorsRef.current,
      onStatus: (next) => {
        status.set(next);
        // Fora do ar, inclusive no 4001 enquanto o `/api/me` responde: a presença some (R8).
        if (next !== 'open') {
          presence.reset();
          emitter.reset();
        }
      },
      onEvent: (event) => {
        if (event.t === 'online' || event.t === 'presence') presence.apply(event);
        else {
          // Assinatura nova (ou o mesmo quadro com outro layout): a foto que vem depois é a verdade.
          if (event.t === 'ready') presence.clearPeers();
          applySocketEvent(queryClient, boardId, event);
        }
      },
      onSessionEnded: () => {
        // A sessão desta conexão acabou. Se o navegador ainda tem uma sessão da
        // mesma pessoa (ela entrou de novo), reconecta; senão, a tela troca.
        const userId = queryClient.getQueryData<MeResponse>(ME_KEY)?.user?.id;
        api.getMe().then(
          (me) => {
            // O App já saiu (o logout desta aba chegou antes): quem saiu cuida do cache.
            if (disposed) return;
            if (me.user !== null && me.user.id === userId) socket.reconnectNow();
            else if (me.user === null) {
              // Só troca o `me`: o Shell mostra a entrada e desmonta este App. Zerar o
              // cache agora, com o App montado, faria as consultas dele se recriarem
              // e buscarem de novo (401).
              endedAs = me;
              queryClient.setQueryData<MeResponse>(ME_KEY, me);
            } else resetSession(queryClient, me);
          },
          // Sem rede: a reconexão segue com espera.
          () => undefined,
        );
      },
      onBoardLost: () => {
        // Removida ou sem acesso: o quadro sai da lista na hora, e o Shell abre outro.
        // As tarefas só saem do cache na desmontagem: antes disso, o useTasks
        // deste App recriaria a consulta e faria um GET (404) do quadro perdido.
        lost = true;
        queryClient.setQueryData<BoardSummary[]>(BOARDS_KEY, (old) => old?.filter((b) => b.id !== boardId));
        void queryClient.invalidateQueries({ queryKey: BOARDS_KEY });
      },
    });
    realtime.socket.current = socket;
    const onOnline = () => socket.reconnectNow();
    const onVisible = () => {
      if (document.visibilityState === 'visible') socket.reconnectNow();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      disposed = true;
      realtime.socket.current = null;
      socket.close();
      presence.reset();
      emitter.reset();
      if (endedAs) resetSession(queryClient, endedAs);
      else if (lost) queryClient.removeQueries({ queryKey: ['boards', boardId] });
    };
  }, [api, boardId, connect, queryClient, realtime, status, presence, emitter]);

  return realtime;
}

/** Verdadeiro depois de `RECONNECTING_NOTICE_MS` sem conexão; volta a falso quando abre. */
export function useReconnecting(store: SocketStatusStore): boolean {
  const status = useSyncExternalStore(store.subscribe, store.get, store.get);
  const [overdue, setOverdue] = useState(false);
  const down = status === 'connecting' || status === 'waiting';
  useEffect(() => {
    if (!down) return undefined;
    const timer = setTimeout(() => setOverdue(true), RECONNECTING_NOTICE_MS);
    return () => {
      clearTimeout(timer);
      setOverdue(false);
    };
  }, [down]);
  return down && overdue;
}
