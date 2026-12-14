import test from 'node:test';
import assert from 'node:assert/strict';
import { MarketFeed } from '../src/engine/marketFeed.js';
import { MT5PaperEngine } from '../src/engine/mt5PaperEngine.js';
import { BrokerManager } from '../src/adapters/brokerAdapter.js';
import { StrategyBot } from '../src/engine/strategyBot.js';
import { NewsFilter } from '../src/engine/newsFilter.js';
import { calculateEMA, calculateRSI, detectSupportResistance } from '../src/engine/indicators.js';
import { runBacktest } from '../src/engine/backtester.js';

function createTestRig(initialPrice = 2650.0, initialBalance = 10000, leverage = 200) {
  const feed = new MarketFeed({ initialPrice, accountType: 'standard' });
  const engine = new MT5PaperEngine(feed, { initialBalance, leverage, accountType: 'standard', stateFile: null });
  // Pin exact quote after engine init for deterministic MT5 math tests
  feed.quote = {
    symbol: 'XAUUSD',
    bid: initialPrice - 0.12,
    ask: initialPrice + 0.12,
    mid: initialPrice,
    spread: 0.24,
    spreadPoints: 24,
    timestamp: Date.now(),
    regime: 'test',
  };
  return { feed, engine };
}

test('MT5 XAUUSD Margin & Profit calculation matches standard 100oz contract spec', () => {
  const { feed, engine } = createTestRig(2650.0, 10000, 200);

  // Open 0.10 lot BUY at Ask 2650.12
  const pos = engine.placeOrder({ orderType: 'BUY', lots: 0.10, slPips: 35, tpPips: 70 });
  assert.equal(pos.openPrice, 2650.12);
  assert.equal(pos.sl, 2646.62); // -3.50
  assert.equal(pos.tp, 2657.12); // +7.00

  // Margin = (0.10 * 100 * 2650.12) / 200 = $132.51
  assert.equal(pos.margin, 132.51);

  // Price rises +$5.00 (50 pips): Bid = 2655.12, Ask = 2655.36
  feed.quote = { ...feed.quote, bid: 2655.12, ask: 2655.36, mid: 2655.24 };
  const positions = engine.getPositions();
  assert.equal(positions[0].pips, 50);
  // Profit = +$5.00 * 0.10 lot * 100 oz = +$50.00
  assert.equal(positions[0].netProfit, 50.0);

  // Partial close 50% (0.05 lot) -> realizes +$25.00, keeps 0.05 lot open
  const deal = engine.closePosition(pos.ticket, { lots: 0.05 });
  assert.equal(deal.netProfit, 25.0);
  assert.equal(engine.getAccount().balance, 10025.0);
  assert.equal(engine.getPositions()[0].lots, 0.05);
});

test('MT5 Pending Order (BUY_LIMIT) triggers automatically and hits Take Profit', () => {
  const { feed, engine } = createTestRig(2650.0, 10000, 200);

  const pending = engine.placeOrder({
    orderType: 'BUY_LIMIT',
    lots: 0.10,
    entryPrice: 2645.0,
    slPips: 30,
    tpPips: 50,
  });
  assert.equal(engine.getPendingOrders().length, 1);
  assert.equal(pending.sl, 2642.0);
  assert.equal(pending.tp, 2650.0);

  // Price drops to Ask 2644.90 -> triggers BUY_LIMIT
  feed.quote = { ...feed.quote, bid: 2644.70, ask: 2644.90, mid: 2644.80 };
  engine.onTick(feed.quote);

  assert.equal(engine.getPendingOrders().length, 0);
  assert.equal(engine.getPositions().length, 1);

  // Price rallies to Bid 2650.10 -> hits TP at 2650.00
  feed.quote = { ...feed.quote, bid: 2650.10, ask: 2650.30, mid: 2650.20 };
  engine.onTick(feed.quote);

  assert.equal(engine.getPositions().length, 0);
  assert.equal(engine.getHistory().length, 1);
  assert.equal(engine.getHistory()[0].reason, 'Take Profit');
  assert.ok(engine.getAccount().balance > 10000);
});

