'use client';

import { useEffect, useRef, useState } from 'react';
import { getAccessToken, onAuthChange } from './api';

type Handler = (data: any, message: any) => void;

function socketUrl(): string {
  if (process.env.NEXT_PUBLIC_WS_URL) return process.env.NEXT_PUBLIC_WS_URL;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}

/** One shared WebSocket for the whole app: reconnects with backoff and restores subscriptions and auth. */
class RealtimeClient {
  private socket?: WebSocket;
  private readonly handlers = new Map<string, Set<Handler>>();
  private attempts = 0;
  private started = false;
  private statusListeners = new Set<(connected: boolean) => void>();
  connected = false;

  start() {
    if (this.started) return;
    this.started = true;
    onAuthChange(() => this.authenticate());
    this.connect();
  }

  onStatus(listener: (connected: boolean) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  /** channel is "ticker:SPOT:BTCUSDT", "mark:BTCUSDT", or "user" for private events. */
  subscribe(channel: string, handler: Handler): () => void {
    this.start();
    let set = this.handlers.get(channel);
    if (!set) {
      this.handlers.set(channel, (set = new Set()));
      if (channel !== 'user') this.send({ op: 'subscribe', channels: [channel] });
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0) {
        this.handlers.delete(channel);
        if (channel !== 'user') this.send({ op: 'unsubscribe', channels: [channel] });
      }
    };
  }

  private connect() {
    const socket = new WebSocket(socketUrl());
    this.socket = socket;
    socket.onopen = () => {
      this.attempts = 0;
      this.setConnected(true);
      const channels = [...this.handlers.keys()].filter((c) => c !== 'user');
      if (channels.length > 0) this.send({ op: 'subscribe', channels });
      this.authenticate();
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (!message.channel) return;
      for (const handler of this.handlers.get(message.channel) ?? []) handler(message.data, message);
    };
    socket.onclose = () => {
      this.setConnected(false);
      const delay = Math.min(15_000, 500 * 2 ** this.attempts++);
      setTimeout(() => this.connect(), delay / 2 + (Math.random() * delay) / 2);
    };
    socket.onerror = () => socket.close();
  }

  private authenticate() {
    const token = getAccessToken();
    if (token) this.send({ op: 'auth', token });
  }

  private send(payload: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(payload));
  }

  private setConnected(value: boolean) {
    this.connected = value;
    for (const listener of this.statusListeners) listener(value);
  }
}

export const realtime = new RealtimeClient();

export function useChannel(channel: string | null, handler: Handler) {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!channel) return;
    return realtime.subscribe(channel, (data, message) => latest.current(data, message));
  }, [channel]);
}

export interface Ticker {
  bid: string;
  ask: string;
  time: number;
}

export function useTicker(market: 'SPOT' | 'FUTURES', symbol: string): Ticker | null {
  const [ticker, setTicker] = useState<Ticker | null>(null);
  useEffect(() => setTicker(null), [market, symbol]);
  useChannel(`ticker:${market}:${symbol}`, setTicker);
  return ticker;
}

export function useConnectionStatus(): boolean {
  const [connected, setConnected] = useState(realtime.connected);
  useEffect(() => {
    realtime.start();
    setConnected(realtime.connected);
    return realtime.onStatus(setConnected);
  }, []);
  return connected;
}
