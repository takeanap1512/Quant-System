import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../auth/jwt-auth.guard';
import { UserAuthGuard } from '../security/guards';
import { FuturesService } from './futures.service';

export class SetLeverageDto {
  @IsString()
  @MaxLength(20)
  symbol: string;

  @IsInt()
  @Min(1)
  @Max(125)
  leverage: number;
}

@Controller('futures')
@UseGuards(UserAuthGuard)
export class FuturesController {
  constructor(private readonly futures: FuturesService) {}

  @Get('positions')
  positions(@CurrentUser() user: AuthUser) {
    return this.futures.positions(user.id);
  }

  @Post('leverage')
  @HttpCode(200)
  setLeverage(@CurrentUser() user: AuthUser, @Body() dto: SetLeverageDto) {
    return this.futures.setLeverage(user.id, dto.symbol, dto.leverage);
  }
}
