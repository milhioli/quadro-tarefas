import { useReconnecting, type SocketStatusStore } from './useBoardSocket';

/**
 * "Reconectando…" no cabeçalho, depois de alguns segundos sem conexão.
 *
 * Fica num componente próprio: a troca de status do socket redesenha só ele,
 * nunca o App. A região viva está sempre no DOM (só o texto muda) e não usa
 * role="status", que o DndContext já usa.
 */
export function ConnectionNotice({ status }: { status: SocketStatusStore }) {
  const reconnecting = useReconnecting(status);
  return (
    <span className="connection-notice" aria-live="polite">
      {reconnecting ? 'Reconectando…' : null}
    </span>
  );
}
