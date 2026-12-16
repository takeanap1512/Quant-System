-- CreateEnum
CREATE TYPE "WalletType" AS ENUM ('SPOT', 'FUTURES');

-- CreateEnum
CREATE TYPE "SystemAccountType" AS ENUM ('MINT', 'MARKET', 'FEE', 'FUNDING', 'INSURANCE');

-- CreateEnum
CREATE TYPE "Bucket" AS ENUM ('AVAILABLE', 'LOCKED');

-- CreateEnum
CREATE TYPE "LedgerEntryType" AS ENUM ('DEPOSIT', 'TRANSFER', 'ORDER_LOCK', 'ORDER_UNLOCK', 'TRADE_SETTLE', 'FEE', 'MARGIN', 'REALIZED_PNL', 'FUNDING', 'LIQUIDATION');

-- CreateEnum
CREATE TYPE "Market" AS ENUM ('SPOT', 'FUTURES');

-- CreateEnum
CREATE TYPE "OrderSide" AS ENUM ('BUY', 'SELL');

-- CreateEnum
CREATE TYPE "OrderType" AS ENUM ('LIMIT', 'MARKET');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ApiPermission" AS ENUM ('READ', 'TRADE');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "permissions" "ApiPermission"[],
    "ipWhitelist" TEXT[],
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "systemType" "SystemAccountType",
    "walletType" "WalletType" NOT NULL DEFAULT 'SPOT',
    "asset" TEXT NOT NULL,
    "available" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "locked" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntry" (
    "id" BIGSERIAL NOT NULL,
    "transactionId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "bucket" "Bucket" NOT NULL,
    "amount" DECIMAL(28,10) NOT NULL,
    "balanceAfter" DECIMAL(28,10) NOT NULL,
    "entryType" "LedgerEntryType" NOT NULL,
    "referenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SymbolConfig" (
    "id" TEXT NOT NULL,
    "market" "Market" NOT NULL,
    "symbol" TEXT NOT NULL,
    "baseAsset" TEXT NOT NULL,
    "quoteAsset" TEXT NOT NULL,
    "tickSize" DECIMAL(28,10) NOT NULL,
    "stepSize" DECIMAL(28,10) NOT NULL,
    "minNotional" DECIMAL(28,10) NOT NULL,
    "makerFeeRate" DECIMAL(10,6) NOT NULL,
    "takerFeeRate" DECIMAL(10,6) NOT NULL,
    "maintenanceMarginRate" DECIMAL(10,6) NOT NULL DEFAULT 0,
    "maxLeverage" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "SymbolConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "clientOrderId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "market" "Market" NOT NULL,
    "symbol" TEXT NOT NULL,
    "side" "OrderSide" NOT NULL,
    "type" "OrderType" NOT NULL,
    "price" DECIMAL(28,10),
    "quantity" DECIMAL(28,10) NOT NULL,
    "filledQuantity" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "avgFillPrice" DECIMAL(28,10),
    "lockedAmount" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "lockedAsset" TEXT,
    "reduceOnly" BOOLEAN NOT NULL DEFAULT false,
    "leverage" INTEGER,
    "status" "OrderStatus" NOT NULL DEFAULT 'OPEN',
    "rejectReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Trade" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "market" "Market" NOT NULL,
    "symbol" TEXT NOT NULL,
    "side" "OrderSide" NOT NULL,
    "price" DECIMAL(28,10) NOT NULL,
    "quantity" DECIMAL(28,10) NOT NULL,
    "fee" DECIMAL(28,10) NOT NULL,
    "feeAsset" TEXT NOT NULL,
    "isMaker" BOOLEAN NOT NULL,
    "realizedPnl" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Position" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "quantity" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "entryPrice" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "leverage" INTEGER NOT NULL DEFAULT 10,
    "margin" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "liquidationPrice" DECIMAL(28,10),
    "realizedPnl" DECIMAL(28,10) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Position_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundingPayment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "fundingRate" DECIMAL(18,10) NOT NULL,
    "markPrice" DECIMAL(28,10) NOT NULL,
    "quantity" DECIMAL(28,10) NOT NULL,
    "amount" DECIMAL(28,10) NOT NULL,
    "fundingTime" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FundingPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Liquidation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "quantity" DECIMAL(28,10) NOT NULL,
    "entryPrice" DECIMAL(28,10) NOT NULL,
    "markPrice" DECIMAL(28,10) NOT NULL,
    "marginLost" DECIMAL(28,10) NOT NULL,
    "toInsurance" DECIMAL(28,10) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Liquidation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_publicKey_key" ON "ApiKey"("publicKey");

-- CreateIndex
CREATE INDEX "ApiKey_userId_idx" ON "ApiKey"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_userId_walletType_asset_key" ON "Account"("userId", "walletType", "asset");

-- CreateIndex
CREATE UNIQUE INDEX "Account_systemType_asset_key" ON "Account"("systemType", "asset");

-- CreateIndex
CREATE INDEX "LedgerEntry_accountId_id_idx" ON "LedgerEntry"("accountId", "id");

-- CreateIndex
CREATE INDEX "LedgerEntry_transactionId_idx" ON "LedgerEntry"("transactionId");

-- CreateIndex
CREATE INDEX "LedgerEntry_referenceId_idx" ON "LedgerEntry"("referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "SymbolConfig_market_symbol_key" ON "SymbolConfig"("market", "symbol");

-- CreateIndex
CREATE INDEX "Order_status_market_symbol_idx" ON "Order"("status", "market", "symbol");

-- CreateIndex
CREATE INDEX "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_userId_clientOrderId_key" ON "Order"("userId", "clientOrderId");

-- CreateIndex
CREATE INDEX "Trade_userId_executedAt_idx" ON "Trade"("userId", "executedAt");

-- CreateIndex
CREATE INDEX "Trade_orderId_idx" ON "Trade"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Position_userId_symbol_key" ON "Position"("userId", "symbol");

-- CreateIndex
CREATE UNIQUE INDEX "FundingPayment_userId_symbol_fundingTime_key" ON "FundingPayment"("userId", "symbol", "fundingTime");

-- CreateIndex
CREATE INDEX "Liquidation_userId_createdAt_idx" ON "Liquidation"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntry" ADD CONSTRAINT "LedgerEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trade" ADD CONSTRAINT "Trade_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ledger guards (hand-written; Prisma cannot express these).

-- User-owned balances can never go negative. System accounts (userId IS NULL) may.
ALTER TABLE "Account" ADD CONSTRAINT "Account_user_balance_non_negative"
  CHECK ("userId" IS NULL OR ("available" >= 0 AND "locked" >= 0));

-- An account is owned by exactly one of: a user, or the system.
ALTER TABLE "Account" ADD CONSTRAINT "Account_single_owner"
  CHECK (("userId" IS NULL) <> ("systemType" IS NULL));

-- LedgerEntry is append-only.
CREATE FUNCTION ledger_entry_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'LedgerEntry is immutable: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "LedgerEntry_immutable"
  BEFORE UPDATE OR DELETE ON "LedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION ledger_entry_immutable();
