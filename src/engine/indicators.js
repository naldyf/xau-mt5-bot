// Technical indicators matching MetaTrader 5 calculations (EMA, RSI, ATR)

export function calculateEMA(values, period) {
  const result = new Array(values.length).fill(null);
  if (!values.length || period <= 0 || values.length < period) return result;

  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let ema = sum / period;
  result[period - 1] = Number(ema.toFixed(3));

  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
    result[i] = Number(ema.toFixed(3));
  }
  return result;
}

export function calculateRSI(values, period = 14) {
  const result = new Array(values.length).fill(null);
  if (values.length <= period) return result;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += Math.abs(diff);
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  const toRsi = (g, l) => {
    if (l === 0) return g === 0 ? 50 : 100;
    const rs = g / l;
    return 100 - 100 / (1 + rs);
  };

  result[period] = Number(toRsi(avgGain, avgLoss).toFixed(2));

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    result[i] = Number(toRsi(avgGain, avgLoss).toFixed(2));
  }
  return result;
}

export function calculateATR(candles, period = 14) {
  const result = new Array(candles.length).fill(null);
  if (candles.length <= period) return result;

  const trs = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trs.push(tr);
  }

  let atr = 0;
  for (let i = 1; i <= period; i++) atr += trs[i];
  atr /= period;
  result[period] = Number(atr.toFixed(3));

  for (let i = period + 1; i < candles.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
    result[i] = Number(atr.toFixed(3));
  }
  return result;
}

export const TIMEFRAME_SECONDS = {
  M1: 60,
  M5: 300,
  M15: 900,
  H1: 3600,
};

export function aggregateCandles(m1Candles, timeframe) {
  const tfSec = TIMEFRAME_SECONDS[timeframe] || 60;
  if (tfSec === 60) return m1Candles;

  const map = new Map();
  for (const c of m1Candles) {
    const bucket = Math.floor(c.time / tfSec) * tfSec;
    const existing = map.get(bucket);
    if (!existing) {
      map.set(bucket, {
        time: bucket,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

/**
 * Automatic Support & Resistance Zone Detector for XAUUSD
 * - Scans lookback candles for Pivot Swing Highs and Swing Lows
 * - Clusters nearby price levels into zones and counts historical touches
 * - Classifies active Supports (< currentPrice) and Resistances (> currentPrice)
 */
export function detectSupportResistance(candles, options = {}) {
  const lookback = Math.max(20, Number(options.lookback || 80));
  const pivotBars = Math.max(2, Math.min(8, Number(options.pivotStrength || 3)));
  const zoneWidth = Math.max(0.4, Number(options.zoneWidth || 1.5)); // $1.50 default for XAUUSD
  const maxPerSide = Math.max(1, Number(options.maxPerSide || 3));

  if (!candles || candles.length < pivotBars * 2 + 5) {
    return { supports: [], resistances: [], nearestSupport: null, nearestResistance: null, zones: [] };
  }

  const slice = candles.slice(-lookback);
  const currentPrice = slice[slice.length - 1].close;
  const pivots = [];

  for (let i = pivotBars; i < slice.length - pivotBars; i++) {
    const cur = slice[i];
    let isHigh = true;
    let isLow = true;

    for (let j = 1; j <= pivotBars; j++) {
      if (slice[i - j].high >= cur.high || slice[i + j].high > cur.high) isHigh = false;
      if (slice[i - j].low <= cur.low || slice[i + j].low < cur.low) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) pivots.push({ price: cur.high, time: cur.time, idx: i, kind: 'high' });
    if (isLow) pivots.push({ price: cur.low, time: cur.time, idx: i, kind: 'low' });
  }

  // Fallback to window high/low if market was strictly monotonic with no fractals
  if (!pivots.length) {
    let hi = slice[0];
    let lo = slice[0];
    for (const c of slice) {
      if (c.high > hi.high) hi = c;
      if (c.low < lo.low) lo = c;
    }
    pivots.push({ price: hi.high, time: hi.time, idx: 0, kind: 'high' });
    pivots.push({ price: lo.low, time: lo.time, idx: 0, kind: 'low' });
  }

  // Cluster pivots within zoneWidth into unified S&R zones
  const clusters = [];
  const sortedPivots = [...pivots].sort((a, b) => a.price - b.price);

  for (const p of sortedPivots) {
    let placed = false;
    for (const cl of clusters) {
      if (Math.abs(p.price - cl.price) <= zoneWidth) {
        cl.prices.push(p.price);
        cl.price = Number((cl.prices.reduce((a, b) => a + b, 0) / cl.prices.length).toFixed(2));
        cl.low = Number(Math.min(cl.low, p.price).toFixed(2));
        cl.high = Number(Math.max(cl.high, p.price).toFixed(2));
        cl.lastTime = Math.max(cl.lastTime, p.time);
        cl.pivotCount += 1;
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push({
        price: Number(p.price.toFixed(2)),
        low: Number(p.price.toFixed(2)),
        high: Number(p.price.toFixed(2)),
        prices: [p.price],
        pivotCount: 1,
        lastTime: p.time,
      });
    }
  }

  const halfBand = Number((zoneWidth * 0.45).toFixed(2));
  const zones = clusters.map((cl) => {
    const bandLow = Number(Math.min(cl.low, cl.price - halfBand).toFixed(2));
    const bandHigh = Number(Math.max(cl.high, cl.price + halfBand).toFixed(2));

    // Count distinct candle touches across lookback window
    let touches = 0;
    let lastTouchIdx = -10;
    for (let i = 0; i < slice.length - 1; i++) {
      const c = slice[i];
      const touched = c.high >= bandLow && c.low <= bandHigh;
      if (touched && i - lastTouchIdx >= 3) {
        touches += 1;
        lastTouchIdx = i;
      }
    }

    const type = cl.price <= currentPrice ? 'SUPPORT' : 'RESISTANCE';
    const distance = Number(Math.abs(currentPrice - cl.price).toFixed(2));

    return {
      type,
      price: cl.price,
      bandLow,
      bandHigh,
      touches: Math.max(cl.pivotCount, touches),
      distance,
      lastTime: cl.lastTime,
    };
  });

  const supports = zones
    .filter((z) => z.type === 'SUPPORT')
    .sort((a, b) => a.distance - b.distance)
    .slice(0, maxPerSide)
    .map((z, idx) => ({ ...z, label: `S${idx + 1}` }));

  const resistances = zones
    .filter((z) => z.type === 'RESISTANCE')
    .sort((a, b) => a.distance - b.distance)
    .slice(0, maxPerSide)
    .map((z, idx) => ({ ...z, label: `R${idx + 1}` }));

  return {
    supports,
    resistances,
    nearestSupport: supports[0] || null,
    nearestResistance: resistances[0] || null,
    zones: [...resistances.slice().reverse(), ...supports],
  };
}
