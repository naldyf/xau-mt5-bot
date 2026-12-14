import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT_DIR, XAU_SPECS } from './config.js';
import { MarketFeed } from './engine/marketFeed.js';
import { MT5PaperEngine } from './engine/mt5PaperEngine.js';
import { BrokerManager } from './adapters/brokerAdapter.js';
import { StrategyBot } from './engine/strategyBot.js';
import { NewsFilter } from './engine/newsFilter.js';
import { calculateEMA, calculateRSI, detectSupportResistance } from './engine/indicators.js';
import { runBacktest } from './engine/backtester.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

const marketFeed = new MarketFeed({
  initialPrice: config.paper.initialPrice,
  accountType: config.paper.accountType,
});

const paperEngine = new MT5PaperEngine(marketFeed, {
  initialBalance: config.paper.initialBalance,
  leverage: config.paper.leverage,
  accountType: config.paper.accountType,
  stateFile: config.paper.stateFile,
});

const brokerManager = new BrokerManager({ marketFeed, paperEngine, config });
const newsFilter = new NewsFilter();
const strategyBot = new StrategyBot(brokerManager, newsFilter);

function getNewsSnapshot() {
  return newsFilter.getStatus({
    enabled: strategyBot.settings.useNewsFilter,
    beforeMin: strategyBot.settings.newsBeforeMin,
    afterMin: strategyBot.settings.newsAfterMin,
    includeMedium: strategyBot.settings.newsIncludeMedium,
  });
}

// SSE connected clients
const sseClients = new Set();

