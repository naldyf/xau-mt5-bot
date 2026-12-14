import { EventEmitter } from 'node:events';
import { clampLot, roundPrice, XAU_SPECS } from '../config.js';
import { calculateATR, calculateEMA, calculateRSI, detectSupportResistance } from './indicators.js';

/**
 * Automated XAUUSD Pro Strategy Bot
 * Strategies:
 *  - sr_hybrid   : Support & Resistance (Bounce/Breakout) + EMA/RSI confirmation
 *  - sr_bounce   : Support & Resistance Rejection / Bounce
 *  - sr_breakout : Support & Resistance Decisive Candle Breakout
 *  - ema_rsi     : EMA Fast/Slow Crossover + Momentum + RSI Filter
 *
 * Pro Filters & Risk Management:
 *  - Multi-Timeframe (MTF) H1 EMA50 Trend Bias Filter
 *  - Session Time Filter (WIB / UTC+7: e.g. London + NY 14:00-23:00 WIB)
 *  - ATR Volatility Filter (skips dead markets & extreme spikes)
 *  - Max Daily Trades + Daily Max Loss % + Max Spread Guard
 *  - Auto Partial TP (50% close at trigger pips + Break-Even) + Auto Trailing Stop
 */
export class StrategyBot extends EventEmitter {
  constructor(brokerManager, newsFilter = null) {
    super();
    this.broker = brokerManager;
    this.newsFilter = newsFilter;
    this.enabled = false;
    this.busy = false;
    this.lastSignalCandleTime = 0;
    this.lastTradeTimestamp = 0;

    // Track daily trades & partial-TP tickets across adapters
    this.dailyTradeDate = new Date().toISOString().slice(0, 10);
    this.dailyTradesCount = 0;
    this.partialClosedTickets = new Set();
    this.breakEvenTickets = new Set();

    this.settings = {
      strategyType: 'sr_hybrid', // 'sr_hybrid' | 'sr_bounce' | 'sr_breakout' | 'ema_rsi'
      timeframe: 'M5',
      emaFast: 9,
      emaSlow: 21,
      rsiPeriod: 14,
      rsiBuyMin: 50,
      rsiBuyMax: 72,
      rsiSellMin: 28,
      rsiSellMax: 50,
      srLookback: 80,
      srPivotStrength: 3,
      srZonePips: 15,
      srUseDynamicSlTp: true,

      // Pro Filters (Default: Balanced Pro Ideal Setup)
      sensitivity: 'aktif',     // 'aktif' | 'normal' | 'konservatif'
      useHtfFilter: false,      // Opsional: aktifkan (mode Safe Live) agar hanya 1 arah ikut H1 EMA50
      htfTimeframe: 'H1',
      htfEmaPeriod: 50,
      useSessionFilter: false,  // Aktifkan di mode Live untuk jam London-NY (14:00-23:00 WIB)
      sessionStartWib: 14,
      sessionEndWib: 23,
      useAtrFilter: true,       // Skip dead flat or extreme spike volatility
      atrMin: 0.25,
      atrMax: 6.50,
      maxDailyTrades: 200,

      // USD High-Impact News Filter (NFP, CPI, FOMC, PPI, PCE)
      useNewsFilter: true,
      newsBeforeMin: 15,
      newsAfterMin: 15,
      newsIncludeMedium: false,
      newsAutoBreakEven: true,  // Protect profitable positions right before news release

      // Position Stacking / Multi-Position Mode
      positionMode: 'multi',
      minLayerDistancePips: 20, // Minimum $2.00 distance from existing same-side position

      // Money & Trade Management (Ideal $200 Small-Account Setup: 0.01 lot auto-scales via 1% risk, SL 25 / TP 50)
      lotMode: 'risk',          // 'fixed' | 'risk' (at $200 balance, 1% risk automatically uses 0.01 lot & compounds as balance grows)
      fixedLot: 0.01,
      riskPercent: 1.0,
      slPips: 25,
      tpPips: 50,
      maxOpenPositions: 10,
      maxSpreadPoints: 40,
      dailyMaxLossPct: 4.0,
      cooldownSeconds: 10,
      autoPartialTp: true,      // Auto-activates once lot >= 0.02 as account grows
      partialTpTriggerPips: 25,
      autoBreakEven: true,
      breakEvenTriggerPips: 15,
      breakEvenLockPips: 3,
      autoTrailing: true,
      trailingStartPips: 22,
      trailingDistancePips: 14,
      entryMode: 'crossover_or_momentum',
    };

    this.lastAnalysis = {
      strategyType: this.settings.strategyType,
      signal: 'WAIT',
      trend: 'NEUTRAL',
      htfBias: 'NEUTRAL',
      htfEma: null,
      emaFast: null,
      emaSlow: null,
      rsi: null,
      atr: null,
      nearestSupport: null,
      nearestResistance: null,
      spreadOk: true,
      dailyRiskOk: true,
      sessionOk: true,
      atrOk: true,
      newsOk: true,
      activeNews: null,
      nextNews: null,
      dailyTradesOk: true,
      dailyTradesCount: 0,
      wibHour: this._getWibHour(Date.now()),
      reason: 'Bot belum diaktifkan',
      updatedAt: Date.now(),
    };

    this.logs = [];
    this._addLog('INFO', 'Auto-Bot Pro XAUUSD siap (S&R Hybrid + MTF H1 Filter + Auto Partial TP 50%).');
  }

