import { clampLot, roundPrice, XAU_SPECS } from '../config.js';
import { aggregateCandles } from '../engine/indicators.js';

/**
 * Local MT5 HTTP Bridge Adapter (FREE, zero third-party fees)
 * Pairs with mql5/XAU_MT5_HTTPBridge.mq5 running inside MetaTrader 5.
 *
 * Flow:
 *  1. MT5 EA posts live account/quote/positions snapshot to POST /api/bridge/heartbeat
 *  2. MT5 EA receives any queued trade commands in the response
 *  3. MT5 EA executes orders in real/demo MT5 and reports results back
 */
export class MT5BridgeAdapter {
  constructor(options = {}) {
    this.name = 'MT5 Local Bridge EA (Gratis)';
    this.mode = 'mt5-bridge';
    this.secret = options.secret || 'xau-local-secret-change-me';
    this.symbol = options.symbol || 'XAUUSD';

    this.lastHeartbeatAt = 0;
    this.commandQueue = [];
    this.nextCmdId = 1;

    this.state = {
      account: {
        id: 'WAITING-MT5-EA',
        broker: 'Menunggu XAU_MT5_HTTPBridge.mq5...',
        currency: 'USD',
        accountType: 'mt5-bridge',
        leverage: 100,
        balance: 0,
        equity: 0,
        floatingProfit: 0,
        usedMargin: 0,
        freeMargin: 0,
        marginLevel: 0,
        marginCall: false,
        dailyPnL: 0,
        dailyPnLPct: 0,
        stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, profitFactor: 0, netClosedPnL: 0 },
      },
      quote: {
        symbol: this.symbol,
        bid: 0,
        ask: 0,
        mid: 0,
        spread: 0,
        spreadPoints: 0,
        timestamp: Date.now(),
        regime: 'bridge',
      },
      positions: [],
      pendingOrders: [],
      history: [],
      m1Candles: [],
      tfCandles: { M1: [], M5: [], M15: [], H1: [] },
    };
  }

  configure({ secret, symbol } = {}) {
    if (secret) this.secret = String(secret).trim();
    if (symbol) this.symbol = String(symbol).trim();
  }

  getPublicConfig() {
    return {
      configured: Boolean(this.secret),
      symbol: this.symbol,
      connected: this.isConnected(),
      lastHeartbeatAgoSec: this.lastHeartbeatAt ? Math.round((Date.now() - this.lastHeartbeatAt) / 1000) : null,
    };
  }

  isConnected() {
    return this.lastHeartbeatAt > 0 && Date.now() - this.lastHeartbeatAt < 10000;
  }

  async testConnection() {
    if (!this.isConnected()) {
      return {
        ok: false,
        error:
          'Belum menerima heartbeat dari MetaTrader 5. Pastikan mql5/XAU_MT5_HTTPBridge.mq5 sudah dipasang di chart XAUUSD dan URL http://127.0.0.1:3456 diizinkan di MT5 Options -> Expert Advisors -> Allow WebRequest.',
      };
    }
    return { ok: true, message: `Terhubung ke MT5 Bridge (${this.state.account.broker})` };
  }

  // Called by POST /api/bridge/heartbeat from MT5 EA
  handleHeartbeat(secretHeader, payload) {
    if (secretHeader !== this.secret) {
      throw new Error('Bridge secret tidak cocok.');
    }
    this.lastHeartbeatAt = Date.now();
    if (payload.account) {
      this.state.account = { ...this.state.account, ...payload.account };
    }
    if (payload.quote) {
      const bid = roundPrice(payload.quote.bid);
      const ask = roundPrice(payload.quote.ask);
      const spread = roundPrice(ask - bid);
      this.state.quote = {
        symbol: payload.quote.symbol || this.symbol,
        bid,
        ask,
        mid: roundPrice((bid + ask) / 2),
        spread,
        spreadPoints: Math.round(spread / XAU_SPECS.point),
        timestamp: Date.now(),
        regime: 'mt5-live',
      };
      this._recordCandle(bid);
    }
    if (Array.isArray(payload.positions)) this.state.positions = payload.positions;
    if (Array.isArray(payload.pendingOrders)) this.state.pendingOrders = payload.pendingOrders;
    if (Array.isArray(payload.history)) this.state.history = payload.history;
    if (Array.isArray(payload.m1Candles) && payload.m1Candles.length) {
      this.state.m1Candles = payload.m1Candles;
      this.state.tfCandles.M1 = payload.m1Candles;
    }
    if (Array.isArray(payload.m5Candles) && payload.m5Candles.length) this.state.tfCandles.M5 = payload.m5Candles;
    if (Array.isArray(payload.m15Candles) && payload.m15Candles.length) this.state.tfCandles.M15 = payload.m15Candles;
    if (Array.isArray(payload.h1Candles) && payload.h1Candles.length) this.state.tfCandles.H1 = payload.h1Candles;

    const commands = this.commandQueue.splice(0, this.commandQueue.length);
    return { ok: true, commands };
  }

  _recordCandle(price) {
    if (!price || price <= 0) return;
    const bucket = Math.floor(Date.now() / 60000) * 60;
    const last = this.state.m1Candles[this.state.m1Candles.length - 1];
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
      last.volume += 1;
    } else {
      this.state.m1Candles.push({ time: bucket, open: price, high: price, low: price, close: price, volume: 1 });
      if (this.state.m1Candles.length > 1000) this.state.m1Candles.shift();
    }
  }

  _enqueue(cmd) {
    if (!this.isConnected()) {
      throw new Error('MT5 Bridge terputus. Pastikan EA XAU_MT5_HTTPBridge berjalan di MetaTrader 5.');
    }
    const item = { id: this.nextCmdId++, ...cmd, createdAt: Date.now() };
    this.commandQueue.push(item);
    return item;
  }

  async getAccount() {
    return this.state.account;
  }

  async getQuote() {
    return this.state.quote;
  }

  async getCandles(timeframe = 'M5', limit = 160) {
    const direct = this.state.tfCandles?.[timeframe];
    if (Array.isArray(direct) && direct.length) {
      return direct.slice(-limit);
    }
    return aggregateCandles(this.state.m1Candles, timeframe).slice(-limit);
  }

  async getPositions() {
    return this.state.positions;
  }

  async getPendingOrders() {
    return this.state.pendingOrders;
  }

  async getHistory(limit = 100) {
    return this.state.history.slice(0, limit);
  }

  async placeOrder({ orderType = 'BUY', lots = 0.01, entryPrice = null, sl = null, tp = null, slPips = null, tpPips = null, comment = 'WebBridge' }) {
    const type = String(orderType).toUpperCase();
    const volume = clampLot(lots);
    const queued = this._enqueue({
      action: 'PLACE_ORDER',
      symbol: this.symbol,
      orderType: type,
      lots: volume,
      entryPrice: entryPrice ? roundPrice(entryPrice) : 0,
      sl: sl ? roundPrice(sl) : 0,
      tp: tp ? roundPrice(tp) : 0,
      slPips: Number(slPips || 0),
      tpPips: Number(tpPips || 0),
      comment,
    });
    return {
      ticket: queued.id,
      symbol: this.symbol,
      side: type.startsWith('BUY') ? 'BUY' : 'SELL',
      lots: volume,
      openPrice: this.state.quote.mid,
      queued: true,
    };
  }

  async modifyPosition(ticket, { sl, tp }) {
    return this._enqueue({ action: 'MODIFY_POSITION', ticket: Number(ticket), sl: sl ? roundPrice(sl) : 0, tp: tp ? roundPrice(tp) : 0 });
  }

  async moveToBreakEven(ticket, lockPips = 2) {
    return this._enqueue({ action: 'BREAK_EVEN', ticket: Number(ticket), lockPips: Number(lockPips) });
  }

  async closePosition(ticket, { lots = null } = {}) {
    return this._enqueue({ action: 'CLOSE_POSITION', ticket: Number(ticket), lots: lots ? clampLot(lots) : 0 });
  }

  async cancelPendingOrder(ticket) {
    return this._enqueue({ action: 'CANCEL_PENDING', ticket: Number(ticket) });
  }

  async closeAll(filter = 'all') {
    return this._enqueue({ action: 'CLOSE_ALL', filter });
  }
}