function broadcastSSE(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function buildDashboardState(timeframe = 'M5') {
  const adapter = brokerManager.getActiveAdapter();
  const [account, quote, candles, positions, pendingOrders, history] = await Promise.all([
    adapter.getAccount(),
    adapter.getQuote(),
    adapter.getCandles(timeframe, 150),
    adapter.getPositions(),
    adapter.getPendingOrders(),
    adapter.getHistory(100),
  ]);

  const closes = candles.map((c) => c.close);
  const emaFast = calculateEMA(closes, strategyBot.settings.emaFast);
  const emaSlow = calculateEMA(closes, strategyBot.settings.emaSlow);
  const rsi = calculateRSI(closes, strategyBot.settings.rsiPeriod);
  const srLevels = detectSupportResistance(candles, {
    lookback: strategyBot.settings.srLookback,
    pivotStrength: strategyBot.settings.srPivotStrength,
    zoneWidth: strategyBot.settings.srZonePips * XAU_SPECS.pipSize,
    maxPerSide: 3,
  });

  return {
    specs: XAU_SPECS,
    broker: brokerManager.getStatus(),
    feed: {
      speed: marketFeed.speed,
      paused: marketFeed.paused,
      regime: marketFeed.regime,
    },
    account,
    quote,
    timeframe,
    candles,
    indicators: {
      emaFast,
      emaSlow,
      rsi,
      srLevels,
      emaFastPeriod: strategyBot.settings.emaFast,
      emaSlowPeriod: strategyBot.settings.emaSlow,
    },
    positions,
    pendingOrders,
    history,
    bot: strategyBot.getState(),
    news: getNewsSnapshot(),
  };
}

// On each market tick: run strategy evaluation & push live state to UI clients
let tickCounter = 0;
marketFeed.on('tick', async () => {
  tickCounter += 1;
  try {
    await strategyBot.evaluateTick();
    if (sseClients.size > 0 && brokerManager.getActiveMode() === 'paper') {
      const snapshot = {
        quote: marketFeed.getQuote(),
        account: paperEngine.getAccount(),
        positions: paperEngine.getPositions(),
        pendingOrders: paperEngine.getPendingOrders(),
        history: paperEngine.getHistory(50),
        bot: strategyBot.getState(),
        news: getNewsSnapshot(),
        feed: { speed: marketFeed.speed, paused: marketFeed.paused, regime: marketFeed.regime },
        broker: brokerManager.getStatus(),
      };
      broadcastSSE('tick', snapshot);
    }
  } catch (err) {
    // Prevent unhandled rejection from crashing server
    console.error('[Tick Error]', err.message);
  }
});

async function pushLiveBrokerTick() {
  if (brokerManager.getActiveMode() === 'paper') return;
  await strategyBot.evaluateTick();
  if (sseClients.size > 0) {
    const adapter = brokerManager.getActiveAdapter();
    const [quote, account, positions, pendingOrders, history] = await Promise.all([
      adapter.getQuote(),
      adapter.getAccount(),
      adapter.getPositions(),
      adapter.getPendingOrders(),
      adapter.getHistory(50),
    ]);
    broadcastSSE('tick', {
      quote,
      account,
      positions,
      pendingOrders,
      history,
      bot: strategyBot.getState(),
      news: getNewsSnapshot(),
      broker: brokerManager.getStatus(),
    });
  }
}

// Poll MetaApi every 1s (mt5-bridge pushes immediately on every heartbeat!)
setInterval(async () => {
  if (brokerManager.getActiveMode() !== 'metaapi') return;
  try {
    await pushLiveBrokerTick();
  } catch {
    // Non-fatal polling error
  }
}, 1000);

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Payload terlalu besar'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const fullPath = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = path.extname(fullPath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    // SSE Live Stream
    if (req.method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // Full dashboard state
    if (req.method === 'GET' && pathname === '/api/state') {
      const tf = url.searchParams.get('tf') || 'M5';
      const state = await buildDashboardState(tf);
      return sendJson(res, 200, state);
    }

    // Candles endpoint (for timeframe switching)
    if (req.method === 'GET' && pathname === '/api/candles') {
      const tf = url.searchParams.get('tf') || 'M5';
      const adapter = brokerManager.getActiveAdapter();
      const candles = await adapter.getCandles(tf, 150);
      const closes = candles.map((c) => c.close);
      const srLevels = detectSupportResistance(candles, {
        lookback: strategyBot.settings.srLookback,
        pivotStrength: strategyBot.settings.srPivotStrength,
        zoneWidth: strategyBot.settings.srZonePips * XAU_SPECS.pipSize,
        maxPerSide: 3,
      });
      return sendJson(res, 200, {
        timeframe: tf,
        candles,
        indicators: {
          emaFast: calculateEMA(closes, strategyBot.settings.emaFast),
          emaSlow: calculateEMA(closes, strategyBot.settings.emaSlow),
          rsi: calculateRSI(closes, strategyBot.settings.rsiPeriod),
          srLevels,
          emaFastPeriod: strategyBot.settings.emaFast,
          emaSlowPeriod: strategyBot.settings.emaSlow,
        },
      });
    }

    // Place Market or Pending Order
    if (req.method === 'POST' && pathname === '/api/orders') {
      const body = await readJsonBody(req);
      const adapter = brokerManager.getActiveAdapter();
      const result = await adapter.placeOrder(body);
      return sendJson(res, 200, { ok: true, order: result });
    }

    // Modify Position SL/TP
    if (req.method === 'PATCH' && pathname.startsWith('/api/positions/')) {
      const ticket = pathname.split('/')[3];
      const body = await readJsonBody(req);
      const adapter = brokerManager.getActiveAdapter();
      const result = await adapter.modifyPosition(ticket, body);
      return sendJson(res, 200, { ok: true, position: result });
    }

    // Break-Even Position
    if (req.method === 'POST' && pathname.match(/^\/api\/positions\/\d+\/breakeven$/)) {
      const ticket = pathname.split('/')[3];
      const body = await readJsonBody(req);
      const adapter = brokerManager.getActiveAdapter();
      const result = await adapter.moveToBreakEven(ticket, body.lockPips ?? 2);
      return sendJson(res, 200, { ok: true, position: result });
    }

    // Close Position (full or partial)
    if (req.method === 'POST' && pathname.match(/^\/api\/positions\/\d+\/close$/)) {
      const ticket = pathname.split('/')[3];
      const body = await readJsonBody(req);
      const adapter = brokerManager.getActiveAdapter();
      const result = await adapter.closePosition(ticket, { lots: body.lots ?? null, reason: 'Manual Close' });
      return sendJson(res, 200, { ok: true, deal: result });
    }

    // Close All (all | profit | loss | buy | sell)
    if (req.method === 'POST' && pathname === '/api/positions/close-all') {
      const body = await readJsonBody(req);
      const adapter = brokerManager.getActiveAdapter();
      const closed = await adapter.closeAll(body.filter || 'all');
      return sendJson(res, 200, { ok: true, closed });
    }

    // Cancel Pending Order
    if (req.method === 'DELETE' && pathname.startsWith('/api/pending/')) {
      const ticket = pathname.split('/')[3];
      const adapter = brokerManager.getActiveAdapter();
      const cancelled = await adapter.cancelPendingOrder(ticket);
      return sendJson(res, 200, { ok: true, cancelled });
    }

    // Auto-Bot Toggle & Settings
    if (req.method === 'POST' && pathname === '/api/bot/toggle') {
      const body = await readJsonBody(req);
      const state = strategyBot.setEnabled(body.enabled);
      return sendJson(res, 200, { ok: true, bot: state });
    }

    if (req.method === 'POST' && pathname === '/api/bot/settings') {
      const body = await readJsonBody(req);
      const state = strategyBot.updateSettings(body);
      return sendJson(res, 200, { ok: true, bot: state });
    }

    // USD Economic News Filter endpoints
    if (req.method === 'GET' && pathname === '/api/news') {
      return sendJson(res, 200, { ok: true, news: getNewsSnapshot() });
    }

    if (req.method === 'POST' && pathname === '/api/news/refresh') {
      const resFetch = await newsFilter.refreshFromFeed();
      return sendJson(res, 200, { ok: resFetch.ok, ...resFetch, news: getNewsSnapshot() });
    }

    if (req.method === 'POST' && pathname === '/api/news/custom') {
      const body = await readJsonBody(req);
      let ts = body.timestamp;
      if (!ts && body.inMinutes !== undefined) {
        ts = Date.now() + Number(body.inMinutes) * 60 * 1000;
      }
      const ev = newsFilter.addCustomEvent({
        title: body.title || 'High-Impact USD News',
        timestamp: ts,
        impact: body.impact || 'HIGH',
      });
      return sendJson(res, 200, { ok: true, event: ev, news: getNewsSnapshot() });
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/news/custom/')) {
      const id = decodeURIComponent(pathname.slice('/api/news/custom/'.length));
      newsFilter.removeCustomEvent(id);
      return sendJson(res, 200, { ok: true, news: getNewsSnapshot() });
    }

    // 1-Click Strategy Backtest Engine
    if (req.method === 'POST' && pathname === '/api/backtest') {
      const body = await readJsonBody(req);
      const mergedSettings = { ...strategyBot.settings, ...(body.settings || {}) };
      const result = runBacktest({
        settings: mergedSettings,
        bars: Math.min(2500, Math.max(200, Number(body.bars || 600))),
        initialBalance: Number(body.initialBalance || paperEngine.getAccount().initialBalance || 10000),
        accountType: paperEngine.getAccount().accountType || 'standard',
      });
      return sendJson(res, 200, { ok: true, result });
    }

    // Paper Simulator Controls (Speed, Pause, Shock, Sync Live Spot, Reset Account)
    if (req.method === 'POST' && pathname === '/api/paper/control') {
      const body = await readJsonBody(req);
      if (body.speed !== undefined) marketFeed.setSpeed(body.speed);
      if (body.paused !== undefined) marketFeed.setPaused(body.paused);
      if (body.shock) marketFeed.injectShock(body.shock.direction, Number(body.shock.dollars || 4.5));
      if (body.leverage || body.accountType) {
        paperEngine.updateAccountSettings({ leverage: body.leverage, accountType: body.accountType });
      }
      return sendJson(res, 200, {
        ok: true,
        feed: { speed: marketFeed.speed, paused: marketFeed.paused, regime: marketFeed.regime },
        account: paperEngine.getAccount(),
      });
    }

    if (req.method === 'POST' && pathname === '/api/paper/reset') {
      const body = await readJsonBody(req);
      strategyBot.setEnabled(false);
      const account = paperEngine.resetAccount(body);
      return sendJson(res, 200, { ok: true, account });
    }

    if (req.method === 'POST' && pathname === '/api/paper/sync-live') {
      const result = await marketFeed.syncLiveSpotPrice();
      return sendJson(res, 200, result);
    }

    // Broker Mode Switcher (Paper <-> MetaApi <-> MT5 Local Bridge)
    if (req.method === 'POST' && pathname === '/api/broker/connect') {
      const body = await readJsonBody(req);
      const status = await brokerManager.configureAndSwitch(body.mode, body.credentials || {});
      return sendJson(res, 200, { ok: true, broker: status });
    }

    // Local MT5 Bridge EA Heartbeat Endpoint (pushes instant tick to UI with zero delay)
    if (req.method === 'POST' && pathname === '/api/bridge/heartbeat') {
      const body = await readJsonBody(req);
      const secret = req.headers['x-bridge-secret'] || body.secret || '';
      const bridge = brokerManager.getAdapter('mt5-bridge');
      const result = bridge.handleHeartbeat(secret, body);
      if (brokerManager.getActiveMode() === 'mt5-bridge') {
        pushLiveBrokerTick().catch(() => {});
      }
      return sendJson(res, 200, result);
    }

    // Static UI files
    if (req.method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Endpoint tidak ditemukan' });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message });
  }
});

marketFeed.start();
newsFilter.startAutoRefresh();

if (config.paper.syncLivePrice) {
  marketFeed.syncLiveSpotPrice().catch(() => {});
}

server.listen(config.port, config.host, () => {
  console.log(`\n==================================================`);
  console.log(`  XAUUSD MT5 Trading Bot Terminal`);
  console.log(`  URL    : http://${config.host}:${config.port}`);
  console.log(`  Mode   : ${brokerManager.getActiveMode().toUpperCase()}`);
  console.log(`  Symbol : ${XAU_SPECS.symbol} (1 lot = 100 oz)`);
  console.log(`==================================================\n`);
});