  _getWibHour(tsMs) {
    const d = new Date(tsMs + 7 * 3600 * 1000);
    return d.getUTCHours();
  }

  _isWithinSession(wibHour) {
    const start = this.settings.sessionStartWib;
    const end = this.settings.sessionEndWib;
    if (start <= end) {
      return wibHour >= start && wibHour < end;
    }
    return wibHour >= start || wibHour < end;
  }

  _syncDailyCounter() {
    const today = new Date().toISOString().slice(0, 10);
    if (this.dailyTradeDate !== today) {
      this.dailyTradeDate = today;
      this.dailyTradesCount = 0;
    }
  }

  getState() {
    this._syncDailyCounter();
    return {
      enabled: this.enabled,
      settings: { ...this.settings },
      analysis: { ...this.lastAnalysis, dailyTradesCount: this.dailyTradesCount },
      logs: this.logs.slice(0, 60),
    };
  }

  setEnabled(enabled) {
    const next = Boolean(enabled);
    if (this.enabled === next) return this.getState();
    this.enabled = next;
    this._addLog(
      next ? 'SIGNAL' : 'INFO',
      next
        ? `AUTO-BOT AKTIF (${this.settings.strategyType.toUpperCase()} | TF ${this.settings.timeframe} | MTF H1: ${this.settings.useHtfFilter ? 'ON' : 'OFF'})`
        : 'AUTO-BOT DIMATIKAN (posisi terbuka tetap dikelola sesuai SL/TP).'
    );
    this.emit('state', this.getState());
    return this.getState();
  }

