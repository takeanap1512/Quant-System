import { Prisma } from '@qts/db';

type D = Prisma.Decimal;
const D = Prisma.Decimal;
const ZERO = new D(0);

export interface PositionState {
  /** Signed: positive long, negative short. */
  quantity: D;
  entryPrice: D;
  margin: D;
  leverage: number;
}

export interface FillInput {
  /** Signed: positive buys, negative sells. */
  delta: D;
  price: D;
  feeRate: D;
  maintenanceMarginRate: D;
}

export interface FillResult {
  position: PositionState;
  liquidationPrice: D | null;
  /** Quantity that reduced the existing position, and quantity that opened or extended one. */
  closedQuantity: D;
  openedQuantity: D;
  /** Margin returned from the closed part, and margin taken for the opened part. */
  marginReleased: D;
  marginAdded: D;
  /** Realized profit or loss of the closed part, never worse than minus the margin released. */
  realizedPnl: D;
  fee: D;
}

/**
 * Price at which an isolated position's margin plus unrealized PnL equals its maintenance margin.
 * Long:  margin + (P - entry) * q = mmr * P * q
 * Short: margin + (entry - P) * q = mmr * P * q
 */
export function liquidationPrice(position: PositionState, maintenanceMarginRate: D): D | null {
  if (position.quantity.isZero()) return null;
  const size = position.quantity.abs();
  const notional = position.entryPrice.mul(size);
  const price = position.quantity.gt(0)
    ? notional.minus(position.margin).div(size.mul(new D(1).minus(maintenanceMarginRate)))
    : notional.plus(position.margin).div(size.mul(new D(1).plus(maintenanceMarginRate)));
  return D.max(price, ZERO).toDecimalPlaces(10);
}

export function unrealizedPnl(position: PositionState, markPrice: D): D {
  return markPrice.minus(position.entryPrice).mul(position.quantity);
}

/**
 * Applies one fill to an isolated-margin, one-way position. A fill against the position closes
 * it first (pro-rata margin release, realized PnL); any remainder opens the opposite side.
 * Pure: no I/O, so every case is unit-testable.
 */
export function applyFill(current: PositionState, fill: FillInput): FillResult {
  const { delta, price, feeRate } = fill;
  const size = current.quantity.abs();
  const opposing = !current.quantity.isZero() && current.quantity.gt(0) !== delta.gt(0);
  const closedQuantity = opposing ? D.min(delta.abs(), size) : ZERO;
  const openedQuantity = delta.abs().minus(closedQuantity);

  let quantity = current.quantity;
  let entryPrice = current.entryPrice;
  let margin = current.margin;
  let marginReleased = ZERO;
  let marginAdded = ZERO;
  let realizedPnl = ZERO;
  let fee = ZERO;

  if (closedQuantity.gt(0)) {
    marginReleased = closedQuantity.eq(size)
      ? margin
      : margin.mul(closedQuantity).div(size).toDecimalPlaces(10, D.ROUND_DOWN);
    const direction = current.quantity.gt(0) ? 1 : -1;
    const rawPnl = price.minus(entryPrice).mul(closedQuantity).mul(direction).toDecimalPlaces(10, D.ROUND_DOWN);
    // Isolated margin: a position can lose its own margin, never the rest of the wallet.
    realizedPnl = D.max(rawPnl, marginReleased.negated());
    const closeFee = price.mul(closedQuantity).mul(feeRate).toDecimalPlaces(10, D.ROUND_DOWN);
    fee = fee.plus(D.min(closeFee, marginReleased.plus(realizedPnl)));

    margin = margin.minus(marginReleased);
    quantity = quantity.plus(delta.gt(0) ? closedQuantity : closedQuantity.negated());
    if (quantity.isZero()) entryPrice = ZERO;
  }

  if (openedQuantity.gt(0)) {
    marginAdded = price.mul(openedQuantity).div(current.leverage).toDecimalPlaces(10, D.ROUND_UP);
    fee = fee.plus(price.mul(openedQuantity).mul(feeRate).toDecimalPlaces(10, D.ROUND_DOWN));
    const existing = quantity.abs();
    entryPrice = existing
      .mul(entryPrice)
      .plus(openedQuantity.mul(price))
      .div(existing.plus(openedQuantity))
      .toDecimalPlaces(10);
    margin = margin.plus(marginAdded);
    quantity = quantity.plus(delta.gt(0) ? openedQuantity : openedQuantity.negated());
  }

  const position = { quantity, entryPrice, margin, leverage: current.leverage };
  return {
    position,
    liquidationPrice: liquidationPrice(position, fill.maintenanceMarginRate),
    closedQuantity,
    openedQuantity,
    marginReleased,
    marginAdded,
    realizedPnl,
    fee,
  };
}
