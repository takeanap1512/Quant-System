import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  // rawBody: HMAC signatures are computed over the exact bytes the client sent.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  // One reverse proxy (Caddy) sits in front; trust its X-Forwarded-For for IP allow-lists.
  app.set('trust proxy', 1);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();

  const origins = (process.env.CORS_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  if (origins.length > 0) app.enableCors({ origin: origins });

  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle('QTS Paper Trading API')
      .setDescription(
        'Web clients send "Authorization: Bearer <access token>". Bots send X-API-KEY, X-TIMESTAMP (ms) and ' +
          'X-SIGNATURE = hex HMAC-SHA256(secret, timestamp + METHOD + path?query + body). ' +
          'Amounts and prices are decimal strings. Realtime data: WebSocket at /ws.',
      )
      .setVersion('1.0')
      .addBearerAuth()
      .addApiKey({ type: 'apiKey', in: 'header', name: 'X-API-KEY' })
      .build(),
  );
  SwaggerModule.setup('api/docs', app, document);

  await app.listen(Number(process.env.API_PORT ?? 4000));
}

void bootstrap();
