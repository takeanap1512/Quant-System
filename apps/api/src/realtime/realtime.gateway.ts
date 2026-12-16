import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ApiPermission } from '@qts/db';
import { WebSocket, WebSocketServer } from 'ws';
import { MarketDataService } from '../market/market-data.service';
import { ApiKeyAuthService } from '../security/api-key-auth.service';
import { EventsService } from './events.service';

export const WS_PATH = '/ws';

const TICKER_FLUSH_MS = 200;
const HEARTBEAT_MS = 30_000;
const MAX_CHANNELS = 50;
const CHANNEL_PATTERN = /^(ticker:(SPOT|FUTURES)|mark):[A-Z0-9]{3,20}$/;

interface Client {
  socket: WebSocket;
  channels: Set<string>;
  userId?: string;
  alive: boolean;
}

/**
 * WebSocket endpoint at /ws.
 *
 * Client -> server:
 *   {"op":"subscribe","channels":["ticker:SPOT:BTCUSDT","mark:BTCUSDT"]}
 *   {"op":"unsubscribe","channels":[...]}
 *   {"op":"auth","token":"<JWT access token>"}
 *   {"op":"auth","apiKey":"...","timestamp":"...","signature":"<HMAC of timestamp + GET + /ws>"}
 *   {"op":"ping"}
 * Server -> client:
 *   {"channel":"ticker:SPOT:BTCUSDT","data":{bid,ask,time}}   at most every 200ms per symbol
 *   {"channel":"mark:BTCUSDT","data":{markPrice,fundingRate,nextFundingTime}}
 *   {"channel":"user","type":"order"|"account","data":{...}}   after auth
 */
@Injectable()
export class RealtimeGateway implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly clients = new Set<Client>();
  private readonly dirtyTickers = new Set<string>();
  private server?: WebSocketServer;
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly marketData: MarketDataService,
    private readonly events: EventsService,
    private readonly jwt: JwtService,
    private readonly apiKeys: ApiKeyAuthService,
  ) {}

  onApplicationBootstrap() {
    this.server = new WebSocketServer({
      server: this.adapterHost.httpAdapter.getHttpServer(),
      path: WS_PATH,
      maxPayload: 4 * 1024,
    });
    this.server.on('connection', (socket, request) => this.accept(socket, request.socket.remoteAddress ?? ''));

    // Quotes arrive far faster than a screen can show them: send only the latest per symbol.
    this.marketData.onQuote((quote) => this.dirtyTickers.add(`ticker:${quote.market}:${quote.symbol}`));
    this.marketData.onMark((mark) =>
      this.broadcast(`mark:${mark.symbol}`, {
        markPrice: mark.markPrice.toString(),
        fundingRate: mark.fundingRate.toString(),
        nextFundingTime: mark.nextFundingTime,
      }),
    );
    this.events.subscribe((userId, event) => {
      const message = JSON.stringify({ channel: 'user', type: event.type, data: event.data });
      for (const client of this.clients) if (client.userId === userId) this.send(client, message);
    });

    this.timers = [setInterval(() => this.flushTickers(), TICKER_FLUSH_MS), setInterval(() => this.heartbeat(), HEARTBEAT_MS)];
    for (const timer of this.timers) timer.unref();
  }

  onApplicationShutdown() {
    for (const timer of this.timers) clearInterval(timer);
    for (const client of this.clients) client.socket.terminate();
    this.server?.close();
  }

  private accept(socket: WebSocket, ip: string): void {
    const client: Client = { socket, channels: new Set(), alive: true };
    this.clients.add(client);
    socket.on('pong', () => (client.alive = true));
    socket.on('close', () => this.clients.delete(client));
    socket.on('error', () => socket.terminate());
    socket.on('message', (raw) => {
      void this.handle(client, raw.toString(), ip).catch((error) =>
        this.reply(client, { error: (error as { response?: { code?: string } }).response?.code ?? 'BAD_REQUEST' }),
      );
    });
  }

  private async handle(client: Client, raw: string, ip: string): Promise<void> {
    const message = JSON.parse(raw) as Record<string, unknown>;
    const channels = Array.isArray(message.channels) ? message.channels.filter((c): c is string => typeof c === 'string') : [];

    switch (message.op) {
      case 'ping':
        return this.reply(client, { op: 'pong', time: Date.now() });

      case 'subscribe': {
        const accepted = channels.filter((c) => CHANNEL_PATTERN.test(c));
        for (const channel of accepted) {
          if (client.channels.size >= MAX_CHANNELS) break;
          client.channels.add(channel);
        }
        this.reply(client, { op: 'subscribed', channels: accepted });
        // Send the current state right away instead of waiting for the next change.
        for (const channel of accepted) if (channel.startsWith('ticker:')) this.sendTicker(channel, client);
        return;
      }

      case 'unsubscribe':
        for (const channel of channels) client.channels.delete(channel);
        return this.reply(client, { op: 'unsubscribed', channels });

      case 'auth': {
        if (typeof message.token === 'string') {
          const payload = await this.jwt.verifyAsync<{ sub: string }>(message.token).catch(() => null);
          if (!payload) return this.reply(client, { op: 'auth', ok: false, error: 'INVALID_TOKEN' });
          client.userId = payload.sub;
        } else {
          const user = await this.apiKeys.verify(
            {
              apiKey: String(message.apiKey ?? ''),
              signature: String(message.signature ?? ''),
              timestamp: String(message.timestamp ?? ''),
              method: 'GET',
              pathWithQuery: WS_PATH,
              body: '',
              ip,
            },
            ApiPermission.READ,
          );
          client.userId = user.id;
        }
        return this.reply(client, { op: 'auth', ok: true });
      }

      default:
        return this.reply(client, { error: 'UNKNOWN_OP' });
    }
  }

  private flushTickers(): void {
    for (const channel of this.dirtyTickers) this.sendTicker(channel);
    this.dirtyTickers.clear();
  }

  private sendTicker(channel: string, only?: Client): void {
    const [, market, symbol] = channel.split(':');
    const quote = this.marketData.get(market as 'SPOT' | 'FUTURES', symbol);
    if (!quote) return;
    const data = { bid: quote.bid.toString(), ask: quote.ask.toString(), time: quote.recvTs };
    if (only) this.send(only, JSON.stringify({ channel, data }));
    else this.broadcast(channel, data);
  }

  private broadcast(channel: string, data: unknown): void {
    let message: string | undefined;
    for (const client of this.clients) {
      if (!client.channels.has(channel)) continue;
      this.send(client, (message ??= JSON.stringify({ channel, data })));
    }
  }

  private reply(client: Client, payload: unknown): void {
    this.send(client, JSON.stringify(payload));
  }

  private send(client: Client, message: string): void {
    // Drop updates for clients that cannot keep up rather than buffering without bound.
    if (client.socket.readyState !== WebSocket.OPEN || client.socket.bufferedAmount > 1_000_000) return;
    client.socket.send(message);
  }

  private heartbeat(): void {
    for (const client of this.clients) {
      if (!client.alive) {
        client.socket.terminate();
        continue;
      }
      client.alive = false;
      client.socket.ping();
    }
  }
}
