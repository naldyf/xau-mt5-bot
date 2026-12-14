import { EventEmitter } from 'node:events';
import { roundPrice, XAU_SPECS } from '../config.js';
import { aggregateCandles } from './indicators.js';

/**
 * Realistic XAUUSD Market Microstructure Engine
 * - Simulates Bid/Ask quotes with dynamic spread (widens on volatility spikes)
 * - Regime switching (Bull Trend, Bear Trend, Consolidation, Volatility Breakout)
 * - Maintains M1 candle history and aggregates M5/M15/H1 on demand
 * - Supports speed multiplier (1x, 5x, 20x) for rapid paper testing
 * - Supports optional live spot anchor sync when online
 */
export class MarketFeed extends EventEmitter {
  constructor(options = {}) {
    super();
    this.symbol = XAU_SPECS.symbol;
    this.accountType = options.accountType || 'standard'; // 'standard' | 'raw'
    this.speed = 1; // 1x | 5x | 20x
    this.paused = false;

    this.regime = 'range';
    this.regimeTicksLeft = 40;
    this.drift = 0;
    this.volatility = 0.22; // ~$0.22/tick std dev scaled

    this.simTimeMs = Date.now();
    this.m1Candles = [];
    this.maxM1Candles = 4500;

    const initialPrice = roundPrice(options.initialPrice || 2650.0);
    this.midPrice = initialPrice;
    this.quote = this._buildQuote(initialPrice, this.simTimeMs);

    this._seedHistory(initialPrice, 3600); // 60 hours of M1 history so H1 EMA50 is ready immediately
    this._timer = null;
  }

  setAccountType(type) {
    this.accountType = type === 'raw' ? 'raw' : 'standard';
    this.quote = this._buildQuote(this.midPrice, this.simTimeMs);
  }

  setSpeed(speed) {
    const allowed = [1, 5, 20];
    this.speed = allowed.includes(Number(speed)) ? Number(speed) : 1;
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }

  getQuote() {
    return { ...this.quote };
  }

