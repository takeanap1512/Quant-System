import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Market, Order, OrderSide, OrderStatus, OrderType, Prisma, WalletType } from '@qts/db';
import { FuturesService, MARGIN_ASSET } from '../futures/futures.service';
import { LedgerService } from '../ledger/ledger.service';
import { MarketDataService } from '../market/market-data.service';
import { SymbolsService } from '../market/symbols.service';
import { PrismaService } from '../prisma/prisma.service';
import { EventsService } from '../realtime/events.service';
import { MatchingEngineService } from './matching-engine.service';
import { ListOrdersDto, PlaceOrderDto } from './orders.dto';
import { toRestingOrder } from './price-book';
import { SpotSettlementService } from './spot-settlement.service';

const reject = (code: string, message: string) => new BadRequestException({ code, message });

export function toOrderView(order: Order) {
  return {
    id: order.id,
    clientOrderId: order.clientOrderId,
    market: order.market,
    symbol: order.symbol,
    side: order.side,
    type: order.type,
    price: order.price?.toString() ?? null,
    quantity: order.quantity.toString(),
    filledQuantity: order.filledQuantity.toString(),
    avgFillPrice: order.avgFillPrice?.toString() ?? null,
    reduceOnly: order.reduceOnly,
    status: order.status,
    rejectReason: order.rejectReason,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly symbols: SymbolsService,
    private readonly marketData: MarketDataService,
    private readonly spotSettlement: SpotSettlementService,
    private readonly futures: FuturesService,
    private readonly engine: MatchingEngineService,
    private readonly events: EventsService,
  ) {}

  async place(userId: string, dto: PlaceOrderDto) {
    // Idempotency: a repeated clientOrderId returns the original order and moves no money.
    const existing = await this.findByClientOrderId(userId, dto.clientOrderId);
    if (existing) return toOrderView(existing);

    const symbol = dto.symbol.toUpperCase();
    const config = this.symbols.require(dto.market, symbol);
    const isSpot = dto.market === Market.SPOT;
    const isBuy = dto.side === OrderSide.BUY;
    const reduceOnly = dto.reduceOnly ?? false;
    if (isSpot && reduceOnly) throw reject('INVALID_ORDER', 'reduceOnly applies to futures orders only');

    const quantity = new Prisma.Decimal(dto.quantity);
    if (!quantity.gt(0) || !quantity.mod(config.stepSize).isZero()) {
      throw reject('INVALID_QUANTITY', `Quantity must be a positive multiple of ${config.stepSize}`);
    }

    let limitPrice: Prisma.Decimal | null = null;
    if (dto.type === OrderType.LIMIT) {
      if (!dto.price) throw reject('INVALID_PRICE', 'Limit orders require a price');
      limitPrice = new Prisma.Decimal(dto.price);
      if (!limitPrice.gt(0) || !limitPrice.mod(config.tickSize).isZero()) {
        throw reject('INVALID_PRICE', `Price must be a positive multiple of ${config.tickSize}`);
      }
    } else if (dto.price !== undefined) {
      throw reject('INVALID_PRICE', 'Market orders must not carry a price');
    }

    // Market orders, and limit orders that already cross the quote, execute now as taker.
    const quote = this.marketData.getFresh(dto.market, symbol);
    let fillPrice: Prisma.Decimal | null = null;
    if (dto.type === OrderType.MARKET) {
      if (!quote) throw new ServiceUnavailableException({ code: 'NO_MARKET_DATA', message: 'No live price for this symbol' });
      fillPrice = isBuy ? quote.ask : quote.bid;
    } else if (quote && (isBuy ? limitPrice!.gte(quote.ask) : limitPrice!.lte(quote.bid))) {
      fillPrice = isBuy ? quote.ask : quote.bid;
    }

    const notional = (fillPrice ?? limitPrice!).mul(quantity);
    if (notional.lt(config.minNotional) && !reduceOnly) {
      throw reject('MIN_NOTIONAL', `Order value must be at least ${config.minNotional} ${config.quoteAsset}`);
    }

    const leverage = isSpot ? null : await this.futures.leverageFor(userId, symbol);
    const base = {
      clientOrderId: dto.clientOrderId,
      userId,
      market: dto.market,
      symbol,
      side: dto.side,
      type: dto.type,
      price: limitPrice,
      quantity,
      reduceOnly,
      leverage,
    };

    let order: Order;
    try {
      order = await this.ledger.transaction(async (tx) => {
        if (fillPrice) {
          const created = await tx.order.create({
            data: { ...base, status: OrderStatus.FILLED, filledQuantity: quantity, avgFillPrice: fillPrice },
          });
          const fill = { orderId: created.id, userId, side: dto.side, quantity, price: fillPrice, isMaker: false };
          if (isSpot) await this.spotSettlement.settle(tx, config, { ...fill, fromLocked: false });
          else await this.futures.applyFill(tx, config, { ...fill, reduceOnly });
          return created;
        }

        // Resting limit order: reserve what the fill will consume.
        let lockedAsset: string;
        let lockedAmount: Prisma.Decimal;
        if (isSpot) {
          lockedAsset = isBuy ? config.quoteAsset : config.baseAsset;
          lockedAmount = isBuy ? notional : quantity;
        } else {
          // Initial margin plus the maker fee. A reduce-only order frees margin, so it reserves nothing.
          lockedAsset = MARGIN_ASSET;
          lockedAmount = reduceOnly
            ? new Prisma.Decimal(0)
            : notional.div(leverage!).plus(notional.mul(config.makerFeeRate)).toDecimalPlaces(10, Prisma.Decimal.ROUND_UP);
          if (reduceOnly) {
            const position = await this.futures.lockPosition(tx, userId, symbol);
            const reduces = !position.quantity.isZero() && position.quantity.gt(0) !== isBuy;
            if (!reduces || quantity.gt(position.quantity.abs())) {
              throw reject('REDUCE_ONLY_REJECTED', 'Reduce-only order would open or increase a position');
            }
          }
        }
        const created = await tx.order.create({ data: { ...base, lockedAsset, lockedAmount } });
        if (lockedAmount.gt(0)) {
          const wallet = isSpot ? WalletType.SPOT : WalletType.FUTURES;
          const accountId = await this.ledger.userAccountId(tx, userId, wallet, lockedAsset);
          await this.ledger.lock(tx, accountId, lockedAmount, created.id);
        }
        return created;
      });
    } catch (error) {
      // Lost a race against an identical concurrent request: return the winner.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await this.findByClientOrderId(userId, dto.clientOrderId);
        if (winner) return toOrderView(winner);
      }
      throw error;
    }

    if (order.status === OrderStatus.OPEN) this.engine.add(toRestingOrder(order));
    const view = toOrderView(order);
    this.events.orderChanged(userId, view);
    return view;
  }

  async cancel(userId: string, orderId: string) {
    const order = await this.ledger.transaction(async (tx) => {
      const claimed = await tx.order.updateMany({
        where: { id: orderId, userId, status: OrderStatus.OPEN },
        data: { status: OrderStatus.CANCELED },
      });
      const current = await tx.order.findFirst({ where: { id: orderId, userId } });
      if (!current) throw new NotFoundException('Order not found');
      if (claimed.count !== 1) throw reject('ORDER_NOT_OPEN', `Order is already ${current.status}`);

      if (current.lockedAsset && current.lockedAmount.gt(0)) {
        const wallet = current.market === Market.SPOT ? WalletType.SPOT : WalletType.FUTURES;
        const accountId = await this.ledger.userAccountId(tx, userId, wallet, current.lockedAsset);
        await this.ledger.unlock(tx, accountId, current.lockedAmount, current.id);
      }
      return current;
    });
    this.engine.remove(order.market, order.symbol, order.id);
    const view = toOrderView(order);
    this.events.orderChanged(userId, view);
    return view;
  }

  async get(userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, userId } });
    if (!order) throw new NotFoundException('Order not found');
    return toOrderView(order);
  }

  async list(userId: string, query: ListOrdersDto) {
    const orders = await this.prisma.order.findMany({
      where: { userId, status: query.status, market: query.market },
      orderBy: { createdAt: 'desc' },
      take: query.limit ?? 50,
    });
    return orders.map(toOrderView);
  }

  async trades(userId: string, limit = 50) {
    const trades = await this.prisma.trade.findMany({
      where: { userId },
      orderBy: { executedAt: 'desc' },
      take: limit,
    });
    return trades.map((trade) => ({
      id: trade.id,
      orderId: trade.orderId,
      market: trade.market,
      symbol: trade.symbol,
      side: trade.side,
      price: trade.price.toString(),
      quantity: trade.quantity.toString(),
      fee: trade.fee.toString(),
      feeAsset: trade.feeAsset,
      isMaker: trade.isMaker,
      realizedPnl: trade.realizedPnl.toString(),
      executedAt: trade.executedAt,
    }));
  }

  private findByClientOrderId(userId: string, clientOrderId: string) {
    return this.prisma.order.findUnique({ where: { userId_clientOrderId: { userId, clientOrderId } } });
  }
}
