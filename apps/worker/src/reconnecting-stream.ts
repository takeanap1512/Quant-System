import WebSocket from 'ws';

export interface StreamOptions {
  url: string;
  onMessage: (message: unknown) => void;
  /** Force a reconnect when nothing (data or ping) arrives for this long. */
  staleMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  log?: (message: string) => void;
}

/**
 * WebSocket client that never gives up: reconnects with exponential backoff and jitter
 * when the socket closes, errors, or goes silent.
 */
export class ReconnectingStream {
  private ws?: WebSocket;
  private attempts = 0;
  private stopped = false;
  private staleTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;

  private readonly staleMs: number;
  private readonly minBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly log: (message: string) => void;

  constructor(private readonly options: StreamOptions) {
    this.staleMs = options.staleMs ?? 30_000;
    this.minBackoffMs = options.minBackoffMs ?? 500;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.log = options.log ?? (() => {});
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.staleTimer);
    clearTimeout(this.reconnectTimer);
    this.ws?.terminate();
  }

  private connect(): void {
    const ws = new WebSocket(this.options.url);
    this.ws = ws;

    ws.on('open', () => {
      this.log(`connected ${this.options.url}`);
      this.touch(ws);
    });
    ws.on('message', (raw) => {
      // Only a connection that actually delivers data resets the backoff.
      this.attempts = 0;
      this.touch(ws);
      try {
        this.options.onMessage(JSON.parse(raw.toString()));
      } catch (error) {
        this.log(`bad message: ${(error as Error).message}`);
      }
    });
    ws.on('ping', () => this.touch(ws));
    ws.on('error', (error) => this.log(`socket error: ${error.message}`));
    ws.on('close', () => {
      clearTimeout(this.staleTimer);
      if (this.stopped) return;
      const ceiling = Math.min(this.maxBackoffMs, this.minBackoffMs * 2 ** this.attempts++);
      const delay = ceiling / 2 + Math.random() * (ceiling / 2);
      this.log(`disconnected, reconnecting in ${Math.round(delay)}ms`);
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });
  }

  private touch(ws: WebSocket): void {
    clearTimeout(this.staleTimer);
    this.staleTimer = setTimeout(() => {
      this.log('stream went silent, forcing reconnect');
      ws.terminate();
    }, this.staleMs);
  }
}
