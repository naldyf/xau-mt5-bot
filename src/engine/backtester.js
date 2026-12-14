import { clampLot, roundMoney, roundPrice, XAU_SPECS } from '../config.js';
import { aggregateCandles } from './indicators.js';
import { MarketFeed } from './marketFeed.js';
import { StrategyBot } from './strategyBot.js';

/**
 * Fast Bar-by-Bar XAUUSD Backtest Engine
 * Replays StrategyBot.analyzeMarket() over historical or realistic multi-day synthetic XAUUSD bars
 * with exact MT5 math (spread, commission, SL/TP, Auto Partial TP 50%, Break-Even, Trailing Stop, MTF H1).
 */
export function runBacktest({
  settings = {},
  bars = 500,
  initialBalance = 10000,
  accountType = 'standard',
  m1Candles = null,
} = {}) {
  const tf = settings.timeframe || 'M5';
  const tfMinutes = tf === 'M1' ? 1 : tf === 'M5' ? 5 : tf === 'M15' ? 15 : 60;
  const neededM1 = Math.max(4000, (Number(bars) + 120) * tfMinutes);

  let sourceM1 = m1Candles;
  if (!sourceM1 || sourceM1.length < neededM1) {
    const simFeed = new MarketFeed({ initialPrice: 2650.0, accountType });
    simFeed._seedHistory(2650.0, neededM1);
    sourceM1 = simFeed.m1Candles;
  }

  const execCandles = aggregateCandles(sourceM1, tf);
  const h1Candles = aggregateCandles(sourceM1, 'H1');

  const dummyBroker = { getActiveAdapter: () => null };
  const bot = new StrategyBot(dummyBroker);
  bot.updateSettings(settings);
  bot.setEnabled(true);

  const spread = accountType === 'raw' ? 0.12 : 0.24;
  const spreadPoints = Math.round(spread / XAU_SPECS.point);
  const commPerLot = accountType === 'raw' ? -7.0 : 0.0;

  let balance = roundMoney(initialBalance);
  let peakEquity = balance;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;

  let currentDay = '';
  let dayStartBalance = balance;
  let dailyTrades = 0;

  const openPositions = [];
  const closedTrades = [];
  const equityCurve = [];

  const startIdx = Math.max(100, execCandles.length - Number(bars));
  let h1Ptr = 0;

  const realizeClose = (pos, closeLots, closePrice, reason, closeTime) => {
    const ratio = closeLots / pos.lots;
    const diff = pos.side === 'BUY' ? closePrice - pos.openPrice : pos.openPrice - closePrice;
    const gross = roundMoney(diff * closeLots * XAU_SPECS.contractSize);
    const comm = roundMoney(pos.commission * ratio);
    const net = roundMoney(gross + comm);
    const pips = roundPrice(diff / XAU_SPECS.pipSize);
    balance = roundMoney(balance + net);

    closedTrades.push({
      side: pos.side,
      lots: closeLots,
      openPrice: pos.openPrice,
      closePrice: roundPrice(closePrice),
      pips,
      netProfit: net,
      reason,
      openedAt: pos.openedAt,
      closedAt: closeTime,
    });
  };

  for (let i = startIdx; i < execCandles.length; i++) {
    const bar = execCandles[i];
    const barMs = bar.time * 1000;
    const dayStr = new Date(barMs).toISOString().slice(0, 10);
    if (dayStr !== currentDay) {
      currentDay = dayStr;
      dayStartBalance = balance;
      dailyTrades = 0;
    }

    // Advance H1 pointer to avoid lookahead bias
    while (h1Ptr + 1 < h1Candles.length && h1Candles[h1Ptr + 1].time <= bar.time) {
      h1Ptr += 1;
    }

    const bid = bar.close;
    const ask = roundPrice(bid + spread);

    // 1. Check intra-bar SL / TP hits & trade management (SL checked first conservatively)
    for (let pIdx = openPositions.length - 1; pIdx >= 0; pIdx--) {
      const pos = openPositions[pIdx];
      let closed = false;

      if (pos.side === 'BUY') {
        if (pos.sl !== null && bar.low <= pos.sl) {
          realizeClose(pos, pos.lots, pos.sl, 'Stop Loss', barMs);
          openPositions.splice(pIdx, 1);
          closed = true;
        } else if (pos.tp !== null && bar.high >= pos.tp) {
          realizeClose(pos, pos.lots, pos.tp, 'Take Profit', barMs);
          openPositions.splice(pIdx, 1);
          closed = true;
        }
      } else {
        const highAsk = roundPrice(bar.high + spread);
        const lowAsk = roundPrice(bar.low + spread);
        if (pos.sl !== null && highAsk >= pos.sl) {
          realizeClose(pos, pos.lots, pos.sl, 'Stop Loss', barMs);
          openPositions.splice(pIdx, 1);
          closed = true;
        } else if (pos.tp !== null && lowAsk <= pos.tp) {
          realizeClose(pos, pos.lots, pos.tp, 'Take Profit', barMs);
          openPositions.splice(pIdx, 1);
          closed = true;
        }
      }

      if (closed) continue;

      // Manage open position at bar close: Partial TP 50%, Break-Even, Trailing Stop
      const curP = pos.side === 'BUY' ? bid : ask;
      const diff = pos.side === 'BUY' ? curP - pos.openPrice : pos.openPrice - curP;
      const pipsProfit = diff / XAU_SPECS.pipSize;

      if (pipsProfit > 0) {
        if (
          bot.settings.autoPartialTp &&
          !pos.partialTpApplied &&
          pos.lots >= 0.02 &&
          pipsProfit >= bot.settings.partialTpTriggerPips
        ) {
          const half = clampLot(Math.floor((pos.lots / 2) * 100) / 100);
          if (half >= 0.01 && half < pos.lots) {
            const ratio = half / pos.lots;
            realizeClose(pos, half, curP, 'Auto Partial TP (50%)', barMs);
            pos.lots = roundPrice(pos.lots - half);
            pos.commission = roundMoney(pos.commission * (1 - ratio));
            pos.partialTpApplied = true;
          }
        }

        if (bot.settings.autoBreakEven && !pos.breakEvenApplied && pipsProfit >= bot.settings.breakEvenTriggerPips) {
          const lock = bot.settings.breakEvenLockPips * XAU_SPECS.pipSize;
          const beSl = roundPrice(pos.side === 'BUY' ? pos.openPrice + lock : pos.openPrice - lock);
          if (pos.sl === null || (pos.side === 'BUY' && beSl > pos.sl) || (pos.side === 'SELL' && beSl < pos.sl)) {
            pos.sl = beSl;
            pos.breakEvenApplied = true;
          }
        }

        if (bot.settings.autoTrailing && pipsProfit >= bot.settings.trailingStartPips) {
          const dist = bot.settings.trailingDistancePips * XAU_SPECS.pipSize;
          const newSl = roundPrice(pos.side === 'BUY' ? bid - dist : ask + dist);
          if (pos.sl === null || (pos.side === 'BUY' && newSl > pos.sl + 0.25) || (pos.side === 'SELL' && newSl < pos.sl - 0.25)) {
            pos.sl = newSl;
          }
        }
      }
    }

    // 2. Compute floating equity & drawdown
    let floating = 0;
    for (const pos of openPositions) {
      const curP = pos.side === 'BUY' ? bid : ask;
      const diff = pos.side === 'BUY' ? curP - pos.openPrice : pos.openPrice - curP;
      floating += diff * pos.lots * XAU_SPECS.contractSize + pos.commission;
    }
    const equity = roundMoney(balance + floating);
    if (equity > peakEquity) peakEquity = equity;
    const ddUsd = roundMoney(peakEquity - equity);
    const ddPct = peakEquity > 0 ? roundMoney((ddUsd / peakEquity) * 100) : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    if ((i - startIdx) % Math.max(1, Math.floor(Number(bars) / 80)) === 0 || i === execCandles.length - 1) {
      equityCurve.push({ time: bar.time, equity, balance });
    }

    // 3. Evaluate entry signal using exact StrategyBot logic
    if (openPositions.length >= bot.settings.maxOpenPositions) continue;

    const dailyPnLPct = dayStartBalance > 0 ? ((equity - dayStartBalance) / dayStartBalance) * 100 : 0;
    const quote = { symbol: XAU_SPECS.symbol, bid, ask, mid: roundPrice((bid + ask) / 2), spread, spreadPoints, timestamp: barMs };
    const windowSlice = execCandles.slice(Math.max(0, i - Math.max(110, bot.settings.srLookback + 15)), i + 1);
    const h1Slice = h1Candles.slice(Math.max(0, h1Ptr - 75), h1Ptr + 1);

    const analysis = bot.analyzeMarket(windowSlice, quote, { balance, equity, dailyPnLPct }, {
      htfCandles: h1Slice,
      timestampMs: barMs,
      dailyTradesCount: dailyTrades,
      ignoreEnabled: true,
    });

    if (
      analysis.signal !== 'WAIT' &&
      analysis.spreadOk &&
      analysis.dailyRiskOk &&
      analysis.dailyTradesOk &&
      analysis.sessionOk &&
      analysis.atrOk &&
      bot.canOpenPosition(analysis.signal, openPositions, quote)
    ) {
      const slPips = analysis.dynamicSlPips;
      const tpPips = analysis.dynamicTpPips;
      const lots = bot.calculateOrderLot(balance, slPips);
      const openPrice = analysis.signal === 'BUY' ? ask : bid;
      const sl = roundPrice(analysis.signal === 'BUY' ? openPrice - slPips * XAU_SPECS.pipSize : openPrice + slPips * XAU_SPECS.pipSize);
      const tp = roundPrice(analysis.signal === 'BUY' ? openPrice + tpPips * XAU_SPECS.pipSize : openPrice - tpPips * XAU_SPECS.pipSize);

      openPositions.push({
        side: analysis.signal,
        lots,
        openPrice,
        sl,
        tp,
        commission: roundMoney(commPerLot * lots),
        openedAt: barMs,
        breakEvenApplied: false,
        partialTpApplied: false,
      });
      dailyTrades += 1;
    }
  }

  // Close remaining positions at end of backtest
  const lastBar = execCandles[execCandles.length - 1];
  for (const pos of openPositions) {
    const closeP = pos.side === 'BUY' ? lastBar.close : roundPrice(lastBar.close + spread);
    realizeClose(pos, pos.lots, closeP, 'End of Backtest', lastBar.time * 1000);
  }

  const wins = closedTrades.filter((t) => t.netProfit > 0);
  const losses = closedTrades.filter((t) => t.netProfit < 0);
  const grossWin = roundMoney(wins.reduce((s, t) => s + t.netProfit, 0));
  const grossLoss = roundMoney(Math.abs(losses.reduce((s, t) => s + t.netProfit, 0)));
  const netProfit = roundMoney(balance - initialBalance);
  const totalTrades = closedTrades.length;

  return {
    timeframe: tf,
    strategyType: bot.settings.strategyType,
    barsTested: execCandles.length - startIdx,
    initialBalance: roundMoney(initialBalance),
    finalBalance: balance,
    netProfit,
    returnPct: roundMoney((netProfit / initialBalance) * 100),
    totalTrades,
    wins: wins.length,
    losses: losses.length,
    winRate: totalTrades ? roundMoney((wins.length / totalTrades) * 100) : 0,
    profitFactor: grossLoss > 0 ? roundMoney(grossWin / grossLoss) : grossWin > 0 ? 99.9 : 0,
    expectancyUsd: totalTrades ? roundMoney(netProfit / totalTrades) : 0,
    avgWin: wins.length ? roundMoney(grossWin / wins.length) : 0,
    avgLoss: losses.length ? roundMoney(grossLoss / losses.length) : 0,
    maxDrawdownUsd,
    maxDrawdownPct,
    equityCurve,
    recentTrades: closedTrades.slice(-30).reverse(),
  };
}
