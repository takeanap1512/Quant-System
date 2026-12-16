import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { resolve } from 'path';
import { ApiKeysModule } from './api-keys/api-keys.module';
import { AuthModule } from './auth/auth.module';
import { HealthController } from './health.controller';
import { LedgerModule } from './ledger/ledger.module';
import { FuturesModule } from './futures/futures.module';
import { MarketModule } from './market/market.module';
import { OrdersModule } from './orders/orders.module';
import { RealtimeModule } from './realtime/realtime.module';
import { RiskModule } from './risk/risk.module';
import { SecurityModule } from './security/security.module';
import { PrismaModule } from './prisma/prisma.module';
import { WalletModule } from './wallet/wallet.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: [resolve(__dirname, '../../../.env'), '.env'],
    }),
    PrismaModule,
    SecurityModule,
    RealtimeModule,
    LedgerModule,
    AuthModule,
    ApiKeysModule,
    WalletModule,
    MarketModule,
    FuturesModule,
    OrdersModule,
    RiskModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
