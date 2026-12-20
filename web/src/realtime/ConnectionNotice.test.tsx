import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionNotice } from './ConnectionNotice';
import { RECONNECTING_NOTICE_MS, createSocketStatusStore } from './useBoardSocket';

afterEach(() => {
  vi.useRealTimers();
});

describe('ConnectionNotice', () => {
  it('região viva sempre no DOM, sem role="status"; o texto só aparece depois de 3 s sem conexão', () => {
    vi.useFakeTimers();
    const status = createSocketStatusStore();
    const { container } = render(<ConnectionNotice status={status} />);
    const region = container.querySelector('.connection-notice');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).not.toHaveAttribute('role');
    expect(region).toBeEmptyDOMElement();

    act(() => status.set('waiting'));
    act(() => vi.advanceTimersByTime(RECONNECTING_NOTICE_MS - 1));
    expect(region).toBeEmptyDOMElement();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('Reconectando…')).toBe(region);

    // Entre tentativas (waiting → connecting) o aviso continua; ao abrir, some.
    act(() => status.set('connecting'));
    expect(region).toHaveTextContent('Reconectando…');
    act(() => status.set('open'));
    expect(region).toBeEmptyDOMElement();
  });

  it('parada de vez (quadro perdido, fechada) não mostra o aviso', () => {
    vi.useFakeTimers();
    const status = createSocketStatusStore();
    const { container } = render(<ConnectionNotice status={status} />);
    act(() => status.set('stopped'));
    act(() => vi.advanceTimersByTime(10 * RECONNECTING_NOTICE_MS));
    expect(container.querySelector('.connection-notice')).toBeEmptyDOMElement();
  });
});
