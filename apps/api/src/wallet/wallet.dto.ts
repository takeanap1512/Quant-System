import { WalletType } from '@qts/db';
import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

/** Positive decimal string with at most 10 fractional digits. Amounts are never sent as JSON numbers. */
export const DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,17})(?:\.\d{1,10})?$/;

export class TransferDto {
  @IsEnum(WalletType)
  from: WalletType;

  @IsEnum(WalletType)
  to: WalletType;

  @IsString()
  @MaxLength(16)
  asset: string;

  @IsString()
  @Matches(DECIMAL_PATTERN)
  amount: string;
}

export class LedgerQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** Return entries with id lower than this cursor. */
  @IsOptional()
  @IsString()
  @Matches(/^\d+$/)
  before?: string;
}