  updateSettings(partial = {}) {
    const allowedStrat = ['sr_hybrid', 'sr_bounce', 'sr_breakout', 'ema_rsi'];
    if (allowedStrat.includes(partial.strategyType)) this.settings.strategyType = partial.strategyType;

    const allowedTimeframes = ['M1', 'M5', 'M15', 'H1'];
    if (allowedTimeframes.includes(partial.timeframe)) this.settings.timeframe = partial.timeframe;

    if (Number(partial.emaFast) >= 3) this.settings.emaFast = Math.min(50, Math.round(Number(partial.emaFast)));
    if (Number(partial.emaSlow) > this.settings.emaFast) this.settings.emaSlow = Math.min(200, Math.round(Number(partial.emaSlow)));
    if (Number(partial.rsiPeriod) >= 5) this.settings.rsiPeriod = Math.min(50, Math.round(Number(partial.rsiPeriod)));

    if (Number(partial.srLookback) >= 25) this.settings.srLookback = Math.min(200, Math.round(Number(partial.srLookback)));
    if (Number(partial.srPivotStrength) >= 2) this.settings.srPivotStrength = Math.min(8, Math.round(Number(partial.srPivotStrength)));
    if (Number(partial.srZonePips) >= 5) this.settings.srZonePips = Math.min(60, Math.round(Number(partial.srZonePips)));
    if (partial.srUseDynamicSlTp !== undefined) this.settings.srUseDynamicSlTp = Boolean(partial.srUseDynamicSlTp);

    // Pro Filters
    if (['aktif', 'normal', 'konservatif'].includes(partial.sensitivity)) this.settings.sensitivity = partial.sensitivity;
    if (partial.useHtfFilter !== undefined) this.settings.useHtfFilter = Boolean(partial.useHtfFilter);
    if (Number(partial.htfEmaPeriod) >= 10) this.settings.htfEmaPeriod = Math.min(200, Math.round(Number(partial.htfEmaPeriod)));
    if (partial.useSessionFilter !== undefined) this.settings.useSessionFilter = Boolean(partial.useSessionFilter);
    if (partial.sessionStartWib !== undefined) this.settings.sessionStartWib = Math.max(0, Math.min(23, Math.round(Number(partial.sessionStartWib))));
    if (partial.sessionEndWib !== undefined) this.settings.sessionEndWib = Math.max(0, Math.min(23, Math.round(Number(partial.sessionEndWib))));
    if (partial.useAtrFilter !== undefined) this.settings.useAtrFilter = Boolean(partial.useAtrFilter);
    if (Number(partial.atrMin) >= 0) this.settings.atrMin = Number(partial.atrMin);
    if (Number(partial.atrMax) > 0) this.settings.atrMax = Number(partial.atrMax);
    if (partial.useNewsFilter !== undefined) this.settings.useNewsFilter = Boolean(partial.useNewsFilter);
    if (Number(partial.newsBeforeMin) >= 1) this.settings.newsBeforeMin = Math.min(120, Math.round(Number(partial.newsBeforeMin)));
    if (Number(partial.newsAfterMin) >= 1) this.settings.newsAfterMin = Math.min(120, Math.round(Number(partial.newsAfterMin)));
    if (partial.newsIncludeMedium !== undefined) this.settings.newsIncludeMedium = Boolean(partial.newsIncludeMedium);
    if (partial.newsAutoBreakEven !== undefined) this.settings.newsAutoBreakEven = Boolean(partial.newsAutoBreakEven);
    if (Number(partial.maxDailyTrades) >= 1) this.settings.maxDailyTrades = Math.min(1000, Math.round(Number(partial.maxDailyTrades)));
    const allowedPosModes = ['multi', 'pyramiding', 'hedging', 'single'];
    if (allowedPosModes.includes(partial.positionMode)) this.settings.positionMode = partial.positionMode;
    if (Number(partial.minLayerDistancePips) >= 0) this.settings.minLayerDistancePips = Math.min(200, Math.round(Number(partial.minLayerDistancePips)));

    if (partial.lotMode === 'fixed' || partial.lotMode === 'risk') this.settings.lotMode = partial.lotMode;
    if (Number(partial.fixedLot) >= 0.01) this.settings.fixedLot = clampLot(partial.fixedLot);
    if (Number(partial.riskPercent) >= 0.1) this.settings.riskPercent = Math.min(10, Number(partial.riskPercent));
    if (Number(partial.slPips) >= 5) this.settings.slPips = Math.round(Number(partial.slPips));
    if (Number(partial.tpPips) >= 5) this.settings.tpPips = Math.round(Number(partial.tpPips));
    if (Number(partial.maxOpenPositions) >= 1) this.settings.maxOpenPositions = Math.min(50, Math.round(Number(partial.maxOpenPositions)));
    if (Number(partial.maxSpreadPoints) >= 10) this.settings.maxSpreadPoints = Math.round(Number(partial.maxSpreadPoints));
    if (Number(partial.dailyMaxLossPct) >= 0.5) this.settings.dailyMaxLossPct = Number(partial.dailyMaxLossPct);
    if (partial.cooldownSeconds !== undefined && Number(partial.cooldownSeconds) >= 0) {
      this.settings.cooldownSeconds = Math.min(600, Math.round(Number(partial.cooldownSeconds)));
    }

    if (partial.autoPartialTp !== undefined) this.settings.autoPartialTp = Boolean(partial.autoPartialTp);
    if (Number(partial.partialTpTriggerPips) >= 10) this.settings.partialTpTriggerPips = Math.round(Number(partial.partialTpTriggerPips));
    if (partial.autoBreakEven !== undefined) this.settings.autoBreakEven = Boolean(partial.autoBreakEven);
    if (Number(partial.breakEvenTriggerPips) >= 5) this.settings.breakEvenTriggerPips = Number(partial.breakEvenTriggerPips);
    if (Number(partial.breakEvenLockPips) >= 0) this.settings.breakEvenLockPips = Number(partial.breakEvenLockPips);
    if (partial.autoTrailing !== undefined) this.settings.autoTrailing = Boolean(partial.autoTrailing);
    if (Number(partial.trailingStartPips) >= 5) this.settings.trailingStartPips = Number(partial.trailingStartPips);
    if (Number(partial.trailingDistancePips) >= 5) this.settings.trailingDistancePips = Number(partial.trailingDistancePips);
    if (partial.entryMode === 'crossover' || partial.entryMode === 'crossover_or_momentum') {
      this.settings.entryMode = partial.entryMode;
    }

    this._addLog(
      'INFO',
      `Pengaturan diperbarui: ${this.settings.strategyType.toUpperCase()} | MTF H1: ${this.settings.useHtfFilter ? 'ON' : 'OFF'} | Sesi WIB: ${this.settings.useSessionFilter ? `${this.settings.sessionStartWib}-${this.settings.sessionEndWib}` : '24 Jam'} | Partial 50%: ${this.settings.autoPartialTp ? 'ON' : 'OFF'}.`
    );
    this.emit('state', this.getState());
    return this.getState();
  }

