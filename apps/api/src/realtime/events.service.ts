import { Injectable, Logger } from '@nestjs/common';

/**
 * Private events pushed to a user's WebSocket connections.
 *  - order:   an order was placed, filled, cancelled or expired (data is the order view or its id + status)
 *  - account: balances or positions changed; clients refetch them over REST
 */
export interface UserEvent {
  type: 'order' | 'account';
  data: Record<string, unknown>;
}

type Listener = (userId: string, event: UserEvent) => void;

/** In-process bus between the trading services and the WebSocket gateway. */
@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);
  private readonly listeners: Listener[] = [];

  subscribe(listener: Listener): void {
    this.listeners.push(listener);
  }

  /** Never throws: a broken socket must not fail a trade that has already committed. */
  emit(userId: string, event: UserEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(userId, event);
      } catch (error) {
        this.logger.warn(`Event listener failed: ${(error as Error).message}`);
      }
    }
  }

  /** Convenience for the usual pair after a trade: the order changed, and so did the account. */
  orderChanged(userId: string, order: Record<string, unknown>): void {
    this.emit(userId, { type: 'order', data: order });
    this.emit(userId, { type: 'account', data: { reason: 'order' } });
  }
}
