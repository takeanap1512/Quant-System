"""Minimal trading bot for the QTS paper-trading API.

Shows how to sign requests, then: reads balances, rests a limit order far below the
market, lists open orders, and cancels it. A market order is attempted last and needs
the market-data worker to be running.

Setup:
    pip install requests
    Create an API key with READ and TRADE permission in the web app, then:

    export QTS_API_URL=http://localhost:4000     (default)
    export QTS_API_KEY=<public key>
    export QTS_API_SECRET=<secret, shown once at creation>
    python examples/bot.py
"""

import hashlib
import hmac
import json
import os
import sys
import time
import uuid

import requests

API_URL = os.environ.get("QTS_API_URL", "http://localhost:4000").rstrip("/")
API_KEY = os.environ.get("QTS_API_KEY", "")
API_SECRET = os.environ.get("QTS_API_SECRET", "")


class ApiError(Exception):
    def __init__(self, status, body):
        super().__init__(f"HTTP {status}: {body}")
        self.status = status
        self.code = body.get("code") if isinstance(body, dict) else None


def call(method, path, payload=None):
    """Sends one signed request. `path` includes the /api prefix and any query string.

    Signature = hex HMAC-SHA256(secret, timestamp + METHOD + path + body).
    The body that is signed must be byte-for-byte the body that is sent, so it is
    serialized once here and passed to requests as raw data.
    The timestamp must be within 5 seconds of server time, and each signature is
    accepted only once.
    """
    body = json.dumps(payload, separators=(",", ":")) if payload is not None else ""
    timestamp = str(int(time.time() * 1000))
    message = f"{timestamp}{method.upper()}{path}{body}"
    signature = hmac.new(API_SECRET.encode(), message.encode(), hashlib.sha256).hexdigest()

    response = requests.request(
        method,
        API_URL + path,
        data=body or None,
        headers={
            "X-API-KEY": API_KEY,
            "X-TIMESTAMP": timestamp,
            "X-SIGNATURE": signature,
            "Content-Type": "application/json",
        },
        timeout=10,
    )
    data = response.json() if response.content else None
    if not response.ok:
        raise ApiError(response.status_code, data)
    return data


def place_order(symbol, side, order_type, quantity, price=None, market="SPOT", reduce_only=False):
    """Prices and quantities are decimal strings. clientOrderId makes retries safe:
    sending the same id again returns the original order instead of creating a second one."""
    order = {
        "clientOrderId": f"bot-{uuid.uuid4().hex[:20]}",
        "market": market,
        "symbol": symbol,
        "side": side,
        "type": order_type,
        "quantity": quantity,
    }
    if price is not None:
        order["price"] = price
    if reduce_only:
        order["reduceOnly"] = True
    return call("POST", "/api/orders", order)


def main():
    if not API_KEY or not API_SECRET:
        sys.exit("Set QTS_API_KEY and QTS_API_SECRET first (see the docstring at the top of this file).")

    print("Balances:")
    for balance in call("GET", "/api/wallet/balances"):
        print(f"  {balance['walletType']:8} {balance['asset']:5} available={balance['available']} locked={balance['locked']}")

    order = place_order("BTCUSDT", "BUY", "LIMIT", quantity="0.001", price="10000.00")
    print(f"Placed limit order {order['id']}: {order['status']}")

    open_orders = call("GET", "/api/orders?status=OPEN")
    print(f"Open orders: {len(open_orders)}")

    canceled = call("DELETE", f"/api/orders/{order['id']}")
    print(f"Canceled order {canceled['id']}: {canceled['status']}")

    try:
        filled = place_order("BTCUSDT", "BUY", "MARKET", quantity="0.001")
        print(f"Market order filled at {filled['avgFillPrice']}")
    except ApiError as error:
        if error.code != "NO_MARKET_DATA":
            raise
        print("Market order skipped: no live price (start the market-data worker).")


if __name__ == "__main__":
    main()
