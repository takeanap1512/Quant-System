import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Sends operational alerts to Telegram when configured; always logs them. */
@Injectable()
export class AlertService {
  private readonly logger = new Logger(AlertService.name);

  constructor(private readonly config: ConfigService) {}

  async send(message: string): Promise<void> {
    this.logger.error(message);
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const chatId = this.config.get<string>('TELEGRAM_CHAT_ID');
    if (!token || !chatId) return;
    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: `[QTS] ${message}` }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch (error) {
      this.logger.warn(`Telegram alert not delivered: ${(error as Error).message}`);
    }
  }
}
