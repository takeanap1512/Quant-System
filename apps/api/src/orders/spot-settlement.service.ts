import { Injectable } from '@nestjs/common';
import { Bucket, LedgerEntryType, Market, OrderSide, Prisma, SymbolConfig, SystemAccountType, WalletType } from '@qts/db';
import { LedgerService } from '../ledger/ledger.service';

export interface SpotFill {
  orderId: string;
  userId: string;
  side: OrderSide;
  quantity: Prisma.Decimal;
  price: Prisma.Decimal;
  isMaker: boolean;
  /** True when the funds were reserved at placement (resting limit order). */
  fromLocked: boolean;
}

@Injectable()
export class SpotSettlementService {
  constructor(private readonly ledger: LedgerService) {}

  /**
   * Settles one full fill against the MARKET system account inside the caller's transaction.
   * The fee is charged in the asset the user receives: base for buys, quote for sells.
   */
  async settle(tx: Prisma.TransactionClient, config: SymbolConfig, fill: SpotFill) {
    const { baseAsset, quoteAsset } = config;
    const notional = fill.price.mul(fill.quantity);
    const rate = fill.isMaker ? config.makerFeeRate : config.takerFeeRate;
    const isBuy = fill.side === OrderSide.BUY;
    const feeAsset = isBuy ? baseAsset : quoteAsset;
    const fee = (isBuy ? fill.quantity : notional).mul(rate).toDecimalPlaces(10, Prisma.Decimal.ROUND_DOWN);

    const userAccounts = await this.ledger.userAccountIds(tx, fill.userId, WalletType.SPOT, [baseAsset, quoteAsset]);
    const userBase = userAccounts.get(baseAsset)!;
    const userQuote = userAccounts.get(quoteAsset)!;
    const marketBase = await this.ledger.systemAccountId(tx, SystemAccountType.MARKET, baseAsset);
    const marketQuote = await this.ledger.systemAccountId(tx, SystemAccountType.MARKET, quoteAsset);
    const feeAccount = await this.ledger.systemAccountId(tx, SystemAccountType.FEE, feeAsset);

    const source = fill.fromLocked ? Bucket.LOCKED : Bucket.AVAILABLE;
    const A = Bucket.AVAILABLE;
    const legs = isBuy
      ? [
          { accountId: userQuote, bucket: source, amount: notional.negated() },
          { accountId: marketQuote, bucket: A, amount: notional },
          { accountId: marketBase, bucket: A, amount: fill.quantity.negated() },
          { accountId: userBase, bucket: A, amount: fill.quantity },
          { accountId: userBase, bucket: A, amount: fee.negated(), entryType: LedgerEntryType.FEE },
          { accountId: feeAccount, bucket: A, amount: fee, entryType: LedgerEntryType.FEE },
        ]
      : [
          { accountId: userBase, bucket: source, amount: fill.quantity.negated() },
          { accountId: marketBase, bucket: A, amount: fill.quantity },
          { accountId: marketQuote, bucket: A, amount: notional.negated() },
          { accountId: userQuote, bucket: A, amount: notional },
          { accountId: userQuote, bucket: A, amount: fee.negated(), entryType: LedgerEntryType.FEE },
          { accountId: feeAccount, bucket: A, amount: fee, entryType: LedgerEntryType.FEE },
        ];

    await this.ledger.post(tx, { entryType: LedgerEntryType.TRADE_SETTLE, referenceId: fill.orderId, legs });

    return tx.trade.create({
      data: {
        orderId: fill.orderId,
        userId: fill.userId,
        market: Market.SPOT,
        symbol: config.symbol,
        side: fill.side,
        price: fill.price,
        quantity: fill.quantity,
        fee,
        feeAsset,
        isMaker: fill.isMaker,
      },
    });
  }
}
