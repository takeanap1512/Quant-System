import { Body, Controller, Get, HttpCode, Post, Query, UseGuards } from '@nestjs/common';
import { AuthUser, CurrentUser } from '../auth/jwt-auth.guard';
import { UserAuthGuard } from '../security/guards';
import { LedgerQueryDto, TransferDto } from './wallet.dto';
import { WalletService } from './wallet.service';

@Controller('wallet')
@UseGuards(UserAuthGuard)
export class WalletController {
  constructor(private readonly wallet: WalletService) {}

  @Get('balances')
  balances(@CurrentUser() user: AuthUser) {
    return this.wallet.balances(user.id);
  }

  @Post('transfer')
  @HttpCode(200)
  transfer(@CurrentUser() user: AuthUser, @Body() dto: TransferDto) {
    return this.wallet.transfer(user.id, dto.from, dto.to, dto.asset.toUpperCase(), dto.amount);
  }

  @Get('ledger')
  ledger(@CurrentUser() user: AuthUser, @Query() query: LedgerQueryDto) {
    return this.wallet.ledgerHistory(user.id, query.limit, query.before);
  }
}
