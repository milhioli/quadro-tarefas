import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { createFakeSocketServer } from '../test/fakeSocket';
import { SocketProvider, useSocketConnect } from './SocketContext';

describe('SocketProvider', () => {
  it('sem provider o tempo real fica desligado (null)', () => {
    const { result } = renderHook(() => useSocketConnect());
    expect(result.current).toBeNull();
  });

  it('com provider, devolve o transporte injetado', () => {
    const server = createFakeSocketServer();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SocketProvider connect={server.connect}>{children}</SocketProvider>
    );
    const { result } = renderHook(() => useSocketConnect(), { wrapper });
    expect(result.current).toBe(server.connect);
  });
});
