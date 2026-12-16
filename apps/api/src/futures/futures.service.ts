import { BadRequestException, Injectable } from '@nestjs/common';
import { Bucket, LedgerEntryType, Market, OrderSide, OrderStatus, Prisma, SymbolConfig, SystemAccountType, WalletType } from '@qts/db';
import { LedgerLeg, LedgerService } from '../ledger/ledger.service';
import { MarketDataService } from '../market/market-data.service';
import { SymbolsService } from '../market/symbols.service';
import { PrismaService } from '../prisma/prisma.service';
import { applyFill, PositionState, unrealizedPnl } from './futures.math';

type Tx = Prisma.TransactionClient;

export const DEFAULT_LEVERAGE = 10;
export const MARGIN_ASSET = 'USDT';

const reject = (code: string, message: string) => new BadRequestException({ code, message });

export interface FuturesFill {
  orderId: string;
  userId: string;
  side: OrderSide;
  quantity: Prisma.Decimal;
  price: Prisma.Decimal;
  isMaker: boolean;
  reduceOnly: boolean;
  /** Order reservation to hand back in the same ledger transaction (resting orders). */
  releaseReservation?: Prisma.Decimal;
}

export interface LockedPosition extends PositionState {
  liquidationPrice: Prisma.Decimal | null;
  id: string;
  realizedPnl: Prisma.Decimal;
}

