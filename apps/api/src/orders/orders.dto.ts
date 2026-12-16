import { Market, OrderSide, OrderStatus, OrderType } from '@qts/db';
import { Type } from 'class-transformer';
import { IsBoolean, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { DECIMAL_PATTERN } from '../wallet/wallet.dto';

export class PlaceOrderDto {
  /** Idempotency key chosen by the client, unique per user. */
  @IsString()
  @Matches(/^[A-Za-z0-9_.:-]{1,64}$/)
  clientOrderId: string;

  @IsEnum(Market)
  market: Market;

  @IsString()
  @MaxLength(20)
  symbol: string;

  @IsEnum(OrderSide)
  side: OrderSide;

  @IsEnum(OrderType)
  type: OrderType;

  /** Required for LIMIT, forbidden for MARKET. */
  @IsOptional()
  @IsString()
  @Matches(DECIMAL_PATTERN)
  price?: string;

  @IsString()
  @Matches(DECIMAL_PATTERN)
  quantity: string;

  /** Futures only: the order may shrink a position but never open or grow one. */
  @IsOptional()
  @IsBoolean()
  reduceOnly?: boolean;
}

export class ListOrdersDto {
  @IsOptional()
  @IsEnum(OrderStatus)
  status?: OrderStatus;

  @IsOptional()
  @IsEnum(Market)
  market?: Market;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
