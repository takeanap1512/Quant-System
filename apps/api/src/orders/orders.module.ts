import { Module } from '@nestjs/common';
import { FuturesModule } from '../futures/futures.module';
import { MatchingEngineService } from './matching-engine.service';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { SpotSettlementService } from './spot-settlement.service';

@Module({
  imports: [FuturesModule],
  controllers: [OrdersController],
  providers: [OrdersService, MatchingEngineService, SpotSettlementService],
  exports: [OrdersService, MatchingEngineService],
})
export class OrdersModule {}