  getCandles(timeframe = 'M5', limit = 160) {
    const candles = aggregateCandles(this.m1Candles, timeframe);
    return candles.slice(-limit);
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      if (this.paused) return;
      // 1x = 1 tick per 500ms (simulating ~1s market time); 5x = 5 ticks; 20x = 20 ticks
      const steps = this.speed === 1 ? 1 : this.speed === 5 ? 4 : 12;
      const stepTimeMs = this.speed === 1 ? 1000 : this.speed === 5 ? 3000 : 8000;
      for (let i = 0; i < steps; i++) {
        this._advanceTick(stepTimeMs);
      }
      this.emit('tick', this.getQuote());
    }, 500);
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  // Allow manual price shock / news spike simulation for testing SL/TP/Breakout!
  injectShock(direction = 'up', dollars = 4.5) {
    const sign = direction === 'down' ? -1 : 1;
    const steps = 6;
    const perStep = (dollars / steps) * sign;
    for (let i = 0; i < steps; i++) {
      this.simTimeMs += 2000;
      this.midPrice = roundPrice(Math.max(1000, this.midPrice + perStep + (Math.random() - 0.5) * 0.3));
      this.quote = this._buildQuote(this.midPrice, this.simTimeMs, 0.14); // spread widens on news spike
      this._updateCandle(this.quote.bid, Math.floor(this.simTimeMs / 1000), 18);
      this.emit('tick', this.getQuote());
    }
  }

  // Optional live spot price anchor when user has internet access
  async syncLiveSpotPrice() {
    const endpoints = [
      { url: 'https://api.gold-api.com/price/XAU', extract: (d) => Number(d?.price) },
      { url: 'https://data-asg.goldprice.org/dbXRates/USD', extract: (d) => Number(d?.items?.[0]?.xauPrice) },
    ];
    for (const ep of endpoints) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3500);
        const res = await fetch(ep.url, { signal: controller.signal });
        clearTimeout(timeout);
        if (!res.ok) continue;
        const json = await res.json();
        const price = ep.extract(json);
        if (Number.isFinite(price) && price > 500 && price < 10000) {
          const delta = price - this.midPrice;
          // Shift candles smoothly so chart stays continuous
          for (const c of this.m1Candles) {
            c.open = roundPrice(c.open + delta);
            c.high = roundPrice(c.high + delta);
            c.low = roundPrice(c.low + delta);
            c.close = roundPrice(c.close + delta);
          }
          this.midPrice = roundPrice(price);
          this.quote = this._buildQuote(this.midPrice, this.simTimeMs);
          this.emit('tick', this.getQuote());
          return { synced: true, price: this.midPrice, source: ep.url };
        }
      } catch {
        // Ignore offline/blocked errors and try next source
      }
    }
    return { synced: false, price: this.midPrice, reason: 'Offline atau feed publik tidak terjangkau; menggunakan simulasi realistis.' };
  }

  _seedHistory(targetEndPrice, minutes) {
    const nowSec = Math.floor(this.simTimeMs / 1000);
    const startSec = Math.floor((nowSec - minutes * 60) / 60) * 60;
    let p = targetEndPrice - (Math.random() - 0.5) * 14;
    const raw = [];

    for (let m = 0; m < minutes; m++) {
      this._maybeSwitchRegime();
      const open = roundPrice(p);
      let high = open;
      let low = open;
      let close = open;
      let vol = 0;

      // 8 sub-ticks per M1 candle
      for (let t = 0; t < 8; t++) {
        const move = this.drift + this._randn() * this.volatility;
        close = roundPrice(Math.max(1000, close + move));
        if (close > high) high = close;
        if (close < low) low = close;
        vol += Math.floor(3 + Math.random() * 12);
      }
      raw.push({
        time: startSec + m * 60,
        open,
        high,
        low,
        close,
        volume: vol,
      });
      p = close;
    }

    // Re-anchor final candle close to exact targetEndPrice
    const offset = targetEndPrice - raw[raw.length - 1].close;
    this.m1Candles = raw.map((c) => ({
      time: c.time,
      open: roundPrice(c.open + offset),
      high: roundPrice(c.high + offset),
      low: roundPrice(c.low + offset),
      close: roundPrice(c.close + offset),
      volume: c.volume,
    }));
    this.midPrice = targetEndPrice;
    this.quote = this._buildQuote(this.midPrice, this.simTimeMs);
  }

  _advanceTick(stepTimeMs) {
    this.simTimeMs += stepTimeMs;
    this._maybeSwitchRegime();

    const noise = this._randn() * this.volatility;
    const meanRev = this.regime === 'range' ? (this._recentMean() - this.midPrice) * 0.02 : 0;
    const delta = this.drift + meanRev + noise;

    this.midPrice = roundPrice(Math.max(1000, this.midPrice + delta));
    const volExtraSpread = Math.abs(delta) > 0.55 ? Math.min(0.18, Math.abs(delta) * 0.15) : 0;
    this.quote = this._buildQuote(this.midPrice, this.simTimeMs, volExtraSpread);

    this._updateCandle(this.quote.bid, Math.floor(this.simTimeMs / 1000), Math.floor(1 + Math.random() * 6));
  }

  _maybeSwitchRegime() {
    this.regimeTicksLeft -= 1;
    if (this.regimeTicksLeft > 0) return;

    const r = Math.random();
    if (r < 0.30) {
      this.regime = 'bull';
      this.drift = 0.035 + Math.random() * 0.055;
      this.volatility = 0.18 + Math.random() * 0.14;
      this.regimeTicksLeft = 25 + Math.floor(Math.random() * 45);
    } else if (r < 0.60) {
      this.regime = 'bear';
      this.drift = -(0.035 + Math.random() * 0.055);
      this.volatility = 0.18 + Math.random() * 0.14;
      this.regimeTicksLeft = 25 + Math.floor(Math.random() * 45);
    } else if (r < 0.88) {
      this.regime = 'range';
      this.drift = 0;
      this.volatility = 0.14 + Math.random() * 0.10;
      this.regimeTicksLeft = 30 + Math.floor(Math.random() * 50);
    } else {
      this.regime = 'spike';
      this.drift = (Math.random() < 0.5 ? -1 : 1) * (0.09 + Math.random() * 0.08);
      this.volatility = 0.34 + Math.random() * 0.16;
      this.regimeTicksLeft = 10 + Math.floor(Math.random() * 15);
    }
  }

  _recentMean() {
    const slice = this.m1Candles.slice(-20);
    if (!slice.length) return this.midPrice;
    return slice.reduce((acc, c) => acc + c.close, 0) / slice.length;
  }

  _buildQuote(mid, timestampMs, extraSpread = 0) {
    const baseSpread = this.accountType === 'raw' ? 0.12 : 0.24;
    const jitter = (Math.random() - 0.5) * 0.06;
    const spread = Math.max(0.08, roundPrice(baseSpread + jitter + extraSpread));
    const bid = roundPrice(mid - spread / 2);
    const ask = roundPrice(bid + spread);
    const spreadPoints = Math.round((ask - bid) / XAU_SPECS.point);
    return {
      symbol: this.symbol,
      bid,
      ask,
      mid: roundPrice((bid + ask) / 2),
      spread,
      spreadPoints,
      timestamp: timestampMs,
      regime: this.regime,
    };
  }

  _updateCandle(price, timeSec, volInc) {
    const bucket = Math.floor(timeSec / 60) * 60;
    const last = this.m1Candles[this.m1Candles.length - 1];
    if (last && last.time === bucket) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
      last.volume += volInc;
    } else {
      this.m1Candles.push({
        time: bucket,
        open: last ? last.close : price,
        high: Math.max(last ? last.close : price, price),
        low: Math.min(last ? last.close : price, price),
        close: price,
        volume: volInc,
      });
      if (this.m1Candles.length > this.maxM1Candles) {
        this.m1Candles.shift();
      }
    }
  }

  _randn() {
    let u = 0;
    let v = 0;
    while (u === 0) u = Math.random();
    while (v === 0) v = Math.random();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  }
}