test('MT5 Stop-Out protects account when Margin Level drops <= 20%', () => {
  const { feed, engine } = createTestRig(2650.0, 1000, 500);
  // Open 1.00 lot BUY at 2650.12 -> Margin = (1 * 100 * 2650.12)/500 = $530.02
  engine.placeOrder({ orderType: 'BUY', lots: 1.0 });
  assert.equal(engine.getPositions().length, 1);

  // Crash price by $9.00 -> Floating loss -$900 -> Equity ~$100 -> Margin Level ~18.8% <= 20%
  feed.quote = { ...feed.quote, bid: 2641.12, ask: 2641.36, mid: 2641.24 };
  engine.onTick(feed.quote);

  assert.equal(engine.getPositions().length, 0);
  assert.match(engine.getHistory()[0].reason, /STOP OUT/);
});

test('Indicators (EMA/RSI) and StrategyBot Auto-Lot & Evaluation work cleanly', async () => {
  const prices = Array.from({ length: 40 }, (_, i) => 2600 + i * 0.8);
  const ema9 = calculateEMA(prices, 9);
  const ema21 = calculateEMA(prices, 21);
  const rsi14 = calculateRSI(prices, 14);

  assert.ok(ema9[39] > ema21[39], 'Fast EMA must be above Slow EMA in uptrend');
  assert.ok(rsi14[39] > 70, 'RSI must be high in steady uptrend');

  const { feed, engine } = createTestRig(2650.0, 10000, 200);
  const broker = new BrokerManager({
    marketFeed: feed,
    paperEngine: engine,
    config: { brokerMode: 'paper', metaApi: {}, mt5Bridge: {} },
  });
  const bot = new StrategyBot(broker);
  bot.updateSettings({ lotMode: 'risk', riskPercent: 1.0, slPips: 50 });
  // Risk 1% of $10,000 = $100; 50 pips * $10/pip/lot = $500/lot -> 0.20 lot
  assert.equal(bot.calculateOrderLot(10000), 0.20);

  await bot.evaluateTick();
  assert.ok(['BULLISH', 'BEARISH', 'NEUTRAL'].includes(bot.getState().analysis.trend));
});

