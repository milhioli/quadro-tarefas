import type { RealtimeSocket } from '../../src/realtime/connections';

/** Socket falso para o registro e o hub: guarda o que foi mandado e como fechou. */
export class FakeRealtimeSocket implements RealtimeSocket {
  bufferedAmount = 0;
  readonly sent: Buffer[] = [];
  /** As opções de cada envio (o hub manda sempre `binary: false`). */
  readonly sendOptions: Array<{ binary: boolean }> = [];
  closedWith: number | null = null;
  closeCalls = 0;
  pings = 0;
  terminated = false;
  /** Faz o próximo `send` (e os seguintes) lançar. */
  failSend = false;
  /** Faz o `close` lançar (socket que já tinha caído). */
  failClose = false;

  send(data: Buffer, options: { binary: false }): void {
    if (this.failSend) throw new Error('falha de envio');
    this.sent.push(data);
    this.sendOptions.push({ ...options });
  }

  ping(): void {
    this.pings += 1;
  }

  close(code: number): void {
    this.closeCalls += 1;
    if (this.failClose) throw new Error('já fechado');
    this.closedWith = code;
  }

  terminate(): void {
    this.terminated = true;
  }

  /** Os eventos recebidos, já lidos do JSON. */
  events(): unknown[] {
    return this.sent.map((data) => JSON.parse(data.toString('utf8')) as unknown);
  }
}
