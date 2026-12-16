import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { Market, Prisma, SymbolConfig } from '@qts/db';
import { LedgerService } from '../ledger/ledger.service';
import { PrismaService } from '../prisma/prisma.service';

const spot = (base: string, stepSize: string): Prisma.SymbolConfigCreateManyInput => ({
  market: Market.SPOT,
  symbol: `${base}USDT`,
  baseAsset: base,
  quoteAsset: 'USDT',
  tickSize: '0.01',
  stepSize,
  minNotional: '5',
  makerFeeRate: '0.001',
  takerFeeRate: '0.001',
});

/** USDT-margined perpetual. Initial margin at max leverage (5%) stays well above maintenance (0.5%). */
const futures = (base: string, tickSize: string, stepSize: string): Prisma.SymbolConfigCreateManyInput => ({
  market: Market.FUTURES,
  symbol: `${base}USDT`,
  baseAsset: base,
  quoteAsset: 'USDT',
  tickSize,
  stepSize,
  minNotional: '5',
  makerFeeRate: '0.0002',
  takerFeeRate: '0.0005',
  maintenanceMarginRate: '0.005',
  maxLeverage: 20,
});

const DEFAULT_SYMBOLS = [
  spot('BTC', '0.00001'),
  spot('ETH', '0.0001'),
  spot('SOL', '0.001'),
  spot('BNB', '0.001'),
  futures('BTC', '0.1', '0.001'),
  futures('ETH', '0.01', '0.001'),
  futures('SOL', '0.01', '0.01'),
  futures('BNB', '0.01', '0.01'),
];

/** In-memory copy of SymbolConfig. Trading rules are read on every order, so they are not queried per request. */
@Injectable()
export class SymbolsService implements OnModuleInit {
  private readonly configs = new Map<string, SymbolConfig>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
  ) {}

  async onModuleInit() {
    await this.prisma.symbolConfig.createMany({ data: DEFAULT_SYMBOLS, skipDuplicates: true });
    await this.reload();
  }

  async reload(): Promise<void> {
    const rows = await this.prisma.symbolConfig.findMany({ where: { enabled: true } });
    this.configs.clear();
    for (const row of rows) this.configs.set(`${row.market}:${row.symbol}`, row);
    const assets = new Set(rows.flatMap((row) => [row.baseAsset, row.quoteAsset]));
    await this.ledger.ensureSystemAccounts([...assets]);
  }

  list(): SymbolConfig[] {
    return [...this.configs.values()];
  }

  require(market: Market, symbol: string): SymbolConfig {
    const config = this.configs.get(`${market}:${symbol}`);
    if (!config) throw new BadRequestException({ code: 'UNKNOWN_SYMBOL', message: `Unknown symbol ${symbol}` });
    return config;
  }
}