test('Support & Resistance detector finds swing zones and triggers Bounce & Breakout signals', () => {
  // Construct synthetic ranging market oscillating cleanly between Support (~2640) and Resistance (~2660)
  const candles = [];
  const baseTime = 1700000000;
  for (let i = 0; i < 60; i++) {
    const wave = Math.sin((i / 6) * Math.PI) * 10; // oscillates 2640..2660
    const mid = 2650 + wave;
    candles.push({
      time: baseTime + i * 300,
      open: Number((mid - 0.3).toFixed(2)),
      high: Number((mid + 0.8).toFixed(2)),
      low: Number((mid - 0.8).toFixed(2)),
      close: Number((mid + 0.2).toFixed(2)),
      volume: 100,
    });
  }

  // Last bar sits near middle (2650)
  candles.push({ time: baseTime + 60 * 300, open: 2650, high: 2651, low: 2649, close: 2650, volume: 100 });

  const sr = detectSupportResistance(candles, { lookback: 60, pivotStrength: 2, zoneWidth: 2.0 });
  assert.ok(sr.nearestSupport, 'Should detect a Support zone below 2650');
  assert.ok(sr.nearestResistance, 'Should detect a Resistance zone above 2650');
  assert.ok(sr.nearestSupport.price < 2644 && sr.nearestSupport.price > 2637);
  assert.ok(sr.nearestResistance.price > 2656 && sr.nearestResistance.price < 2663);
  assert.ok(sr.nearestSupport.touches >= 2, 'Support should record multiple touches');

  // Test S&R Bounce BUY signal at Support
  const { feed, engine } = createTestRig(2641.5, 10000, 200);
  const broker = new BrokerManager({
    marketFeed: feed,
    paperEngine: engine,
    config: { brokerMode: 'paper', metaApi: {}, mt5Bridge: {} },
  });
  const bot = new StrategyBot(broker);
  bot.setEnabled(true);
  bot.updateSettings({ strategyType: 'sr_bounce', srLookback: 60, srPivotStrength: 2, srZonePips: 20 });

  const bounceCandles = [
    ...candles,
    // Closed candle dips into Support zone (~2640) and closes bullish rejection
    { time: baseTime + 61 * 300, open: 2641.0, high: 2642.4, low: 2639.6, close: 2642.1, volume: 150 },
    // Current live forming candle
    { time: baseTime + 62 * 300, open: 2642.1, high: 2642.5, low: 2641.8, close: 2642.2, volume: 30 },
  ];
  const bounceRes = bot.analyzeMarket(bounceCandles, feed.getQuote(), engine.getAccount());
  assert.equal(bounceRes.signal, 'BUY', `Expected S&R Bounce BUY, got ${bounceRes.signal} (${bounceRes.reason})`);

  // Test S&R Breakout BUY signal above Resistance
  bot.updateSettings({ strategyType: 'sr_breakout' });
  const breakCandles = [
    ...candles,
    { time: baseTime + 61 * 300, open: 2658.0, high: 2660.0, low: 2657.5, close: 2659.5, volume: 120 },
    // Closed candle breaks decisively above Resistance band (~2661)
    { time: baseTime + 62 * 300, open: 2659.5, high: 2664.2, low: 2659.2, close: 2663.8, volume: 220 },
    { time: baseTime + 63 * 300, open: 2663.8, high: 2664.1, low: 2663.2, close: 2663.9, volume: 40 },
  ];
  const breakRes = bot.analyzeMarket(breakCandles, { ...feed.getQuote(), bid: 2663.8, ask: 2664.04 }, engine.getAccount());
  assert.equal(breakRes.signal, 'BUY', `Expected S&R Breakout BUY, got ${breakRes.signal} (${breakRes.reason})`);

  // Test MTF H1 Bearish Bias blocks counter-trend BUY when useHtfFilter is enabled
  bot.updateSettings({ useHtfFilter: true });
  const bearishH1 = Array.from({ length: 60 }, (_, i) => ({
    time: baseTime + i * 3600,
    open: 2700 - i * 0.9,
    high: 2701 - i * 0.9,
    low: 2699 - i * 0.9,
    close: 2699.5 - i * 0.9,
    volume: 500,
  }));
  const filteredRes = bot.analyzeMarket(
    breakCandles,
    { ...feed.getQuote(), bid: 2663.8, ask: 2664.04 },
    engine.getAccount(),
    { htfCandles: bearishH1 }
  );
  assert.equal(filteredRes.htfBias, 'BEARISH');
  assert.equal(filteredRes.signal, 'WAIT', 'MTF H1 Bearish bias must block counter-trend BUY');
});

test('Pro Session WIB filter, Auto Partial TP 50%, and Backtest Engine work end-to-end', async () => {
  const { feed, engine } = createTestRig(2650.0, 10000, 200);
  const broker = new BrokerManager({
    marketFeed: feed,
    paperEngine: engine,
    config: { brokerMode: 'paper', metaApi: {}, mt5Bridge: {} },
  });
  const bot = new StrategyBot(broker);
  bot.updateSettings({ autoPartialTp: true, partialTpTriggerPips: 30, useSessionFilter: true, sessionStartWib: 14, sessionEndWib: 23 });

  // Open 0.20 lot BUY at 2650.12, price rallies +35 pips to Bid 2653.62 -> Partial TP closes 0.10 lot
  const pos = engine.placeOrder({ orderType: 'BUY', lots: 0.20, slPips: 35, tpPips: 80, source: 'bot' });
  feed.quote = { ...feed.quote, bid: 2653.62, ask: 2653.86, mid: 2653.74 };
  await bot._manageOpenPositions(broker.getActiveAdapter(), engine.getPositions(), feed.quote);

  assert.equal(engine.getPositions()[0].lots, 0.10, 'Partial TP 50% should leave 0.10 lot open');
  assert.equal(engine.getHistory().length, 1);
  assert.match(engine.getHistory()[0].reason, /Partial TP/);

  // Run 1-Click Backtest on 400 M5 bars
  const bt = runBacktest({
    settings: { strategyType: 'sr_hybrid', timeframe: 'M5', useHtfFilter: true, autoPartialTp: true, useSessionFilter: false },
    bars: 400,
    initialBalance: 10000,
  });
  assert.equal(bt.barsTested, 400);
  assert.ok(bt.equityCurve.length > 5);
  assert.ok(Number.isFinite(bt.finalBalance));
  assert.ok(Number.isFinite(bt.profitFactor));
});