@Injectable()
export class FuturesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly symbols: SymbolsService,
    private readonly marketData: MarketDataService,
  ) {}

  /** Creates the position row if needed and locks it for the rest of the transaction. */
  async lockPosition(tx: Tx, userId: string, symbol: string): Promise<LockedPosition> {
    await tx.position.createMany({ data: [{ userId, symbol, leverage: DEFAULT_LEVERAGE }], skipDuplicates: true });
    const [row] = await tx.$queryRaw<LockedPosition[]>`
      SELECT id, quantity, "entryPrice", margin, leverage, "realizedPnl", "liquidationPrice"
      FROM "Position"
      WHERE "userId" = ${userId} AND symbol = ${symbol}
      FOR UPDATE`;
    return row;
  }

  /**
   * Applies one fill to the user's position inside the caller's transaction: moves margin
   * between AVAILABLE and LOCKED, pays realized PnL against the MARKET account, charges the fee,
   * and records the trade.
   *
   * Lock order, everywhere in the system: Position, then Order rows, then accounts in a single
   * ledger post. Keeping to it is what makes concurrent fills, cancels and liquidations deadlock-free.
   */
  async applyFill(tx: Tx, config: SymbolConfig, fill: FuturesFill, locked?: LockedPosition) {
    const position = locked ?? (await this.lockPosition(tx, fill.userId, config.symbol));
    const delta = fill.side === OrderSide.BUY ? fill.quantity : fill.quantity.negated();
    const result = applyFill(position, {
      delta,
      price: fill.price,
      feeRate: fill.isMaker ? config.makerFeeRate : config.takerFeeRate,
      maintenanceMarginRate: config.maintenanceMarginRate,
    });
    if (fill.reduceOnly && result.openedQuantity.gt(0)) {
      throw reject('REDUCE_ONLY_REJECTED', 'Reduce-only order would open or increase a position');
    }

    const user = await this.ledger.userAccountId(tx, fill.userId, WalletType.FUTURES, MARGIN_ASSET);
    const market = await this.ledger.systemAccountId(tx, SystemAccountType.MARKET, MARGIN_ASSET);
    const feeAccount = await this.ledger.systemAccountId(tx, SystemAccountType.FEE, MARGIN_ASSET);
    const { AVAILABLE, LOCKED } = Bucket;
    const netMargin = result.marginAdded.minus(result.marginReleased);
    const reservation = fill.releaseReservation ?? new Prisma.Decimal(0);
    const legs: LedgerLeg[] = [
      { accountId: user, bucket: LOCKED, amount: reservation.negated(), entryType: LedgerEntryType.ORDER_UNLOCK },
      { accountId: user, bucket: AVAILABLE, amount: reservation, entryType: LedgerEntryType.ORDER_UNLOCK },
      { accountId: user, bucket: AVAILABLE, amount: netMargin.negated() },
      { accountId: user, bucket: LOCKED, amount: netMargin },
      { accountId: user, bucket: AVAILABLE, amount: result.realizedPnl, entryType: LedgerEntryType.REALIZED_PNL },
      { accountId: market, bucket: AVAILABLE, amount: result.realizedPnl.negated(), entryType: LedgerEntryType.REALIZED_PNL },
      { accountId: user, bucket: AVAILABLE, amount: result.fee.negated(), entryType: LedgerEntryType.FEE },
      { accountId: feeAccount, bucket: AVAILABLE, amount: result.fee, entryType: LedgerEntryType.FEE },
    ];
    await this.ledger.post(tx, { entryType: LedgerEntryType.MARGIN, referenceId: fill.orderId, legs });

    await tx.position.update({
      where: { id: position.id },
      data: {
        quantity: result.position.quantity,
        entryPrice: result.position.entryPrice,
        margin: result.position.margin,
        liquidationPrice: result.liquidationPrice,
        realizedPnl: position.realizedPnl.plus(result.realizedPnl),
        version: { increment: 1 },
      },
    });

    return tx.trade.create({
      data: {
        orderId: fill.orderId,
        userId: fill.userId,
        market: Market.FUTURES,
        symbol: config.symbol,
        side: fill.side,
        price: fill.price,
        quantity: fill.quantity,
        fee: result.fee,
        feeAsset: MARGIN_ASSET,
        isMaker: fill.isMaker,
        realizedPnl: result.realizedPnl,
      },
    });
  }

  /** Leverage can only change while flat with no working orders, so one position never mixes leverages. */
  async setLeverage(userId: string, symbolInput: string, leverage: number) {
    const config = this.symbols.require(Market.FUTURES, symbolInput.toUpperCase());
    if (leverage < 1 || leverage > config.maxLeverage) {
      throw reject('INVALID_LEVERAGE', `Leverage must be between 1 and ${config.maxLeverage}`);
    }
    return this.ledger.transaction(async (tx) => {
      const position = await this.lockPosition(tx, userId, config.symbol);
      if (!position.quantity.isZero()) throw reject('POSITION_OPEN', 'Close the position before changing leverage');
      const working = await tx.order.count({
        where: { userId, market: Market.FUTURES, symbol: config.symbol, status: OrderStatus.OPEN },
      });
      if (working > 0) throw reject('ORDERS_OPEN', 'Cancel open orders before changing leverage');
      await tx.position.update({ where: { id: position.id }, data: { leverage } });
      return { symbol: config.symbol, leverage };
    });
  }

  async leverageFor(userId: string, symbol: string): Promise<number> {
    const position = await this.prisma.position.findUnique({
      where: { userId_symbol: { userId, symbol } },
      select: { leverage: true },
    });
    return position?.leverage ?? DEFAULT_LEVERAGE;
  }

  async positions(userId: string) {
    const rows = await this.prisma.position.findMany({ where: { userId }, orderBy: { symbol: 'asc' } });
    return rows.map((row) => {
      const mark = this.marketData.getMark(row.symbol)?.markPrice ?? null;
      return {
        symbol: row.symbol,
        quantity: row.quantity.toString(),
        entryPrice: row.entryPrice.toString(),
        leverage: row.leverage,
        margin: row.margin.toString(),
        liquidationPrice: row.liquidationPrice?.toString() ?? null,
        realizedPnl: row.realizedPnl.toString(),
        markPrice: mark?.toString() ?? null,
        unrealizedPnl: mark && !row.quantity.isZero() ? unrealizedPnl(row, mark).toString() : null,
      };
    });
  }
}
