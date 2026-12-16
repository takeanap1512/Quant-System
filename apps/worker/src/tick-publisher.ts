import { Tick, tickChannel } from '@qts/shared';

/**
 * Coalesces ticks per symbol. bookTicker can fire hundreds of times per second; only the
 * latest quote matters, so each symbol publishes at most once per interval and the newest
 * quote is always delivered (leading edge immediately, trailing edge after the interval).
 */
export class TickPublisher {
  private readonly lastSent = new Map<string, number>();
  private readonly pending = new Map<string, Tick>();
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly publish: (channel: string, payload: string) => void,
    private readonly minIntervalMs = 10,
  ) {}

  push(tick: Tick): void {
    const channel = tickChannel(tick.market, tick.symbol);
    const elapsed = Date.now() - (this.lastSent.get(channel) ?? 0);

    if (elapsed >= this.minIntervalMs && !this.timers.has(channel)) {
      this.send(channel, tick);
      return;
    }

    this.pending.set(channel, tick);
    if (this.timers.has(channel)) return;
    this.timers.set(
      channel,
      setTimeout(() => {
        this.timers.delete(channel);
        const latest = this.pending.get(channel);
        this.pending.delete(channel);
        if (latest) this.send(channel, latest);
      }, Math.max(0, this.minIntervalMs - elapsed)),
    );
  }

  stop(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.pending.clear();
  }

  private send(channel: string, tick: Tick): void {
    this.lastSent.set(channel, Date.now());
    this.publish(channel, JSON.stringify(tick));
  }
}
