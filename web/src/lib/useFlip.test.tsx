import { render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLIP_ENTER_MS, FLIP_MOVE_MS, REDUCED_MOTION_QUERY, canAnimate, useFlip } from './useFlip';

interface FakeAnimation {
  element: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
}

let animations: FakeAnimation[] = [];
/** Posição (x, y) de cada `data-task-id`; `root` é a do container. */
let spots: Record<string, { x: number; y: number }> = {};

function installAnimate(): void {
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      const animation: FakeAnimation = {
        element: this,
        keyframes,
        options,
        cancel: vi.fn(() => animation.oncancel?.()),
        onfinish: null,
        oncancel: null,
      };
      animations.push(animation);
      return animation;
    },
  });
}

beforeEach(() => {
  animations = [];
  spots = { root: { x: 0, y: 0 } };
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
    const id = this instanceof HTMLElement ? (this.dataset.taskId ?? this.dataset.testid) : undefined;
    const spot = (id !== undefined ? spots[id] : undefined) ?? { x: 0, y: 0 };
    return new DOMRect(spot.x, spot.y, 100, 30);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (Element.prototype as { animate?: unknown }).animate;
});

function List({ items }: { items: readonly number[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useFlip(ref, items);
  return (
    <div ref={ref} data-testid="root">
      {items.map((id) => (
        <span key={id} data-task-id={id}>
          {id}
        </span>
      ))}
    </div>
  );
}

const item = (container: HTMLElement, id: number) => container.querySelector(`[data-task-id="${id}"]`);

describe('canAnimate', () => {
  it('não anima sem Element.animate (jsdom) nem com prefers-reduced-motion', () => {
    expect(canAnimate()).toBe(false);
    installAnimate();
    expect(canAnimate()).toBe(true);
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === REDUCED_MOTION_QUERY })) as typeof window.matchMedia;
    try {
      expect(canAnimate()).toBe(false);
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('useFlip', () => {
  it('a primeira renderização não anima nada', () => {
    installAnimate();
    spots['1'] = { x: 0, y: 0 };
    render(<List items={[1]} />);
    expect(animations).toEqual([]);
  });

  it('o que mudou de lugar desliza da posição antiga; o que ficou parado não anima', () => {
    installAnimate();
    spots['1'] = { x: 0, y: 0 };
    spots['2'] = { x: 0, y: 40 };
    const { container, rerender } = render(<List items={[1, 2]} />);
    spots['1'] = { x: 10, y: 80 };
    rerender(<List items={[1, 2]} />);
    expect(animations).toHaveLength(1);
    expect(animations[0]?.element).toBe(item(container, 1));
    expect(animations[0]?.keyframes).toEqual([{ transform: 'translate(-10px, -80px)' }, { transform: 'none' }]);
    expect(animations[0]?.options).toEqual({ duration: FLIP_MOVE_MS, easing: 'ease-out' });
  });

  it('o que não existia entra com fade', () => {
    installAnimate();
    const { container, rerender } = render(<List items={[1]} />);
    rerender(<List items={[1, 3]} />);
    expect(animations).toHaveLength(1);
    expect(animations[0]?.element).toBe(item(container, 3));
    expect(animations[0]?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(animations[0]?.options).toEqual({ duration: FLIP_ENTER_MS, easing: 'ease-out' });
  });

  it('sem mudança nas tarefas (trocar de visualização ou de dia) não anima, só guarda as posições novas', () => {
    installAnimate();
    const items = [1];
    const { rerender } = render(<List items={items} />);
    spots['1'] = { x: 0, y: 200 };
    rerender(<List items={items} />);
    expect(animations).toEqual([]);
    // A posição guardada já é a nova: a próxima mudança não anima esse cartão.
    rerender(<List items={[1]} />);
    expect(animations).toEqual([]);
  });

  it('a rolagem (o container inteiro andou) não conta como movimento', () => {
    installAnimate();
    spots['1'] = { x: 0, y: 50 };
    const { rerender } = render(<List items={[1]} />);
    spots.root = { x: 0, y: -300 };
    spots['1'] = { x: 0, y: -250 };
    rerender(<List items={[1]} />);
    expect(animations).toEqual([]);
  });

  it('uma mudança no meio da animação cancela a anterior antes de medir', () => {
    installAnimate();
    const { rerender } = render(<List items={[1]} />);
    spots['1'] = { x: 0, y: 40 };
    rerender(<List items={[1]} />);
    const first = animations[0];
    spots['1'] = { x: 0, y: 80 };
    rerender(<List items={[1]} />);
    expect(first?.cancel).toHaveBeenCalledOnce();
    expect(animations[1]?.keyframes).toEqual([{ transform: 'translate(0px, -40px)' }, { transform: 'none' }]);
  });

  it('uma renderização sem mudança durante a animação não guarda a posição do meio do caminho', () => {
    installAnimate();
    const items = [1];
    const { rerender } = render(<List items={[1]} />);
    spots['1'] = { x: 0, y: 40 };
    rerender(<List items={items} />);
    expect(animations).toHaveLength(1);
    spots['1'] = { x: 0, y: 20 }; // no meio do translate
    rerender(<List items={items} />);
    animations[0]?.onfinish?.();
    spots['1'] = { x: 0, y: 40 };
    rerender(<List items={[1]} />);
    expect(animations).toHaveLength(1);
  });

  it('com prefers-reduced-motion não anima', () => {
    installAnimate();
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === REDUCED_MOTION_QUERY })) as typeof window.matchMedia;
    try {
      const { rerender } = render(<List items={[1]} />);
      spots['1'] = { x: 0, y: 40 };
      rerender(<List items={[1, 2]} />);
      expect(animations).toEqual([]);
    } finally {
      window.matchMedia = original;
    }
  });

  it('sem Element.animate (jsdom) não quebra', () => {
    const { rerender } = render(<List items={[1]} />);
    spots['1'] = { x: 0, y: 40 };
    expect(() => rerender(<List items={[1, 2]} />)).not.toThrow();
  });

  it('desmontar cancela o que ainda está animando', () => {
    installAnimate();
    const { rerender, unmount } = render(<List items={[1]} />);
    rerender(<List items={[1, 2]} />);
    const running = animations[0];
    unmount();
    expect(running?.cancel).toHaveBeenCalledOnce();
  });
});