test('Multi-Position, Pyramiding, Hedging, and Single position modes work as configured', () => {
  const { feed, engine } = createTestRig(2650.0, 10000, 200);
  const broker = new BrokerManager({
    marketFeed: feed,
    paperEngine: engine,
    config: { brokerMode: 'paper', metaApi: {}, mt5Bridge: {} },
  });
  const bot = new StrategyBot(broker);
  bot.updateSettings({ positionMode: 'multi', maxOpenPositions: 4, minLayerDistancePips: 15 });

  const existingBuy = [{ side: 'BUY', openPrice: 2650.0 }];
  // Too close ($0.50 < $1.50) -> blocked
  assert.equal(bot.canOpenPosition('BUY', existingBuy, { bid: 2650.3, ask: 2650.5 }), false);
  // Sufficient distance ($2.00 >= $1.50) -> allowed to open 2nd BUY!
  assert.equal(bot.canOpenPosition('BUY', existingBuy, { bid: 2651.8, ask: 2652.0 }), true);
  // Opposite SELL also allowed in multi mode!
  assert.equal(bot.canOpenPosition('SELL', existingBuy, { bid: 2650.3, ask: 2650.5 }), true);

  // Pyramiding: blocks 2nd BUY when 1st BUY is in loss, allows when in profit >= +10 pips
  bot.updateSettings({ positionMode: 'pyramiding', minLayerDistancePips: 15 });
  assert.equal(bot.canOpenPosition('BUY', existingBuy, { bid: 2647.5, ask: 2647.7 }), false);
  assert.equal(bot.canOpenPosition('BUY', existingBuy, { bid: 2652.0, ask: 2652.2 }), true);

  // Single mode: blocks any 2nd position
  bot.updateSettings({ positionMode: 'single' });
  assert.equal(bot.canOpenPosition('SELL', existingBuy, { bid: 2655.0, ask: 2655.2 }), false);
});

test('USD News Filter pauses bot ±15m around High-Impact news and triggers Pre-News Break-Even', async () => {
  const { feed, engine } = createTestRig(2650.0, 200, 500);
  const broker = new BrokerManager({
    marketFeed: feed,
    paperEngine: engine,
    config: { brokerMode: 'paper', metaApi: {}, mt5Bridge: {} },
  });
  const nf = new NewsFilter();
  const now = Date.now();
  nf.addCustomEvent({ title: 'US CPI YoY', timestamp: now + 8 * 60 * 1000, impact: 'HIGH' });

  // Inside 15m window before news -> PAUSED
  const inside = nf.checkGuard({ nowMs: now, enabled: true, beforeMin: 15, afterMin: 15 });
  assert.equal(inside.paused, true);
  assert.equal(inside.newsOk, false);
  assert.equal(inside.activeEvent.title, 'US CPI YoY');

  // 30m before news -> ALLOWED
  const outside = nf.checkGuard({ nowMs: now - 25 * 60 * 1000, enabled: true, beforeMin: 15, afterMin: 15 });
  assert.equal(outside.paused, false);
  assert.equal(outside.newsOk, true);

  // Pre-News Break-Even protects profitable open position
  const bot = new StrategyBot(broker, nf);
  bot.updateSettings({ useNewsFilter: true, newsAutoBreakEven: true, breakEvenTriggerPips: 50 });
  const pos = engine.placeOrder({ orderType: 'BUY', lots: 0.01, slPips: 25, tpPips: 50, source: 'bot' });
  // Move price +8 pips in profit (below normal BE 50p, but above pre-news BE 5p!)
  feed.quote = { ...feed.quote, bid: 2650.92, ask: 2651.16, mid: 2651.04 };
  await bot._manageOpenPositions(broker.getActiveAdapter(), engine.getPositions(), feed.quote, {
    newsOk: false,
    activeNews: { title: 'US CPI YoY' },
  });
  const updated = engine.getPositions()[0];
  assert.ok(updated.sl > pos.openPrice, `Pre-News Break-Even should lock SL above entry (${updated.sl} > ${pos.openPrice})`);
});
