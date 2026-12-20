import type { CursorPoint, PresenceEvent, PresenceMessage } from '@quadro/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PRESENCE_SEND_INTERVAL_MS, createPresenceEmitter, createPresenceStore, isTouch } from './presence';

const SELF = 1;
const at = (day: number, slot: number, fx = 0.5, fy = 0.5): CursorPoint => ({ day, slot, fx, fy });
const online = (...userIds: number[]): PresenceEvent => ({ t: 'online', boardId: 3, userIds });
const presence = (...users: Array<{ userId: number; cursor?: CursorPoint | null; drag?: { taskId: number; over: { day: number; slot: number } | null } | null }>): PresenceEvent => ({
  t: 'presence',
  boardId: 3,
  users: users.map((u) => ({ userId: u.userId, cursor: u.cursor ?? null, drag: u.drag ?? null })),
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createPresenceStore', () => {
  it('o online fica sem a própria pessoa, sem repetição e em ordem', () => {
    const store = createPresenceStore(() => SELF);
    store.apply(online(9, SELF, 4, 9));
    expect(store.getOnline()).toEqual([4, 9]);
  });

  it('a mesma lista enquanto nada muda, e só avisa quando muda', () => {
    const store = createPresenceStore(() => SELF);
    const listener = vi.fn();
    store.subscribe(listener);
    store.apply(online(SELF, 4));
    const first = store.getOnline();
    store.apply(online(4, SELF));
    expect(store.getOnline()).toBe(first);
    store.apply(presence({ userId: 4, cursor: at(0, 0) }));
    const peers = store.getPeers();
    store.apply(presence({ userId: 4, cursor: at(0, 0) }));
    expect(store.getPeers()).toBe(peers);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('aplica o ponteiro e o arraste de quem está no online; ignora o próprio eco e quem não está (O6)', () => {
    const store = createPresenceStore(() => SELF);
    store.apply(online(SELF, 4));
    store.apply(
      presence(
        { userId: 4, cursor: at(1, 2), drag: { taskId: 7, over: { day: 1, slot: 3 } } },
        { userId: SELF, cursor: at(0, 0) },
        { userId: 99, cursor: at(5, 5) },
      ),
    );
    expect(store.getPeers()).toEqual([{ userId: 4, cursor: at(1, 2), drag: { taskId: 7, over: { day: 1, slot: 3 } } }]);
  });

  it('os dois nulos tiram a pessoa dos peers, e sair do online leva junto o ponteiro e o arraste', () => {
    const store = createPresenceStore(() => SELF);
    store.apply(online(SELF, 4, 5));
    store.apply(presence({ userId: 4, cursor: at(1, 1) }, { userId: 5, drag: { taskId: 2, over: null } }));
    store.apply(presence({ userId: 4 }));
    expect(store.getPeers().map((p) => p.userId)).toEqual([5]);
    store.apply(online(SELF, 4));
    expect(store.getPeers()).toEqual([]);
    expect(store.getOnline()).toEqual([4]);
  });

  it('reset esquece tudo e avisa uma vez', () => {
    const store = createPresenceStore(() => SELF);
    const listener = vi.fn();
    store.apply(online(SELF, 4));
    store.apply(presence({ userId: 4, cursor: at(1, 1) }));
    store.subscribe(listener);
    store.reset();
    store.reset();
    expect(store.getOnline()).toEqual([]);
    expect(store.getPeers()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('a própria pessoa é lida a cada evento (o /api/me pode chegar depois)', () => {
    let self: number | null = null;
    const store = createPresenceStore(() => self);
    store.apply(online(1, 4));
    expect(store.getOnline()).toEqual([1, 4]);
    self = 1;
    store.apply(online(1, 4));
    expect(store.getOnline()).toEqual([4]);
  });

  it('clearPeers esquece os ponteiros e os arrastes, mas não quem está online; sem nada, não avisa', () => {
    const store = createPresenceStore(() => SELF);
    const listener = vi.fn();
    store.subscribe(listener);
    store.clearPeers();
    expect(listener).not.toHaveBeenCalled();
    store.apply(online(4));
    store.apply(presence({ userId: 4, cursor: at(0, 0) }));
    listener.mockClear();
    store.clearPeers();
    expect(store.getPeers()).toEqual([]);
    expect(store.getOnline()).toEqual([4]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('o unsubscribe para de avisar', () => {
    const store = createPresenceStore(() => SELF);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.apply(online(SELF, 4));
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('isTouch', () => {
  it('só o toque conta: mouse, caneta, teclado e nada não (R1 da revisão do código)', () => {
    expect(isTouch(new PointerEvent('pointerdown', { pointerType: 'touch' }))).toBe(true);
    expect(isTouch(new TouchEvent('touchstart'))).toBe(true);
    expect(isTouch(new PointerEvent('pointerdown', { pointerType: 'mouse' }))).toBe(false);
    expect(isTouch(new PointerEvent('pointerdown', { pointerType: 'pen' }))).toBe(false);
    expect(isTouch(new KeyboardEvent('keydown'))).toBe(false);
    expect(isTouch(null)).toBe(false);
    expect(isTouch(undefined)).toBe(false);
  });
});

describe('createPresenceEmitter', () => {
  function setup({ audience = true, accept = true } = {}) {
    vi.useFakeTimers();
    const sent: PresenceMessage[] = [];
    const state = { audience, accept };
    const emitter = createPresenceEmitter({
      send: (message) => {
        if (!state.accept) return false;
        sent.push(message);
        return true;
      },
      hasAudience: () => state.audience,
      now: () => Date.now(),
    });
    return { emitter, sent, state };
  }

  it('no máximo uma mensagem a cada 66 ms: 60 arrastes e um ponteiro a 120 Hz em 1 s saem em até 16, com o último destino', () => {
    const { emitter, sent } = setup();
    emitter.drag({ taskId: 7, over: null });
    for (let ms = 0; ms < 1000; ms++) {
      if (ms % 8 === 0) emitter.cursor(at(0, ms % 34));
      if (ms % 16 === 0) emitter.drag({ taskId: 7, over: { day: ms % 7, slot: Math.floor(ms / 16) % 34 } });
      vi.advanceTimersByTime(1);
    }
    // Em 1 s, no máximo 16 janelas de 66 ms (a primeira sai na hora).
    expect(sent.length).toBeLessThanOrEqual(16);
    // O último destino, que ficou esperando a janela, sai logo depois.
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    expect(sent.length).toBeLessThanOrEqual(17);
    expect(sent.at(-1)).toEqual({ t: 'drag', drag: { taskId: 7, over: { day: 992 % 7, slot: 62 % 34 } } });
    // Durante o próprio arraste, nenhum ponteiro sai.
    expect(sent.filter((m) => m.t === 'cursor')).toEqual([]);
  });

  it('o ponteiro sai na hora e depois uma vez por janela, com o último valor', () => {
    const { emitter, sent } = setup();
    emitter.cursor(at(0, 0));
    expect(sent).toEqual([{ t: 'cursor', at: at(0, 0) }]);
    emitter.cursor(at(0, 1));
    emitter.cursor(at(0, 2));
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS - 1);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent.at(-1)).toEqual({ t: 'cursor', at: at(0, 2) });
    expect(sent).toHaveLength(2);
  });

  it('o mesmo valor de novo não sai', () => {
    const { emitter, sent } = setup();
    emitter.cursor(at(0, 0));
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    emitter.cursor(at(0, 0));
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    expect(sent).toHaveLength(1);
  });

  it('sem outra pessoa no quadro, nada sai; o fim de algo que o servidor tem sai mesmo assim', () => {
    const { emitter, sent, state } = setup({ audience: false });
    emitter.cursor(at(0, 0));
    emitter.drag({ taskId: 1, over: null });
    emitter.drag(null);
    emitter.cursor(null);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([]);

    state.audience = true;
    emitter.cursor(at(1, 1));
    state.audience = false;
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    emitter.cursor(null);
    expect(sent).toEqual([
      { t: 'cursor', at: at(1, 1) },
      { t: 'cursor', at: null },
    ]);
  });

  it('o fim sai na hora, sem esperar a janela', () => {
    const { emitter, sent } = setup();
    emitter.drag({ taskId: 3, over: { day: 0, slot: 0 } });
    emitter.drag(null);
    expect(sent).toEqual([
      { t: 'drag', drag: { taskId: 3, over: { day: 0, slot: 0 } } },
      { t: 'drag', drag: null },
    ]);
  });

  it('ao começar o próprio arraste, o ponteiro que o servidor tem sai na janela seguinte', () => {
    const { emitter, sent } = setup();
    emitter.cursor(at(2, 2));
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    emitter.drag({ taskId: 4, over: null });
    emitter.cursor(at(3, 3));
    vi.advanceTimersByTime(2 * PRESENCE_SEND_INTERVAL_MS);
    expect(sent).toEqual([
      { t: 'cursor', at: at(2, 2) },
      { t: 'drag', drag: { taskId: 4, over: null } },
      { t: 'cursor', at: null },
    ]);
    // Terminado o arraste, o ponteiro volta.
    emitter.drag(null);
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    emitter.cursor(at(3, 4));
    expect(sent.at(-1)).toEqual({ t: 'cursor', at: at(3, 4) });
  });

  it('o que o socket não mandou não conta como enviado', () => {
    const { emitter, sent, state } = setup({ accept: false });
    emitter.cursor(at(0, 0));
    state.accept = true;
    emitter.cursor(null);
    expect(sent).toEqual([]);
    emitter.cursor(at(0, 0));
    expect(sent).toEqual([{ t: 'cursor', at: at(0, 0) }]);
  });

  it('reset esquece o que o servidor tinha e o que esperava a janela', () => {
    const { emitter, sent } = setup();
    emitter.cursor(at(0, 0));
    emitter.cursor(at(0, 1));
    emitter.reset();
    vi.advanceTimersByTime(PRESENCE_SEND_INTERVAL_MS);
    emitter.cursor(null);
    expect(sent).toEqual([{ t: 'cursor', at: at(0, 0) }]);
    // Depois do reset, o mesmo valor sai de novo (o servidor novo não o tem).
    emitter.cursor(at(0, 0));
    expect(sent.at(-1)).toEqual({ t: 'cursor', at: at(0, 0) });
  });

  it('dispose para o timer e o envio', () => {
    const { emitter, sent } = setup();
    emitter.cursor(at(0, 0));
    emitter.cursor(at(0, 1));
    emitter.dispose();
    vi.advanceTimersByTime(1000);
    emitter.cursor(at(0, 2));
    emitter.drag({ taskId: 1, over: null });
    expect(sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
