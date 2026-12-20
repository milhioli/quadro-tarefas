import { WS_CLOSE, type BoardSummary, type Member, type ServerEvent } from '@quadro/shared';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoardSnapshot } from '../api/client';
import { BOARDS_KEY, LOGGED_OUT, ME_KEY, membersKey, tasksKey } from '../api/queries';
import { FAKE_ME, FAKE_USER, PERSONAL_BOARD, createFakeApi, makeTask } from '../test/fakeApi';
import { createFakeSocketServer } from '../test/fakeSocket';
import { createTestQueryClient, createWrapper } from '../test/render';
import { socketUrl } from './boardSocket';
import { RECONNECTING_NOTICE_MS, createSocketStatusStore, useBoardSocket, useReconnecting } from './useBoardSocket';

const GROUP: BoardSummary = { id: 7, name: 'Casa', kind: 'group', role: 'editor' };
const MEMBERS: Member[] = [];

function setup(boardId = 1, { realtime = true } = {}) {
  const api = createFakeApi();
  const queryClient = createTestQueryClient();
  const server = createFakeSocketServer();
  queryClient.setQueryData(ME_KEY, FAKE_ME);
  queryClient.setQueryData<BoardSummary[]>(BOARDS_KEY, [PERSONAL_BOARD, GROUP]);
  queryClient.setQueryData<BoardSnapshot>(tasksKey(boardId), { tasks: [], version: 2 });
  queryClient.setQueryData<Member[]>(membersKey(boardId), MEMBERS);
  const wrapper = createWrapper(api, queryClient, boardId, realtime ? server.connect : undefined);
  const renders = { count: 0 };
  const hook = renderHook(
    ({ id }) => {
      renders.count += 1;
      return useBoardSocket(id);
    },
    { wrapper, initialProps: { id: boardId } },
  );
  // O aviso lê o status num componente à parte (como o ConnectionNotice no App).
  const notice = renderHook(() => useReconnecting(hook.result.current));
  const snapshot = () => queryClient.getQueryData<BoardSnapshot>(tasksKey(boardId));
  const invalidated = (key: readonly unknown[]) => queryClient.getQueryState(key)?.isInvalidated ?? false;
  return { api, queryClient, server, hook, notice, renders, snapshot, invalidated };
}

function opened(boardId = 1) {
  const ctx = setup(boardId);
  act(() => ctx.server.last().open());
  return ctx;
}

