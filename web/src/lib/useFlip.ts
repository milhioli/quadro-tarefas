import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Animação das tarefas da agenda do celular quando o quadro muda (FLIP).
 *
 * Depois de cada mudança das tarefas (`trigger`), compara a posição de cada
 * `[data-task-id]` com a da renderização anterior: o que mudou de lugar desliza
 * da posição antiga para a nova; o que não existia entra com fade. Trocar de
 * visualização ou de dia não anima (o `trigger` não mudou), só atualiza as
 * posições guardadas.
 *
 * Usa `element.animate` (Web Animations), que a CSP estrita permite: nada de
 * `style` inline. Não anima com `prefers-reduced-motion` nem onde não há
 * `Element.animate` (jsdom).
 */

export const FLIP_MOVE_MS = 250;
export const FLIP_ENTER_MS = 200;
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface Spot {
  element: HTMLElement;
  x: number;
  y: number;
}

/** Posição de cada tarefa relativa ao container (a rolagem da página não conta como movimento). */
function measure(root: HTMLElement): Map<string, Spot> {
  const origin = root.getBoundingClientRect();
  const spots = new Map<string, Spot>();
  for (const element of root.querySelectorAll<HTMLElement>('[data-task-id]')) {
    const id = element.dataset.taskId;
    if (id === undefined || spots.has(id)) continue;
    const rect = element.getBoundingClientRect();
    spots.set(id, { element, x: rect.left - origin.left, y: rect.top - origin.top });
  }
  return spots;
}

export function canAnimate(): boolean {
  if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return false;
  const reduced = typeof window.matchMedia === 'function' && window.matchMedia(REDUCED_MOTION_QUERY).matches;
  return !reduced;
}

export function useFlip(container: RefObject<HTMLElement | null>, trigger: unknown): void {
  const spots = useRef<Map<string, Spot> | null>(null);
  const lastTrigger = useRef(trigger);
  const running = useRef(new Set<Animation>());

  // Sem dependências: mede depois de toda renderização, para a posição guardada
  // acompanhar também as trocas de visualização.
  useLayoutEffect(() => {
    const changed = lastTrigger.current !== trigger;
    lastTrigger.current = trigger;
    const root = container.current;
    if (!root) {
      spots.current = null;
      return;
    }
    // No meio de uma animação, a posição medida seria a do meio do caminho:
    // fora de uma mudança, mantém a guardada até a animação terminar.
    if (!changed && running.current.size > 0) return;
    if (changed) {
      for (const animation of running.current) animation.cancel();
      running.current.clear();
    }
    const previous = spots.current;
    const current = measure(root);
    spots.current = current;
    if (!changed || previous === null || !canAnimate()) return;

    for (const [id, spot] of current) {
      const before = previous.get(id);
      let animation: Animation;
      if (before) {
        const dx = before.x - spot.x;
        const dy = before.y - spot.y;
        if (dx === 0 && dy === 0) continue;
        animation = spot.element.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          { duration: FLIP_MOVE_MS, easing: 'ease-out' },
        );
      } else {
        animation = spot.element.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: FLIP_ENTER_MS,
          easing: 'ease-out',
        });
      }
      running.current.add(animation);
      const done = () => running.current.delete(animation);
      animation.onfinish = done;
      animation.oncancel = done;
    }
  });

  // Ao desmontar, nada fica animando um elemento que saiu da tela.
  useLayoutEffect(() => {
    const set = running.current;
    return () => {
      for (const animation of set) animation.cancel();
      set.clear();
    };
  }, []);
}
