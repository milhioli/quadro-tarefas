import { createContext, useContext, type ReactNode } from 'react';
import type { ConnectSocket } from './boardSocket';

const SocketContext = createContext<ConnectSocket | null>(null);

/**
 * Injeta o transporte do tempo real: o WebSocket do navegador no main.tsx, um
 * falso nos testes. Sem provider, o tempo real fica desligado (os testes de
 * componente que não tratam dele não abrem conexão nenhuma).
 */
export function SocketProvider({ connect, children }: { connect: ConnectSocket; children: ReactNode }) {
  return <SocketContext value={connect}>{children}</SocketContext>;
}

export function useSocketConnect(): ConnectSocket | null {
  return useContext(SocketContext);
}