  _addLog(level, message) {
    this.logs.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      time: Date.now(),
      level,
      message,
    });
    if (this.logs.length > 100) this.logs.pop();
  }

  calculateOrderLot(balance, effectiveSlPips = null) {
    if (this.settings.lotMode === 'fixed') {
      return clampLot(this.settings.fixedLot);
    }
    const slPips = Math.max(10, Number(effectiveSlPips || this.settings.slPips));
    const riskDollars = (balance * this.settings.riskPercent) / 100;
    const riskPerLot = slPips * (XAU_SPECS.pipSize * XAU_SPECS.contractSize);
    if (riskPerLot <= 0) return clampLot(this.settings.fixedLot);
    return clampLot(riskDollars / riskPerLot);
  }

  /**
   * Determines if the bot is allowed to open another position based on positionMode,
   * maxOpenPositions, and minLayerDistancePips (shared with backtester).
   */
  canOpenPosition(signal, botPositions, quote) {
    if (signal !== 'BUY' && signal !== 'SELL') return false;
    const mode = this.settings.positionMode || 'multi';
    const maxPos = mode === 'single' ? 1 : this.settings.maxOpenPositions;

    if (botPositions.length >= maxPos) return false;
    if (mode === 'single') return botPositions.length === 0;

    const sameSide = botPositions.filter((p) => p.side === signal);
    if (sameSide.length === 0) return true;

    if (mode === 'hedging') return false; // Max 1 per side

    const entryPrice = signal === 'BUY' ? quote.ask : quote.bid;
    const minDist = this.settings.minLayerDistancePips * XAU_SPECS.pipSize;

    // Prevent stacking orders on the exact same price
    const tooClose = sameSide.some((p) => Math.abs(entryPrice - p.openPrice) < minDist);
    if (tooClose) return false;

    if (mode === 'pyramiding') {
      // Only add a same-side layer if all existing same-side positions are already in profit (+10 pips)
      const allProfitable = sameSide.every((p) => {
        const cur = p.side === 'BUY' ? quote.bid : quote.ask;
        const pips = (p.side === 'BUY' ? cur - p.openPrice : p.openPrice - cur) / XAU_SPECS.pipSize;
        return pips >= 10;
      });
      return allProfitable;
    }

    // mode === 'multi': allow multiple BUY & multiple SELL separated by minLayerDistancePips
    return true;
  }

  /**
   * Pure signal analyzer (shared by Live/Paper Tick Loop AND Backtest Engine!)
   */
  analyzeMarket(candles, quote, account, options = {}) {
    const htfCandles = options.htfCandles || [];
    const nowMs = options.timestampMs || quote.timestamp || Date.now();
    const dailyTradesUsed = options.dailyTradesCount ?? this.dailyTradesCount;
    const ignoreEnabled = Boolean(options.ignoreEnabled);

    const closes = candles.map((c) => c.close);
    const emaFastArr = calculateEMA(closes, this.settings.emaFast);
    const emaSlowArr = calculateEMA(closes, this.settings.emaSlow);
    const rsiArr = calculateRSI(closes, this.settings.rsiPeriod);
    const atrArr = calculateATR(candles, 14);

    // Multi-Timeframe H1 EMA Bias
    let htfBias = 'NEUTRAL';
    let htfEma = null;
    if (htfCandles.length >= this.settings.htfEmaPeriod) {
      const htfCloses = htfCandles.map((c) => c.close);
      const htfEmaArr = calculateEMA(htfCloses, this.settings.htfEmaPeriod);
      const lastHtfEma = htfEmaArr[htfEmaArr.length - 1];
      const lastHtfClose = htfCloses[htfCloses.length - 1];
      if (lastHtfEma !== null) {
        htfEma = lastHtfEma;
        htfBias = lastHtfClose > lastHtfEma ? 'BULLISH' : lastHtfClose < lastHtfEma ? 'BEARISH' : 'NEUTRAL';
      }
    }

    // Detect S&R established BEFORE the last closed bar so breakouts & bounces evaluate cleanly
    const srWidth = this.settings.srZonePips * XAU_SPECS.pipSize;
    const sr = detectSupportResistance(candles.slice(0, -2), {
      lookback: this.settings.srLookback,
      pivotStrength: this.settings.srPivotStrength,
      zoneWidth: srWidth,
      maxPerSide: 3,
    });

    const lastIdx = candles.length - 1;
    const prevIdx = candles.length - 2;
    const prev2Idx = candles.length - 3;

    const emaFNow = emaFastArr[lastIdx];
    const emaSNow = emaSlowArr[lastIdx];
    const emaFPrev = emaFastArr[prevIdx];
    const emaSPrev = emaSlowArr[prevIdx];
    const emaFPrev2 = emaFastArr[prev2Idx];
    const emaSPrev2 = emaSlowArr[prev2Idx];
    const rsiNow = rsiArr[lastIdx];
    const atrNow = atrArr[lastIdx];

    const trend = emaFNow > emaSNow ? 'BULLISH' : emaFNow < emaSNow ? 'BEARISH' : 'NEUTRAL';
    const spreadOk = quote.spreadPoints <= this.settings.maxSpreadPoints;
    const dailyRiskOk = !(account.dailyPnLPct <= -Math.abs(this.settings.dailyMaxLossPct));
    const dailyTradesOk = dailyTradesUsed < this.settings.maxDailyTrades;

    const wibHour = this._getWibHour(nowMs);
    const sessionOk = !this.settings.useSessionFilter || this._isWithinSession(wibHour);
    const atrOk = !this.settings.useAtrFilter || atrNow === null || (atrNow >= this.settings.atrMin && atrNow <= this.settings.atrMax);

    // USD News Filter Guard (uses real wall-clock time unless options.newsNowMs is supplied for testing)
    const newsState = this.newsFilter
      ? this.newsFilter.checkGuard({
          nowMs: options.newsNowMs ?? Date.now(),
          enabled: this.settings.useNewsFilter,
          beforeMin: this.settings.newsBeforeMin,
          afterMin: this.settings.newsAfterMin,
          includeMedium: this.settings.newsIncludeMedium,
        })
      : { newsOk: true, paused: false, activeEvent: null, nextEvent: null };
    const newsOk = newsState.newsOk;

    const liveBar = candles[lastIdx];
    const lastClosed = candles[prevIdx];
    const prevClosed = candles[prev2Idx];
    const bodySize = Math.abs(lastClosed.close - lastClosed.open);
    const lowerWick = Math.min(lastClosed.open, lastClosed.close) - lastClosed.low;
    const upperWick = lastClosed.high - Math.max(lastClosed.open, lastClosed.close);
    const isBullCandle = lastClosed.close > lastClosed.open;
    const isBearCandle = lastClosed.close < lastClosed.open;
    const isLiveBull = liveBar.close > liveBar.open;
    const isLiveBear = liveBar.close < liveBar.open;
    const sens = this.settings.sensitivity || 'aktif';
    const proxPad = sens === 'aktif' ? 0.65 : sens === 'normal' ? 0.30 : 0.0;

    const sup = sr.nearestSupport;
    const res = sr.nearestResistance;

    // 1. S&R Bounce / Rejection (closed bar OR live rejection in aktif/normal mode)
    let srBounceSignal = 'WAIT';
    let srBounceReason = '';
    if (sup) {
      const closedTouchSup = lastClosed.low <= sup.bandHigh + proxPad && lastClosed.close >= sup.bandLow - 0.3;
      const liveTouchSup = sens !== 'konservatif' && liveBar.low <= sup.bandHigh + proxPad && liveBar.close > liveBar.open && liveBar.close >= sup.bandLow;
      const bullishRejection = isBullCandle || lowerWick >= bodySize * 0.9 || liveTouchSup;
      if ((closedTouchSup || liveTouchSup) && bullishRejection && (rsiNow === null || rsiNow <= 65)) {
        srBounceSignal = 'BUY';
        srBounceReason = `Bounce Support ${sup.label} (${sup.price.toFixed(2)}, ${sup.touches}x)`;
      }
    }
    if (res && srBounceSignal === 'WAIT') {
      const closedTouchRes = lastClosed.high >= res.bandLow - proxPad && lastClosed.close <= res.bandHigh + 0.3;
      const liveTouchRes = sens !== 'konservatif' && liveBar.high >= res.bandLow - proxPad && liveBar.close < liveBar.open && liveBar.close <= res.bandHigh;
      const bearishRejection = isBearCandle || upperWick >= bodySize * 0.9 || liveTouchRes;
      if ((closedTouchRes || liveTouchRes) && bearishRejection && (rsiNow === null || rsiNow >= 35)) {
        srBounceSignal = 'SELL';
        srBounceReason = `Bounce Resistance ${res.label} (${res.price.toFixed(2)}, ${res.touches}x)`;
      }
    }

    // 2. S&R Breakout
    let srBreakSignal = 'WAIT';
    let srBreakReason = '';
    const minBreakBody = Math.max(0.20, (atrNow || 0.8) * 0.22);
    if (res) {
      const brokeUpClosed = prevClosed.close <= res.bandHigh && lastClosed.close > res.bandHigh && isBullCandle && bodySize >= minBreakBody;
      const brokeUpLive = sens === 'aktif' && lastClosed.close <= res.bandHigh && liveBar.close > res.bandHigh + 0.25 && isLiveBull;
      if ((brokeUpClosed || brokeUpLive) && (rsiNow === null || rsiNow <= 78)) {
        srBreakSignal = 'BUY';
        srBreakReason = `Breakout Resistance ${res.label} (${res.price.toFixed(2)})`;
      }
    }
    if (sup && srBreakSignal === 'WAIT') {
      const brokeDownClosed = prevClosed.close >= sup.bandLow && lastClosed.close < sup.bandLow && isBearCandle && bodySize >= minBreakBody;
      const brokeDownLive = sens === 'aktif' && lastClosed.close >= sup.bandLow && liveBar.close < sup.bandLow - 0.25 && isLiveBear;
      if ((brokeDownClosed || brokeDownLive) && (rsiNow === null || rsiNow >= 22)) {
        srBreakSignal = 'SELL';
        srBreakReason = `Breakout Support ${sup.label} (${sup.price.toFixed(2)})`;
      }
    }

    // 3. EMA + RSI & Mid-Trend Pullback Continuation
    let emaSignal = 'WAIT';
    let emaReason = '';
    const bullCross = emaFPrev2 <= emaSPrev2 && emaFPrev > emaSPrev;
    const bearCross = emaFPrev2 >= emaSPrev2 && emaFPrev < emaSPrev;
    const bullPullback =
      emaFNow > emaSNow &&
      (lastClosed.low <= emaFPrev + 0.60 || liveBar.low <= emaFNow + 0.60) &&
      (isBullCandle || isLiveBull) &&
      liveBar.close > emaFNow &&
      rsiNow !== null && rsiNow >= 46 && rsiNow <= 72;
    const bearPullback =
      emaFNow < emaSNow &&
      (lastClosed.high >= emaFPrev - 0.60 || liveBar.high >= emaFNow - 0.60) &&
      (isBearCandle || isLiveBear) &&
      liveBar.close < emaFNow &&
      rsiNow !== null && rsiNow >= 28 && rsiNow <= 54;

    if (bullCross && rsiNow >= 45 && rsiNow <= 74) {
      emaSignal = 'BUY';
      emaReason = `EMA${this.settings.emaFast} Cross UP EMA${this.settings.emaSlow} + RSI ${rsiNow}`;
    } else if (bearCross && rsiNow >= 26 && rsiNow <= 55) {
      emaSignal = 'SELL';
      emaReason = `EMA${this.settings.emaFast} Cross DOWN EMA${this.settings.emaSlow} + RSI ${rsiNow}`;
    } else if (bullPullback) {
      emaSignal = 'BUY';
      emaReason = `Trend Pullback BUY di EMA${this.settings.emaFast} + RSI ${rsiNow}`;
    } else if (bearPullback) {
      emaSignal = 'SELL';
      emaReason = `Trend Pullback SELL di EMA${this.settings.emaFast} + RSI ${rsiNow}`;
    }

    // Strategy routing
    let signal = 'WAIT';
    let reason = `Memantau S:${sup ? sup.price.toFixed(2) : '-'} | R:${res ? res.price.toFixed(2) : '-'}`;

    if (this.settings.strategyType === 'sr_bounce') {
      if (srBounceSignal !== 'WAIT') { signal = srBounceSignal; reason = srBounceReason; }
      else reason = `Menunggu pantulan S (${sup ? sup.price.toFixed(2) : '-'}) / R (${res ? res.price.toFixed(2) : '-'})`;
    } else if (this.settings.strategyType === 'sr_breakout') {
      if (srBreakSignal !== 'WAIT') { signal = srBreakSignal; reason = srBreakReason; }
      else reason = `Menunggu breakout R (${res ? res.price.toFixed(2) : '-'}) / S (${sup ? sup.price.toFixed(2) : '-'})`;
    } else if (this.settings.strategyType === 'sr_hybrid') {
      if (srBounceSignal === 'BUY' && (sens === 'aktif' || trend === 'BULLISH' || (rsiNow !== null && rsiNow <= 45))) {
        signal = 'BUY'; reason = `Hybrid ${srBounceReason}`;
      } else if (srBounceSignal === 'SELL' && (sens === 'aktif' || trend === 'BEARISH' || (rsiNow !== null && rsiNow >= 55))) {
        signal = 'SELL'; reason = `Hybrid ${srBounceReason}`;
      } else if (srBreakSignal === 'BUY' && (sens === 'aktif' || trend === 'BULLISH')) {
        signal = 'BUY'; reason = `Hybrid ${srBreakReason}`;
      } else if (srBreakSignal === 'SELL' && (sens === 'aktif' || trend === 'BEARISH')) {
        signal = 'SELL'; reason = `Hybrid ${srBreakReason}`;
      } else if (sens !== 'konservatif' && emaSignal !== 'WAIT') {
        signal = emaSignal; reason = `Hybrid ${emaReason}`;
      } else {
        reason = `Hybrid standby — S:${sup ? sup.price.toFixed(2) : '-'} | R:${res ? res.price.toFixed(2) : '-'} | ${trend}`;
      }
    } else {
      if (emaSignal !== 'WAIT') { signal = emaSignal; reason = emaReason; }
      else reason = `Menunggu EMA${this.settings.emaFast}/${this.settings.emaSlow} + RSI`;
    }

    // Apply Multi-Timeframe H1 Trend Filter
    if (this.settings.useHtfFilter && htfBias !== 'NEUTRAL' && signal !== 'WAIT') {
      if (signal === 'BUY' && htfBias !== 'BULLISH') {
        signal = 'WAIT';
        reason = `Filter MTF H1: BUY ditahan karena bias H1 sedang ${htfBias}`;
      } else if (signal === 'SELL' && htfBias !== 'BEARISH') {
        signal = 'WAIT';
        reason = `Filter MTF H1: SELL ditahan karena bias H1 sedang ${htfBias}`;
      }
    }

    // Apply Guard Reasons
    if (!newsOk && newsState.activeEvent) {
      reason = `NEWS PAUSE USD: ${newsState.activeEvent.title} (jeda ±${this.settings.newsBeforeMin}/${this.settings.newsAfterMin}m)`;
    } else if (!spreadOk) {
      reason = `Guard: Spread ${quote.spreadPoints} pts > batas ${this.settings.maxSpreadPoints} pts`;
    } else if (!dailyRiskOk) {
      reason = `Guard: Daily Loss (${account.dailyPnLPct}%) menyentuh batas -${this.settings.dailyMaxLossPct}%`;
    } else if (!dailyTradesOk) {
      reason = `Guard: Maks trade harian (${dailyTradesUsed}/${this.settings.maxDailyTrades}) tercapai`;
    } else if (!sessionOk) {
      reason = `Guard Sesi: Jam ${String(wibHour).padStart(2, '0')}:00 WIB di luar jam London-NY (${this.settings.sessionStartWib}:00-${this.settings.sessionEndWib}:00)`;
    } else if (!atrOk) {
      reason = `Guard ATR: Volatilitas $${atrNow?.toFixed(2)} di luar rentang ($${this.settings.atrMin}-$${this.settings.atrMax})`;
    } else if (!ignoreEnabled && !this.enabled) {
      reason = `Standby (${this.settings.strategyType.toUpperCase()} | H1:${htfBias})`;
    }

    // Dynamic SL/TP aligned to S&R zones
    let dynamicSlPips = this.settings.slPips;
    let dynamicTpPips = this.settings.tpPips;
    if (this.settings.srUseDynamicSlTp && this.settings.strategyType !== 'ema_rsi' && signal !== 'WAIT') {
      const entryRef = signal === 'BUY' ? quote.ask : quote.bid;
      const buffer = 0.80;
      if (signal === 'BUY' && sup) {
        const distSl = (entryRef - (sup.bandLow - buffer)) / XAU_SPECS.pipSize;
        if (distSl >= 15 && distSl <= 80) dynamicSlPips = Math.round(distSl);
        if (res) {
          const distTp = ((res.bandLow - 0.30) - entryRef) / XAU_SPECS.pipSize;
          if (distTp >= dynamicSlPips * 1.4 && distTp <= 180) dynamicTpPips = Math.round(distTp);
          else dynamicTpPips = Math.round(dynamicSlPips * 2.0);
        }
      } else if (signal === 'SELL' && res) {
        const distSl = ((res.bandHigh + buffer) - entryRef) / XAU_SPECS.pipSize;
        if (distSl >= 15 && distSl <= 80) dynamicSlPips = Math.round(distSl);
        if (sup) {
          const distTp = (entryRef - (sup.bandHigh + 0.30)) / XAU_SPECS.pipSize;
          if (distTp >= dynamicSlPips * 1.4 && distTp <= 180) dynamicTpPips = Math.round(distTp);
          else dynamicTpPips = Math.round(dynamicSlPips * 2.0);
        }
      }
    }

    return {
      strategyType: this.settings.strategyType,
      signal,
      trend,
      htfBias,
      htfEma,
      emaFast: emaFNow,
      emaSlow: emaSNow,
      rsi: rsiNow,
      atr: atrNow,
      nearestSupport: sup,
      nearestResistance: res,
      spreadOk,
      dailyRiskOk,
      sessionOk,
      atrOk,
      newsOk,
      activeNews: newsState.activeEvent,
      nextNews: newsState.nextEvent,
      dailyTradesOk,
      dailyTradesCount: dailyTradesUsed,
      wibHour,
      reason,
      dynamicSlPips,
      dynamicTpPips,
      updatedAt: Date.now(),
    };
  }

  async evaluateTick() {
    if (this.busy) return;
    this.busy = true;
    try {
      this._syncDailyCounter();
      const adapter = this.broker.getActiveAdapter();
      const [quote, candles, htfCandles, account, positions] = await Promise.all([
        adapter.getQuote(),
        adapter.getCandles(this.settings.timeframe, Math.max(120, this.settings.srLookback + 20)),
        adapter.getCandles(this.settings.htfTimeframe, Math.max(70, this.settings.htfEmaPeriod + 15)),
        adapter.getAccount(),
        adapter.getPositions(),
      ]);

      if (!quote || !candles || candles.length < Math.max(this.settings.emaSlow + 5, 30)) {
        return;
      }

      const analysis = this.analyzeMarket(candles, quote, account, {
        htfCandles,
        timestampMs: quote.timestamp,
        dailyTradesCount: this.dailyTradesCount,
      });
      this.lastAnalysis = analysis;

      if (!this.enabled) return;

      // 1. Manage open positions (Auto Partial TP 50%, Break-Even, Trailing Stop + Pre-News Protection)
      await this._manageOpenPositions(adapter, positions, quote, analysis);

      // 2. Check all Pro Guards before opening a new trade
      if (
        !analysis.newsOk ||
        !analysis.spreadOk ||
        !analysis.dailyRiskOk ||
        !analysis.dailyTradesOk ||
        !analysis.sessionOk ||
        !analysis.atrOk ||
        analysis.signal === 'WAIT'
      ) {
        return;
      }

      const botPositions = positions.filter((p) => p.source === 'bot');
      if (!this.canOpenPosition(analysis.signal, botPositions, quote)) return;

      const currentCandleTime = candles[candles.length - 1].time;
      const nowQuoteMs = quote.timestamp || Date.now();
      // In 'aktif' multi-position mode allow another entry on a new price layer after cooldown; in normal/konservatif limit 1 per candle
      if (this.settings.sensitivity !== 'aktif' && this.lastSignalCandleTime === currentCandleTime) return;
      if (nowQuoteMs - this.lastTradeTimestamp < this.settings.cooldownSeconds * 1000) return;

      const slPips = analysis.dynamicSlPips;
      const tpPips = analysis.dynamicTpPips;
      const lots = this.calculateOrderLot(account.balance, slPips);

      try {
        const opened = await adapter.placeOrder({
          orderType: analysis.signal,
          lots,
          slPips,
          tpPips,
          comment: `AutoBot ${this.settings.strategyType}`,
          source: 'bot',
        });

        this.lastSignalCandleTime = currentCandleTime;
        this.lastTradeTimestamp = nowQuoteMs;
        this.dailyTradesCount += 1;
        this._addLog(
          'TRADE',
          `AUTO ${analysis.signal} ${lots.toFixed(2)} lot @ ${opened.openPrice?.toFixed(2) ?? quote.mid} | SL ${opened.sl ?? '-'} (${slPips}p) | TP ${opened.tp ?? '-'} (${tpPips}p) — ${analysis.reason}`
        );
        this.emit('state', this.getState());
      } catch (err) {
        this._addLog('ERROR', `Gagal eksekusi AUTO ${analysis.signal}: ${err.message}`);
        this.emit('state', this.getState());
      }
    } finally {
      this.busy = false;
    }
  }

  async _manageOpenPositions(adapter, positions, quote, analysis = null) {
    const preNewsProtect = Boolean(
      analysis && !analysis.newsOk && this.settings.newsAutoBreakEven
    );

    for (const pos of positions) {
      const pipsProfit = pos.pips ?? 0;
      if (pipsProfit <= 0) continue;

      // 0. Pre-News Auto Break-Even protection (locks in profit if >= +5 pips right before High-Impact USD news)
      if (preNewsProtect && pipsProfit >= 5 && !pos.breakEvenApplied && !this.breakEvenTickets.has(pos.ticket)) {
        const lock = 2 * XAU_SPECS.pipSize;
        const beSl = roundPrice(pos.side === 'BUY' ? pos.openPrice + lock : pos.openPrice - lock);
        const improves = pos.sl === null || (pos.side === 'BUY' && beSl > pos.sl) || (pos.side === 'SELL' && beSl < pos.sl);
        if (improves) {
          try {
            await adapter.modifyPosition(pos.ticket, { sl: beSl, tp: pos.tp });
            pos.breakEvenApplied = true;
            this.breakEvenTickets.add(pos.ticket);
            this._addLog('GUARD', `Pre-News Break-Even #${pos.ticket}: SL diamankan ke ${beSl.toFixed(2)} menjelang ${analysis.activeNews?.title || 'USD News'}`);
          } catch {
            // Non-fatal
          }
        }
      }

      // 1. Auto Partial Take Profit (50% close + Break-Even)
      const alreadyPartial = pos.partialTpApplied || this.partialClosedTickets.has(pos.ticket);
      if (
        this.settings.autoPartialTp &&
        !alreadyPartial &&
        pos.lots >= 0.02 &&
        pipsProfit >= this.settings.partialTpTriggerPips
      ) {
        const halfLots = clampLot(Math.floor((pos.lots / 2) * 100) / 100);
        if (halfLots >= 0.01 && halfLots < pos.lots) {
          try {
            await adapter.closePosition(pos.ticket, {
              lots: halfLots,
              reason: 'Auto Partial TP (50%)',
            });
            this.partialClosedTickets.add(pos.ticket);
            this._addLog('TRADE', `Auto Partial TP 50% #${pos.ticket}: tutup ${halfLots.toFixed(2)} lot di +${pipsProfit.toFixed(1)} pips`);
          } catch {
            // Non-fatal
          }
        }
      }

      // 2. Auto Break-Even
      const alreadyBE = pos.breakEvenApplied || this.breakEvenTickets.has(pos.ticket);
      if (
        this.settings.autoBreakEven &&
        !alreadyBE &&
        pipsProfit >= this.settings.breakEvenTriggerPips
      ) {
        const lock = this.settings.breakEvenLockPips * XAU_SPECS.pipSize;
        const beSl = roundPrice(pos.side === 'BUY' ? pos.openPrice + lock : pos.openPrice - lock);
        const improves =
          pos.sl === null ||
          (pos.side === 'BUY' && beSl > pos.sl) ||
          (pos.side === 'SELL' && beSl < pos.sl);
        if (improves) {
          try {
            await adapter.modifyPosition(pos.ticket, { sl: beSl, tp: pos.tp });
            pos.breakEvenApplied = true;
            this.breakEvenTickets.add(pos.ticket);
            this._addLog('TRADE', `Auto Break-Even #${pos.ticket}: SL digeser ke ${beSl.toFixed(2)}`);
          } catch {
            // Non-fatal
          }
        }
      }

      // 3. Auto Trailing Stop
      if (this.settings.autoTrailing && pipsProfit >= this.settings.trailingStartPips) {
        const dist = this.settings.trailingDistancePips * XAU_SPECS.pipSize;
        const newSl = roundPrice(pos.side === 'BUY' ? quote.bid - dist : quote.ask + dist);
        const stepThreshold = 0.25;
        const improves =
          pos.sl === null ||
          (pos.side === 'BUY' && newSl > pos.sl + stepThreshold) ||
          (pos.side === 'SELL' && newSl < pos.sl - stepThreshold);

        if (improves) {
          try {
            await adapter.modifyPosition(pos.ticket, { sl: newSl, tp: pos.tp });
            this._addLog('TRADE', `Trailing Stop #${pos.ticket}: SL mengikuti ke ${newSl.toFixed(2)}`);
          } catch {
            // Non-fatal
          }
        }
      }
    }
  }
}
