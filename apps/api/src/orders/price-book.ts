import { Market, Order, OrderSide, Prisma } from '@qts/db';

export interface RestingOrder {
  id: string;
  userId: string;
  market: Market;
  symbol: string;
  side: OrderSide;
  price: Prisma.Decimal;
  quantity: Prisma.Decimal;
  /** Funds reserved at placement, released or consumed when the order fills. */
  lockedAmount: Prisma.Decimal;
  reduceOnly: boolean;
}

export function toRestingOrder(order: Order): RestingOrder {
  return {
    id: order.id,
    userId: order.userId,
    market: order.market,
    symbol: order.symbol,
    side: order.side,
    price: order.price!,
    quantity: order.quantity,
    lockedAmount: order.lockedAmount,
    reduceOnly: order.reduceOnly,
  };
}

/**
 * Resting limit orders for one symbol, kept sorted so a tick only inspects the best-priced
 * order on each side: buys from highest price down, sells from lowest price up.
 */
export class PriceBook {
  private readonly buys: RestingOrder[] = [];
  private readonly sells: RestingOrder[] = [];

  get size(): number {
    return this.buys.length + this.sells.length;
  }

  add(order: RestingOrder): void {
    const side = order.side === OrderSide.BUY ? this.buys : this.sells;
    const before = (a: RestingOrder, b: RestingOrder) =>
      order.side === OrderSide.BUY ? a.price.gt(b.price) : a.price.lt(b.price);

    // First index whose order does not rank strictly ahead of the new one keeps time priority.
    let low = 0;
    let high = side.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (before(order, side[mid])) high = mid;
      else low = mid + 1;
    }
    side.splice(low, 0, order);
  }

  remove(id: string): boolean {
    for (const side of [this.buys, this.sells]) {
      const index = side.findIndex((order) => order.id === id);
      if (index >= 0) {
        side.splice(index, 1);
        return true;
      }
    }
    return false;
  }

  /** Removes and returns every order the quote crosses: buys at or above ask, sells at or below bid. */
  takeCrossed(bid: Prisma.Decimal, ask: Prisma.Decimal): RestingOrder[] {
    let buyCount = 0;
    while (buyCount < this.buys.length && this.buys[buyCount].price.gte(ask)) buyCount++;
    let sellCount = 0;
    while (sellCount < this.sells.length && this.sells[sellCount].price.lte(bid)) sellCount++;
    if (buyCount === 0 && sellCount === 0) return [];
    return [...this.buys.splice(0, buyCount), ...this.sells.splice(0, sellCount)];
  }
}
