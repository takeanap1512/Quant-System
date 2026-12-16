import { Controller, Get, Module } from '@nestjs/common';
import { FuturesModule } from '../futures/futures.module';
import { OrdersModule } from '../orders/orders.module';
import { AlertService } from './alert.service';
import { FundingService } from './funding.service';
import { LeaderboardService } from './leaderboard.service';
import { LiquidationService } from './liquidation.service';
import { ReconciliationService } from './reconciliation.service';

@Controller()
export class RiskController {
  constructor(private readonly leaderboard: LeaderboardService) {}

  @Get('leaderboard')
  top() {
    return this.leaderboard.top();
  }
}

@Module({
  imports: [FuturesModule, OrdersModule],
  controllers: [RiskController],
  providers: [AlertService, LiquidationService, FundingService, ReconciliationService, LeaderboardService],
  exports: [AlertService, LiquidationService, FundingService, ReconciliationService, LeaderboardService],
})
export class RiskModule {}
