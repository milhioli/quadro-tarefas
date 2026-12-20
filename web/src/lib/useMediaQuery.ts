import { useCallback, useSyncExternalStore } from 'react';

/** Abaixo desta largura o app troca o quadro com arraste pela agenda. Mantenha igual ao CSS. */
export const MOBILE_QUERY = '(max-width: 768px)';

/**
 * Mouse ou trackpad: ponteiro fino, com hover. Só com ele o app manda e desenha
 * o ponteiro e o arraste da presença (Fase 3b.1). Um tablet ou um celular
 * deitado ganham o layout do desktop pela largura, mas o toque nunca é
 * transmitido (R1 da revisão do código).
 */
export const FINE_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

function supportsMatchMedia(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function';
}

/** Verdadeiro enquanto a media query casa; acompanha mudanças (girar o celular, redimensionar). */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!supportsMatchMedia()) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    [query],
  );
  const getSnapshot = () => supportsMatchMedia() && window.matchMedia(query).matches;
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
