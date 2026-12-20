import type { BoardSummary, MeResponse, ServerEvent } from '@quadro/shared';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useApi } from '../api/ApiContext';
import type { BoardSnapshot } from '../api/client';
import { BOARDS_KEY, ME_KEY, membersKey, resetSession, tasksKey } from '../api/queries';
import { applyBoardEvent } from './boardSync';
import { openBoardSocket, socketUrl, type BoardSocketStatus } from './boardSocket';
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
  const key = tasksKey(boardId);
  const result = applyBoardEvent(queryClient.getQueryData<BoardSnapshot>(key), event);
  if (result.action === 'apply') queryClient.setQueryData<BoardSnapshot>(key, result.snapshot);
  else if (result.action === 'refetch') void queryClient.invalidateQueries({ queryKey: key });
  // Volta ao estado inicial (sem a foto velha) e refaz o GET de quem está olhando.
  else if (result.action === 'reset') void queryClient.resetQueries({ queryKey: key });
}

/**
 * A conexão de tempo real do quadro aberto (Fase 3a). Fica no topo do App, que
 * é um por quadro: trocar de quadro fecha a conexão e abre outra.
 */
export function useBoardSocket(boardId: number): SocketStatusStore {
  const connect = useSocketConnect();
  const api = useApi();
  const queryClient = useQueryClient();
  const [status] = useState(createSocketStatusStore);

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
      onStatus: status.set,
      onEvent: (event) => applySocketEvent(queryClient, boardId, event),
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
      socket.close();
      if (endedAs) resetSession(queryClient, endedAs);
      else if (lost) queryClient.removeQueries({ queryKey: ['boards', boardId] });
    };
  }, [api, boardId, connect, queryClient, status]);

  return status;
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
