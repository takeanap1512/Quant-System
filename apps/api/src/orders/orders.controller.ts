import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/jwt-auth.guard';
import { ORDER_RATE_LIMIT, RateLimit, UserAuthGuard } from '../security/guards';
import { ListOrdersDto, PlaceOrderDto } from './orders.dto';
import { OrdersService } from './orders.service';
import { MatchingEngineService } from './matching-engine.service';

@Controller()
@UseGuards(UserAuthGuard)
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly engine: MatchingEngineService,
  ) {}

  @Post('orders')
  @HttpCode(200)
  @RateLimit(ORDER_RATE_LIMIT)
  place(@CurrentUser() user: AuthUser, @Body() dto: PlaceOrderDto) {
    return this.orders.place(user.id, dto);
  }

  @Delete('orders/:id')
  @RateLimit(ORDER_RATE_LIMIT)
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.cancel(user.id, id);
  }

  @Get('orders/:id')
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.get(user.id, id);
  }

  @Get('orders')
  list(@CurrentUser() user: AuthUser, @Query() query: ListOrdersDto) {
    return this.orders.list(user.id, query);
  }

  @Get('trades')
  trades(@CurrentUser() user: AuthUser) {
    return this.orders.trades(user.id);
  }

  @Get('engine/stats')
  stats() {
    return this.engine.stats();
  }
}