const created = (version: number, boardId = 1): ServerEvent => ({
  t: 'task.created',
  boardId,
  task: makeTask({ id: 5, title: 'Chegou', boardId }),
  version,
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useBoardSocket', () => {
  it('sem SocketProvider não abre conexão nenhuma', () => {
    const { server, hook, notice } = setup(1, { realtime: false });
    expect(server.sockets).toHaveLength(0);
    expect(hook.result.current.get()).toBeNull();
    expect(notice.result.current).toBe(false);
  });

  it('o status vai para o store sem redesenhar quem chama o hook (o App)', () => {
    const { server, hook, renders } = setup();
    const before = renders.count;
    expect(hook.result.current.get()).toBe('connecting');
    act(() => server.last().open());
    expect(hook.result.current.get()).toBe('open');
    act(() => server.last().serverClose(1006));
    expect(hook.result.current.get()).toBe('waiting');
    expect(renders.count).toBe(before);
  });

  it('abre na própria origem, em /ws, e assina o quadro aberto', () => {
    const { server } = opened();
    expect(server.last().url).toBe(socketUrl(window.location));
    expect(server.last().url).toMatch(/^ws:\/\/[^/]+\/ws$/);
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 1 }]);
  });

  it('o evento seguinte (versão local + 1) entra no cache', () => {
    const { server, snapshot, invalidated } = opened();
    act(() => server.last().receive(created(3)));
    expect(snapshot()?.version).toBe(3);
    expect(snapshot()?.tasks.map((t) => t.title)).toEqual(['Chegou']);
    expect(invalidated(tasksKey(1))).toBe(false);
  });

  it('um buraco na versão não aplica: invalida e refaz o GET', () => {
    const { server, snapshot, invalidated } = opened();
    act(() => server.last().receive(created(5)));
    expect(snapshot()).toEqual({ tasks: [], version: 2 });
    expect(invalidated(tasksKey(1))).toBe(true);
  });

  it('ready: mesma versão não faz nada; versão menor (banco restaurado) zera a foto', () => {
    const { server, snapshot, invalidated } = opened();
    act(() => server.last().receive({ t: 'ready', boardId: 1, version: 2 }));
    expect(snapshot()).toEqual({ tasks: [], version: 2 });
    expect(invalidated(tasksKey(1))).toBe(false);
    act(() => server.last().receive({ t: 'ready', boardId: 1, version: 0 }));
    expect(snapshot()).toBeUndefined();
  });

  it('members.changed recarrega membros e quadros, sem mexer nas tarefas', () => {
    const { server, invalidated } = opened();
    act(() => server.last().receive({ t: 'members.changed', boardId: 1 }));
    expect(invalidated(membersKey(1))).toBe(true);
    expect(invalidated(BOARDS_KEY)).toBe(true);
    expect(invalidated(tasksKey(1))).toBe(false);
  });

  it('members.changed não cancela a busca em andamento (cancelRefetch: false)', () => {
    const { server, queryClient } = opened();
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    act(() => server.last().receive({ t: 'members.changed', boardId: 1 }));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy).toHaveBeenCalledWith({ queryKey: membersKey(1) }, { cancelRefetch: false });
    expect(spy).toHaveBeenCalledWith({ queryKey: BOARDS_KEY }, { cancelRefetch: false });
  });

  it('4003 e 4004: o quadro sai da lista na hora, não reconecta, e o cache dele sai ao desmontar', () => {
    vi.useFakeTimers();
    for (const code of [WS_CLOSE.REMOVED, WS_CLOSE.NO_ACCESS]) {
      const { server, queryClient, snapshot, invalidated, hook } = opened(7);
      act(() => server.last().serverClose(code));
      expect(queryClient.getQueryData<BoardSummary[]>(BOARDS_KEY)?.map((b) => b.id)).toEqual([1]);
      expect(invalidated(BOARDS_KEY)).toBe(true);
      // Montado, o App ainda lê as tarefas: apagá-las agora faria o useTasks pedir o quadro de novo (404).
      expect(snapshot()).toEqual({ tasks: [], version: 2 });
      act(() => vi.advanceTimersByTime(60_000));
      expect(server.sockets).toHaveLength(1);

      hook.unmount();
      expect(snapshot()).toBeUndefined();
      expect(queryClient.getQueryData(membersKey(7))).toBeUndefined();
      expect(queryClient.getQueryData(BOARDS_KEY)).toBeDefined();
    }
  });

  it('desmontar sem ter perdido o quadro não apaga o cache dele', () => {
    const { snapshot, hook } = opened();
    hook.unmount();
    expect(snapshot()).toEqual({ tasks: [], version: 2 });
  });

  it('4001 com a mesma pessoa ainda logada (entrou de novo): reconecta na hora', async () => {
    const { server, api, snapshot } = opened();
    act(() => server.last().serverClose(WS_CLOSE.SESSION_ENDED));
    await waitFor(() => expect(server.sockets).toHaveLength(2));
    expect(api.calls.map((c) => c.method)).toContain('getMe');
    expect(snapshot()).toEqual({ tasks: [], version: 2 });
  });

  it('4001 sem sessão: troca o me (o Shell mostra a entrada) e zera o cache quando o App desmonta', async () => {
    const { server, api, queryClient, snapshot, hook } = opened();
    api.setMe(LOGGED_OUT);
    act(() => server.last().serverClose(WS_CLOSE.SESSION_ENDED));
    await waitFor(() => expect(queryClient.getQueryData(ME_KEY)).toEqual(LOGGED_OUT));
    // Montado, o App ainda lê as tarefas: apagá-las agora faria as consultas buscarem de novo (401).
    expect(snapshot()).toEqual({ tasks: [], version: 2 });
    hook.unmount();
    expect(snapshot()).toBeUndefined();
    expect(queryClient.getQueryData(BOARDS_KEY)).toBeUndefined();
    expect(queryClient.getQueryData(ME_KEY)).toEqual(LOGGED_OUT);
  });

  it('4001 e o /api/me voltando com outra conta: zera o cache na hora', async () => {
    const { server, api, queryClient, snapshot } = opened();
    const other = { user: { ...FAKE_USER, id: 99, handle: 'outra_01' }, pendingProfile: null };
    api.setMe(other);
    act(() => server.last().serverClose(WS_CLOSE.SESSION_ENDED));
    await waitFor(() => expect(queryClient.getQueryData(ME_KEY)).toEqual(other));
    expect(snapshot()).toBeUndefined();
  });

  it('4001 com o App já desmontado (o logout desta aba chegou antes): a resposta do /api/me não mexe no cache', async () => {
    const { server, api, queryClient, snapshot, hook } = opened();
    api.setMe(LOGGED_OUT);
    const held = api.holdNext('getMe');
    act(() => server.last().serverClose(WS_CLOSE.SESSION_ENDED));
    hook.unmount();
    expect(api.calls.filter((c) => c.method === 'getMe')).toHaveLength(1);
    held.release();
    // Uma volta do event loop: a resposta chega ao `.then` do hook.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(queryClient.getQueryData(ME_KEY)).toEqual(FAKE_ME);
    expect(snapshot()).toEqual({ tasks: [], version: 2 });
  });

  it('"Reconectando…" só depois de 3 s sem conexão, e some quando abre', () => {
    vi.useFakeTimers();
    const { server, notice } = setup();
    expect(notice.result.current).toBe(false);
    act(() => vi.advanceTimersByTime(RECONNECTING_NOTICE_MS - 1));
    expect(notice.result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(notice.result.current).toBe(true);
    act(() => server.last().open());
    expect(notice.result.current).toBe(false);
  });

  it('uma queda curta não pisca o aviso', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { server, notice } = opened();
    act(() => server.last().serverClose(1006));
    act(() => vi.advanceTimersByTime(1000));
    expect(server.sockets).toHaveLength(2);
    act(() => vi.advanceTimersByTime(1500));
    expect(notice.result.current).toBe(false);
    act(() => server.last().open());
    act(() => vi.advanceTimersByTime(RECONNECTING_NOTICE_MS));
    expect(notice.result.current).toBe(false);
  });

  it('sem rede não tenta; o evento online reconecta', () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const { server } = setup();
    expect(server.sockets).toHaveLength(0);
    onLine.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event('online')));
    expect(server.sockets).toHaveLength(1);
  });

  it('a aba voltar a ficar visível reconecta sem esperar o próximo intervalo', () => {
    let visibility: DocumentVisibilityState = 'hidden';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    try {
      const { server } = opened();
      act(() => server.last().serverClose(1006));
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(server.sockets).toHaveLength(1);
      visibility = 'visible';
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(server.sockets).toHaveLength(2);
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
  });

  it('trocar de quadro fecha a conexão antiga (1000) e assina o novo', () => {
    const { server, hook } = opened();
    const first = server.last();
    hook.rerender({ id: 7 });
    expect(first.closedWith).toBe(1000);
    act(() => server.last().open());
    expect(server.last().messages()).toEqual([{ t: 'sub', boardId: 7 }]);
    expect(server.live()).toHaveLength(1);
  });

  it('desmontar fecha com 1000 e não reconecta', () => {
    vi.useFakeTimers();
    const { server, hook } = opened();
    hook.unmount();
    expect(server.last().closedWith).toBe(1000);
    act(() => vi.advanceTimersByTime(60_000));
    expect(server.sockets).toHaveLength(1);
    expect(server.live()).toHaveLength(0);
  });
});

describe('createSocketStatusStore', () => {
  it('avisa quem assina só quando o status muda; desassinar para de avisar', () => {
    const store = createSocketStatusStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    expect(store.get()).toBeNull();
    store.set('connecting');
    store.set('connecting');
    store.set('open');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.get()).toBe('open');
    unsubscribe();
    store.set('waiting');
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
