// XAUUSD MT5 Trading Bot Terminal — Frontend Controller & High-DPI Candlestick Chart

const state = {
  timeframe: 'M5',
  account: null,
  quote: null,
  candles: [],
  indicators: { emaFast: [], emaSlow: [], rsi: [], srLevels: null, emaFastPeriod: 9, emaSlowPeriod: 21 },
  showSRZones: true,
  positions: [],
  pendingOrders: [],
  history: [],
  bot: null,
  news: null,
  broker: null,
  feed: { speed: 1, paused: false },
  visibleBars: 85,
  hoverIdx: -1,
  modifyingTicket: null,
};

const $ = (id) => document.getElementById(id);

function fmtMoney(n) {
  const num = Number(n || 0);
  const sign = num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtSigned(n) {
  const num = Number(n || 0);
  const sign = num > 0 ? '+' : num < 0 ? '-' : '';
  return `${sign}$${Math.abs(num).toFixed(2)}`;
}

function fmtPrice(n) {
  return n !== null && n !== undefined && Number(n) > 0 ? Number(n).toFixed(2) : '—';
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('toast-container').appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// ==========================================
// 1. Live State & Rendering
// ==========================================
async function loadFullState() {
  const data = await api(`/api/state?tf=${state.timeframe}`);
  state.account = data.account;
  state.quote = data.quote;
  state.candles = data.candles || [];
  state.indicators = data.indicators || state.indicators;
  state.positions = data.positions || [];
  state.pendingOrders = data.pendingOrders || [];
  state.history = data.history || [];
  state.bot = data.bot;
  state.news = data.news || null;
  state.broker = data.broker;
  state.feed = data.feed || state.feed;

  syncBotFormFromState();
  renderAll();
}

async function refreshCandles() {
  try {
    const data = await api(`/api/candles?tf=${state.timeframe}`);
    state.candles = data.candles || [];
    state.indicators = data.indicators || state.indicators;
    drawChart();
    renderIndicatorsHeader();
  } catch {
    // non-fatal
  }
}

function connectSSE() {
  const es = new EventSource('/api/stream');
  let candleTick = 0;

  es.addEventListener('tick', (e) => {
    const snap = JSON.parse(e.data);
    if (snap.quote) state.quote = snap.quote;
    if (snap.account) state.account = snap.account;
    if (snap.positions) state.positions = snap.positions;
    if (snap.pendingOrders) state.pendingOrders = snap.pendingOrders;
    if (snap.history) state.history = snap.history;
    if (snap.bot) state.bot = snap.bot;
    if (snap.news) state.news = snap.news;
    if (snap.broker) state.broker = snap.broker;
    if (snap.feed) state.feed = snap.feed;

    // Update last candle live for smooth real-time movement
    if (state.candles.length && state.quote?.bid) {
      const last = state.candles[state.candles.length - 1];
      const p = state.quote.bid;
      last.close = p;
      if (p > last.high) last.high = p;
      if (p < last.low) last.low = p;
    }

    renderAll();

    candleTick += 1;
    if (candleTick % 4 === 0) {
      refreshCandles();
    }
  });

  es.onerror = () => {
    es.close();
    setTimeout(connectSSE, 2000);
  };
}

function renderAll() {
  renderHeaderAndAccount();
  renderTradePreview();
  renderPositions();
  renderPending();
  renderHistory();
  renderBotState();
  renderNewsTab();
  renderIndicatorsHeader();
  drawChart();
}

function renderHeaderAndAccount() {
  if (state.quote) {
    $('hdr-bid').textContent = fmtPrice(state.quote.bid);
    $('hdr-ask').textContent = fmtPrice(state.quote.ask);
    $('hdr-spread').textContent = `${state.quote.spreadPoints ?? 0} pts`;
    $('btn-sell-price').textContent = fmtPrice(state.quote.bid);
    $('btn-buy-price').textContent = fmtPrice(state.quote.ask);
  }

  if (state.account) {
    const a = state.account;
    $('acc-balance').textContent = fmtMoney(a.balance);
    $('acc-equity').textContent = fmtMoney(a.equity);

    const flEl = $('acc-floating');
    flEl.textContent = fmtSigned(a.floatingProfit);
    flEl.className = a.floatingProfit > 0 ? 'buy-color' : a.floatingProfit < 0 ? 'sell-color' : '';

    $('acc-margin').textContent = fmtMoney(a.usedMargin);
    $('acc-freemargin').textContent = fmtMoney(a.freeMargin);

    const mlEl = $('acc-marginlevel');
    mlEl.textContent = a.usedMargin > 0 ? `${a.marginLevel.toFixed(1)}%` : '—';
    mlEl.className = a.marginCall ? 'sell-color' : '';

    const dailyEl = $('acc-daily');
    dailyEl.textContent = `${fmtSigned(a.dailyPnL)} (${a.dailyPnLPct >= 0 ? '+' : ''}${Number(a.dailyPnLPct || 0).toFixed(2)}%)`;
    dailyEl.className = a.dailyPnL > 0 ? 'buy-color' : a.dailyPnL < 0 ? 'sell-color' : '';

    const stats = a.stats || {};
    $('acc-winrate').textContent = `${Number(stats.winRate || 0).toFixed(1)}% (${stats.totalTrades || 0})`;
  }

  if (state.broker) {
    const btn = $('btn-broker-modal');
    const isLive = state.broker.isLive;
    btn.className = `btn-broker ${isLive ? 'live' : 'paper'}`;
    $('broker-badge-text').textContent = isLive
      ? `LIVE: ${state.broker.mode.toUpperCase()}`
      : 'PAPER MT5';
    $('paper-toolbar').classList.toggle('hidden', isLive);

    const brCfg = state.broker.configSummary?.['mt5-bridge'];
    if (brCfg) {
      $('bridge-status-box').textContent = brCfg.connected
        ? `Status Bridge: TERHUBUNG (heartbeat ${brCfg.lastHeartbeatAgoSec ?? 0}d lalu)`
        : 'Status Bridge: Menunggu sinyal EA XAU_MT5_HTTPBridge.mq5 dari MetaTrader 5...';
    }
  }

  if (state.feed) {
    document.querySelectorAll('.speed-btn').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.speed) === Number(state.feed.speed));
    });
    $('btn-pause').textContent = state.feed.paused ? 'Resume' : 'Pause';
  }
}

function renderIndicatorsHeader() {
  const { emaFast, emaSlow, rsi, emaFastPeriod, emaSlowPeriod } = state.indicators;
  $('lbl-emafast').textContent = emaFastPeriod;
  $('lbl-emaslow').textContent = emaSlowPeriod;

  const ef = emaFast?.length ? emaFast[emaFast.length - 1] : null;
  const es = emaSlow?.length ? emaSlow[emaSlow.length - 1] : null;
  const r = rsi?.length ? rsi[rsi.length - 1] : null;

  $('val-emafast').textContent = ef ? ef.toFixed(2) : '--';
  $('val-emaslow').textContent = es ? es.toFixed(2) : '--';
  $('val-rsi').textContent = r ? r.toFixed(1) : '--';

  const trend = ef && es ? (ef > es ? 'BULLISH' : ef < es ? 'BEARISH' : 'NEUTRAL') : 'NEUTRAL';
  const el = $('val-trend');
  el.textContent = trend;
  el.className = `trend-pill ${trend === 'BULLISH' ? 'bull' : trend === 'BEARISH' ? 'bear' : 'neutral'}`;
}

function renderTradePreview() {
  const lot = Math.max(0.01, Number($('trade-lot').value || 0.1));
  const slPips = Math.max(0, Number($('trade-sl-pips').value || 0));
  const tpPips = Math.max(0, Number($('trade-tp-pips').value || 0));
  const price = state.quote?.mid || 2650;
  const lev = state.account?.leverage || 200;

  const pipVal = lot * 10; // $10 per pip per 1.00 lot on XAUUSD
  const estMargin = (lot * 100 * price) / lev;
  $('lot-info').textContent = `1 pip = $${pipVal.toFixed(2)} | Margin ~$${estMargin.toFixed(0)}`;

  const riskUsd = slPips * pipVal;
  const rewardUsd = tpPips * pipVal;
  const rr = slPips > 0 && tpPips > 0 ? (tpPips / slPips).toFixed(1) : '—';

  $('rr-preview').innerHTML = `
    <span>Risk: <b class="sell-color">${slPips > 0 ? `-$${riskUsd.toFixed(2)}` : 'Off'}</b></span>
    <span>Reward: <b class="buy-color">${tpPips > 0 ? `+$${rewardUsd.toFixed(2)}` : 'Off'}</b></span>
    <span>RR: <b>${rr === '—' ? '—' : `1 : ${rr}`}</b></span>
  `;
}

function renderPositions() {
  const list = state.positions || [];
  $('cnt-positions').textContent = list.length;
  const tbody = $('tbody-positions');

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="empty-row">Belum ada posisi terbuka. Tekan tombol BUY / SELL atau aktifkan AUTO-BOT.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((p) => {
      const cls = p.netProfit > 0 ? 'buy-color' : p.netProfit < 0 ? 'sell-color' : '';
      const srcTag = p.source === 'bot' ? ' 🤖' : '';
      return `
        <tr>
          <td>#${p.ticket}${srcTag}</td>
          <td><span class="side-pill ${p.side}">${p.side}</span></td>
          <td>${Number(p.lots).toFixed(2)}</td>
          <td>${fmtPrice(p.openPrice)}</td>
          <td>${fmtPrice(p.currentPrice)}</td>
          <td class="sell-color">${fmtPrice(p.sl)}</td>
          <td class="buy-color">${fmtPrice(p.tp)}</td>
          <td class="${cls}">${p.pips >= 0 ? '+' : ''}${Number(p.pips || 0).toFixed(1)}</td>
          <td class="${cls}"><strong>${fmtSigned(p.netProfit)}</strong></td>
          <td>
            <div class="act-group">
              <button class="act-btn" onclick="openModifyModal(${p.ticket}, ${p.sl ?? 'null'}, ${p.tp ?? 'null'})">SL/TP</button>
              <button class="act-btn" onclick="doBreakEven(${p.ticket})">BE</button>
              ${p.lots >= 0.02 ? `<button class="act-btn" onclick="doClosePosition(${p.ticket}, ${(p.lots / 2).toFixed(2)})">50%</button>` : ''}
              <button class="act-btn close" onclick="doClosePosition(${p.ticket})">Close</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderPending() {
  const list = state.pendingOrders || [];
  $('cnt-pending').textContent = list.length;
  const tbody = $('tbody-pending');

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="empty-row">Tidak ada pending order aktif.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map(
      (o) => `
      <tr>
        <td>#${o.ticket}</td>
        <td><span class="side-pill ${o.side}">${o.orderType}</span></td>
        <td>${Number(o.lots).toFixed(2)}</td>
        <td><strong>${fmtPrice(o.targetPrice)}</strong></td>
        <td class="sell-color">${fmtPrice(o.sl)}</td>
        <td class="buy-color">${fmtPrice(o.tp)}</td>
        <td>${o.comment || '—'}</td>
        <td><button class="act-btn close" onclick="doCancelPending(${o.ticket})">Batal</button></td>
      </tr>
    `
    )
    .join('');
}

function renderHistory() {
  const list = state.history || [];
  $('cnt-history').textContent = list.length;
  const tbody = $('tbody-history');

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-row">Belum ada riwayat transaksi tertutup.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .slice(0, 60)
    .map((h) => {
      const cls = h.netProfit > 0 ? 'buy-color' : h.netProfit < 0 ? 'sell-color' : '';
      return `
        <tr>
          <td>#${h.ticket}</td>
          <td><span class="side-pill ${h.side}">${h.side}</span></td>
          <td>${Number(h.lots).toFixed(2)}</td>
          <td>${fmtPrice(h.openPrice)}</td>
          <td>${fmtPrice(h.closePrice)}</td>
          <td class="${cls}">${h.pips >= 0 ? '+' : ''}${Number(h.pips || 0).toFixed(1)}</td>
          <td class="${cls}"><strong>${fmtSigned(h.netProfit)}</strong></td>
          <td>${h.reason || 'Closed'}</td>
          <td class="muted">${fmtTime(h.closedAt)}</td>
        </tr>
      `;
    })
    .join('');
}

function renderBotState() {
  if (!state.bot) return;
  const b = state.bot;
  const masterBtn = $('btn-bot-master');
  masterBtn.className = `btn-bot ${b.enabled ? 'on' : 'off'}`;
  $('bot-master-text').textContent = b.enabled ? 'AUTO-BOT: ON' : 'AUTO-BOT: OFF';

  const an = b.analysis || {};
  const sig = an.signal || 'WAIT';
  const sigEl = $('radar-signal');
  sigEl.textContent = sig;
  sigEl.className = `signal-badge ${sig.toLowerCase()}`;
  $('radar-reason').textContent = an.reason || 'Menunggu sinyal...';

  const sup = an.nearestSupport || state.indicators?.srLevels?.nearestSupport;
  const res = an.nearestResistance || state.indicators?.srLevels?.nearestResistance;
  $('radar-sup').textContent = sup ? `${sup.price.toFixed(2)} (${sup.touches}x)` : '—';
  $('radar-res').textContent = res ? `${res.price.toFixed(2)} (${res.touches}x)` : '—';

  const newsEl = $('guard-news');
  if (an.newsOk === false && an.activeNews) {
    newsEl.textContent = `NEWS PAUSE: ${an.activeNews.title.slice(0, 18)}`;
    newsEl.className = 'guard-pill bad';
  } else if (an.nextNews && an.nextNews.minutesAway <= 180) {
    newsEl.textContent = `News ${an.nextNews.minutesAway}m`;
    newsEl.className = 'guard-pill ok';
  } else {
    newsEl.textContent = b.settings?.useNewsFilter ? 'News OK' : 'News Off';
    newsEl.className = 'guard-pill ok';
  }

  const htfEl = $('guard-htf');
  const htfBias = an.htfBias || 'NEUTRAL';
  htfEl.textContent = `H1: ${htfBias}`;
  htfEl.className = `guard-pill ${htfBias === 'BEARISH' ? 'bad' : 'ok'}`;

  const sp = $('guard-spread');
  sp.textContent = an.spreadOk === false ? 'Spread Lebar' : 'Spread OK';
  sp.className = `guard-pill ${an.spreadOk === false ? 'bad' : 'ok'}`;

  const ses = $('guard-session');
  ses.textContent = an.sessionOk === false ? `Sesi Off (${an.wibHour ?? '--'} WIB)` : 'Sesi OK';
  ses.className = `guard-pill ${an.sessionOk === false ? 'bad' : 'ok'}`;

  const atrEl = $('guard-atr');
  atrEl.textContent = an.atrOk === false ? 'ATR Ekstrem' : `ATR ${an.atr ? `$${an.atr.toFixed(2)}` : 'OK'}`;
  atrEl.className = `guard-pill ${an.atrOk === false ? 'bad' : 'ok'}`;

  const rk = $('guard-risk');
  rk.textContent = an.dailyRiskOk === false
    ? 'Max Loss!'
    : an.dailyTradesOk === false
      ? `Max Trade (${an.dailyTradesCount})`
      : `Trade ${an.dailyTradesCount ?? 0}/${b.settings?.maxDailyTrades ?? 200}`;
  rk.className = `guard-pill ${an.dailyRiskOk === false || an.dailyTradesOk === false ? 'bad' : 'ok'}`;

  const logsEl = $('bot-log-list');
  logsEl.innerHTML = (b.logs || [])
    .map(
      (l) => `
      <div class="log-item">
        <span class="log-time">${fmtTime(l.time)}</span>
        <span class="log-lvl ${l.level}">${l.level}</span>
        <span>${l.message}</span>
      </div>
    `
    )
    .join('');
}

function syncBotFormFromState() {
  if (!state.bot?.settings) return;
  const s = state.bot.settings;
  $('bot-strategy').value = s.strategyType || 'sr_hybrid';
  $('bot-pos-mode').value = s.positionMode || 'multi';
  $('bot-sensitivity').value = s.sensitivity || 'aktif';
  $('bot-max-pos').value = s.maxOpenPositions ?? 10;
  $('bot-min-layer').value = s.minLayerDistancePips ?? 20;
  $('bot-tf').value = s.timeframe;
  $('bot-sr-zone').value = s.srZonePips ?? 15;
  $('bot-sr-lookback').value = s.srLookback ?? 80;
  $('bot-max-daily-trades').value = s.maxDailyTrades ?? 200;
  $('bot-ema-fast').value = s.emaFast;
  $('bot-ema-slow').value = s.emaSlow;
  $('bot-sess-start').value = s.sessionStartWib ?? 14;
  $('bot-sess-end').value = s.sessionEndWib ?? 23;
  $('bot-lot-mode').value = s.lotMode;
  $('bot-lot-val').value = s.lotMode === 'risk' ? s.riskPercent : s.fixedLot;
  $('lbl-bot-lot-val').textContent = s.lotMode === 'risk' ? 'Risk per Trade (%)' : 'Fixed Lot';
  $('bot-sl').value = s.slPips;
  $('bot-tp').value = s.tpPips;
  $('bot-max-spread').value = s.maxSpreadPoints;
  $('bot-news-before').value = s.newsBeforeMin ?? 15;
  $('bot-news-after').value = s.newsAfterMin ?? 15;
  $('bot-daily-loss').value = s.dailyMaxLossPct;
  $('bot-use-news').checked = Boolean(s.useNewsFilter);
  $('bot-news-be').checked = Boolean(s.newsAutoBreakEven);
  $('bot-use-htf').checked = Boolean(s.useHtfFilter);
  $('bot-use-session').checked = Boolean(s.useSessionFilter);
  $('bot-use-atr').checked = Boolean(s.useAtrFilter);
  $('bot-sr-dynamic').checked = Boolean(s.srUseDynamicSlTp);
  $('bot-auto-partial').checked = Boolean(s.autoPartialTp);
  $('bot-auto-be').checked = Boolean(s.autoBreakEven);
  $('bot-auto-trail').checked = Boolean(s.autoTrailing);
}

// ==========================================
// 2. High-DPI Candlestick Chart Renderer
// ==========================================
function drawChart() {
  const canvas = $('xau-chart');
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  const dpr = window.devicePixelRatio || 1;
  const W = Math.floor(rect.width);
  const H = Math.floor(rect.height);
  if (canvas.width !== Math.floor(W * dpr) || canvas.height !== Math.floor(H * dpr)) {
    canvas.width = Math.floor(W * dpr);
    canvas.height = Math.floor(H * dpr);
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const candles = state.candles.slice(-state.visibleBars);
  if (!candles.length) return;

  const padTop = 18;
  const padBottom = 26;
  const padRight = 68;
  const padLeft = 10;
  const chartW = W - padLeft - padRight;
  const chartH = H - padTop - padBottom;

  const offset = state.candles.length - candles.length;
  const emaF = state.indicators.emaFast || [];
  const emaS = state.indicators.emaSlow || [];

  // Compute min/max price including Bid/Ask & open SL/TP nearby
  let minP = Infinity;
  let maxP = -Infinity;
  for (let i = 0; i < candles.length; i++) {
    minP = Math.min(minP, candles[i].low);
    maxP = Math.max(maxP, candles[i].high);
    const ef = emaF[offset + i];
    const es = emaS[offset + i];
    if (ef) { minP = Math.min(minP, ef); maxP = Math.max(maxP, ef); }
    if (es) { minP = Math.min(minP, es); maxP = Math.max(maxP, es); }
  }
  if (state.quote?.bid) {
    minP = Math.min(minP, state.quote.bid);
    maxP = Math.max(maxP, state.quote.ask);
  }

  const range = Math.max(1.2, maxP - minP);
  minP -= range * 0.1;
  maxP += range * 0.1;

  const yOf = (price) => padTop + ((maxP - price) / (maxP - minP)) * chartH;
  const stepX = chartW / candles.length;
  const barW = Math.max(3, Math.floor(stepX * 0.66));

  // Horizontal Grid & Price Axis
  ctx.strokeStyle = 'rgba(36, 50, 76, 0.45)';
  ctx.lineWidth = 1;
  ctx.font = '11px -apple-system, monospace';
  ctx.fillStyle = '#6d7d99';

  const gridLines = 6;
  for (let g = 0; g <= gridLines; g++) {
    const y = padTop + (chartH / gridLines) * g;
    const price = maxP - ((maxP - minP) / gridLines) * g;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(W - padRight, y);
    ctx.stroke();
    ctx.fillText(price.toFixed(2), W - padRight + 6, y + 4);
  }

  // Right price axis separator
  ctx.strokeStyle = '#24324c';
  ctx.beginPath();
  ctx.moveTo(W - padRight, 0);
  ctx.lineTo(W - padRight, H - padBottom);
  ctx.stroke();

  // Auto-Detected Support & Resistance Zones (behind candles)
  const srZones = state.showSRZones ? (state.indicators?.srLevels?.zones || []) : [];
  for (const z of srZones) {
    if (z.bandHigh < minP || z.bandLow > maxP) continue;
    const yTop = Math.max(padTop, yOf(z.bandHigh));
    const yBot = Math.min(H - padBottom, yOf(z.bandLow));
    const yMid = yOf(z.price);
    const isSup = z.type === 'SUPPORT';

    ctx.fillStyle = isSup ? 'rgba(16, 185, 129, 0.11)' : 'rgba(239, 68, 68, 0.11)';
    ctx.fillRect(padLeft, yTop, chartW, Math.max(4, yBot - yTop));

    ctx.save();
    ctx.strokeStyle = isSup ? 'rgba(16, 185, 129, 0.55)' : 'rgba(239, 68, 68, 0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(padLeft, yMid);
    ctx.lineTo(W - padRight, yMid);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = isSup ? '#34d399' : '#f87171';
    ctx.font = 'bold 10px -apple-system, sans-serif';
    ctx.fillText(`${z.label} ${z.price.toFixed(2)} (${z.touches}x)`, padLeft + 6, Math.max(padTop + 10, yTop + 11));
  }

  // Candles
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const cx = padLeft + i * stepX + stepX / 2;
    const isBull = c.close >= c.open;
    const color = isBull ? '#10b981' : '#ef4444';

    const yH = yOf(c.high);
    const yL = yOf(c.low);
    const yO = yOf(c.open);
    const yC = yOf(c.close);

    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(cx, yH);
    ctx.lineTo(cx, yL);
    ctx.stroke();

    ctx.fillStyle = color;
    const bodyTop = Math.min(yO, yC);
    const bodyH = Math.max(1.5, Math.abs(yC - yO));
    ctx.fillRect(cx - barW / 2, bodyTop, barW, bodyH);

    // Time labels along bottom
    if (i % Math.max(1, Math.floor(candles.length / 6)) === 0) {
      const dt = new Date(c.time * 1000);
      const label = dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
      ctx.fillStyle = '#6d7d99';
      ctx.fillText(label, cx - 16, H - 8);
    }
  }

  // EMA Overlay helper
  const drawLine = (arr, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < candles.length; i++) {
      const val = arr[offset + i];
      if (val === null || val === undefined) continue;
      const x = padLeft + i * stepX + stepX / 2;
      const y = yOf(val);
      if (!started) { ctx.moveTo(x, y); started = true; }
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  drawLine(emaF, '#38bdf8');
  drawLine(emaS, '#f5b942');

  // Helper for horizontal order/price lines
  const drawHLine = (price, color, label, dashed = true) => {
    if (!price || price < minP || price > maxP) return;
    const y = yOf(price);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    if (dashed) ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(W - padRight, y);
    ctx.stroke();
    ctx.restore();

    // Right price pill
    ctx.fillStyle = color;
    ctx.fillRect(W - padRight + 2, y - 9, padRight - 4, 18);
    ctx.fillStyle = '#0b0f17';
    ctx.font = 'bold 10px -apple-system, monospace';
    ctx.fillText(price.toFixed(2), W - padRight + 6, y + 3);

    if (label) {
      ctx.fillStyle = color;
      ctx.font = 'bold 10px -apple-system, sans-serif';
      ctx.fillText(label, padLeft + 6, y - 4);
    }
  };

  // Plot Open Positions (Entry, SL, TP)
  for (const pos of state.positions) {
    const col = pos.side === 'BUY' ? '#10b981' : '#ef4444';
    drawHLine(pos.openPrice, col, `${pos.side} ${pos.lots}L (${fmtSigned(pos.netProfit)})`, false);
    if (pos.sl) drawHLine(pos.sl, '#f87171', `SL #${pos.ticket}`, true);
    if (pos.tp) drawHLine(pos.tp, '#34d399', `TP #${pos.ticket}`, true);
  }

  // Plot Pending Orders
  for (const ord of state.pendingOrders) {
    drawHLine(ord.targetPrice, '#f5b942', `${ord.orderType} ${ord.lots}L`, true);
  }

  // Live Bid & Ask lines
  if (state.quote?.bid) {
    drawHLine(state.quote.ask, '#10b981', '', true);
    drawHLine(state.quote.bid, '#ef4444', '', false);
  }

  // Crosshair on hover
  if (state.hoverIdx >= 0 && state.hoverIdx < candles.length) {
    const hx = padLeft + state.hoverIdx * stepX + stepX / 2;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, padTop);
    ctx.lineTo(hx, H - padBottom);
    ctx.stroke();
    ctx.restore();
  }
}

// ==========================================
// 3. Trading Actions
// ==========================================
async function executeOrder(orderType) {
  try {
    const lots = Number($('trade-lot').value || 0.1);
    const slPips = Number($('trade-sl-pips').value || 0);
    const tpPips = Number($('trade-tp-pips').value || 0);
    const entryPrice = orderType !== 'BUY' && orderType !== 'SELL'
      ? Number($('pending-price').value)
      : null;

    const res = await api('/api/orders', {
      method: 'POST',
      body: {
        orderType,
        lots,
        entryPrice,
        slPips: slPips > 0 ? slPips : null,
        tpPips: tpPips > 0 ? tpPips : null,
        comment: '1-Click Panel',
        source: 'manual',
      },
    });
    const ord = res.order;
    toast(`${orderType} ${lots.toFixed(2)} lot XAUUSD @ ${fmtPrice(ord.openPrice || ord.targetPrice)} berhasil!`, 'ok');
    loadFullState();
  } catch (err) {
    toast(err.message, 'err');
  }
}

window.openModifyModal = (ticket, sl, tp) => {
  state.modifyingTicket = ticket;
  $('mod-title').textContent = `Edit SL / TP — Posisi #${ticket}`;
  $('mod-sl').value = sl ?? '';
  $('mod-tp').value = tp ?? '';
  $('modify-modal').classList.remove('hidden');
};

window.doBreakEven = async (ticket) => {
  try {
    await api(`/api/positions/${ticket}/breakeven`, { method: 'POST', body: { lockPips: 2 } });
    toast(`Break-Even dipasang pada posisi #${ticket}`, 'ok');
    loadFullState();
  } catch (err) {
    toast(err.message, 'err');
  }
};

window.doClosePosition = async (ticket, lots = null) => {
  try {
    const res = await api(`/api/positions/${ticket}/close`, {
      method: 'POST',
      body: { lots: lots ? Number(lots) : null },
    });
    const d = res.deal;
    toast(`Posisi #${ticket} ditutup (${d?.netProfit !== undefined ? fmtSigned(d.netProfit) : 'OK'})`, 'ok');
    loadFullState();
  } catch (err) {
    toast(err.message, 'err');
  }
};

window.doCancelPending = async (ticket) => {
  try {
    await api(`/api/pending/${ticket}`, { method: 'DELETE' });
    toast(`Pending order #${ticket} dibatalkan.`, 'ok');
    loadFullState();
  } catch (err) {
    toast(err.message, 'err');
  }
};

async function closeAllBy(filter) {
  try {
    const res = await api('/api/positions/close-all', { method: 'POST', body: { filter } });
    const count = Array.isArray(res.closed) ? res.closed.length : 1;
    toast(`Close ${filter.toUpperCase()}: ${count} posisi diproses.`, 'ok');
    loadFullState();
  } catch (err) {
    toast(err.message, 'err');
  }
}

// ==========================================
// 4. Event Wiring
// ==========================================
function bindEvents() {
  // Timeframe switch
  document.querySelectorAll('.tf-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tf-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.timeframe = btn.dataset.tf;
      refreshCandles();
    });
  });

  // Bottom Terminal tabs
  document.querySelectorAll('.term-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.term-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // Right Sidebar tabs
  document.querySelectorAll('.side-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.side-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.side-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`side-${btn.dataset.side}`).classList.add('active');
    });
  });

  // Order Mode (Market vs Pending)
  $('order-mode').addEventListener('change', (e) => {
    const isMarket = e.target.value === 'MARKET';
    $('pending-price-group').classList.toggle('hidden', isMarket);
    $('market-buttons').classList.toggle('hidden', !isMarket);
    $('btn-place-pending').classList.toggle('hidden', isMarket);
    if (!isMarket && state.quote) {
      const m = e.target.value;
      const offset = m === 'BUY_LIMIT' || m === 'SELL_STOP' ? -3.0 : 3.0;
      $('pending-price').value = (state.quote.mid + offset).toFixed(2);
    }
  });

  $('btn-fill-price').addEventListener('click', () => {
    if (!state.quote) return;
    const m = $('order-mode').value;
    const offset = m === 'BUY_LIMIT' || m === 'SELL_STOP' ? -2.5 : 2.5;
    $('pending-price').value = (state.quote.mid + offset).toFixed(2);
  });

  // Lot Stepper & Presets
  $('lot-minus').addEventListener('click', () => {
    const v = Math.max(0.01, Number($('trade-lot').value || 0.1) - 0.01);
    $('trade-lot').value = v.toFixed(2);
    renderTradePreview();
  });
  $('lot-plus').addEventListener('click', () => {
    const v = Math.min(50, Number($('trade-lot').value || 0.1) + 0.01);
    $('trade-lot').value = v.toFixed(2);
    renderTradePreview();
  });
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('trade-lot').value = btn.dataset.lot;
      renderTradePreview();
    });
  });
  ['trade-lot', 'trade-sl-pips', 'trade-tp-pips'].forEach((id) => {
    $(id).addEventListener('input', renderTradePreview);
  });

  document.querySelectorAll('.sltp-preset').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.sltp-preset').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      $('trade-sl-pips').value = btn.dataset.sl;
      $('trade-tp-pips').value = btn.dataset.tp;
      renderTradePreview();
    });
  });

  // Execute BUY / SELL / Pending
  $('btn-buy').addEventListener('click', () => executeOrder('BUY'));
  $('btn-sell').addEventListener('click', () => executeOrder('SELL'));
  $('btn-place-pending').addEventListener('click', () => executeOrder($('order-mode').value));

  // Quick Close buttons
  $('btn-close-profit').addEventListener('click', () => closeAllBy('profit'));
  $('btn-close-loss').addEventListener('click', () => closeAllBy('loss'));
  $('btn-close-all').addEventListener('click', () => closeAllBy('all'));

  // Auto-Bot Master Toggle
  $('btn-bot-master').addEventListener('click', async () => {
    try {
      const next = !state.bot?.enabled;
      const res = await api('/api/bot/toggle', { method: 'POST', body: { enabled: next } });
      state.bot = res.bot;
      renderBotState();
      toast(next ? 'AUTO-BOT XAUUSD AKTIF!' : 'AUTO-BOT dimatikan.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Bot Lot Mode label toggle
  $('bot-lot-mode').addEventListener('change', (e) => {
    const isRisk = e.target.value === 'risk';
    $('lbl-bot-lot-val').textContent = isRisk ? 'Risk per Trade (%)' : 'Fixed Lot';
    $('bot-lot-val').value = isRisk ? '1.0' : '0.10';
  });

  // Toggle S&R Zones overlay on chart
  $('btn-toggle-sr').addEventListener('click', () => {
    state.showSRZones = !state.showSRZones;
    const btn = $('btn-toggle-sr');
    btn.classList.toggle('active', state.showSRZones);
    btn.textContent = state.showSRZones ? 'Zona S&R: ON' : 'Zona S&R: OFF';
    drawChart();
  });

  // 1-Click Ideal Bot Presets
  const BOT_PRESETS = {
    modal_200: {
      label: 'Modal Kecil $200 (0.01 Lot, Max 10 Pos / 200 Trade)',
      settings: {
        strategyType: 'sr_hybrid', timeframe: 'M5', sensitivity: 'aktif',
        positionMode: 'multi', maxOpenPositions: 10, minLayerDistancePips: 20,
        srZonePips: 15, srLookback: 80, srUseDynamicSlTp: true,
        emaFast: 9, emaSlow: 21, lotMode: 'risk', fixedLot: 0.01, riskPercent: 1.0,
        slPips: 25, tpPips: 50, maxSpreadPoints: 40, dailyMaxLossPct: 4.0, maxDailyTrades: 200,
        useHtfFilter: false, useSessionFilter: false, useAtrFilter: true,
        autoPartialTp: true, partialTpTriggerPips: 25,
        autoBreakEven: true, breakEvenTriggerPips: 15, breakEvenLockPips: 3,
        autoTrailing: true, trailingStartPips: 22, trailingDistancePips: 14,
      },
    },
    balanced_pro: {
      label: 'Balanced Pro (Max 10 Pos / 200 Trade)',
      settings: {
        strategyType: 'sr_hybrid', timeframe: 'M5', sensitivity: 'aktif',
        positionMode: 'multi', maxOpenPositions: 10, minLayerDistancePips: 20,
        srZonePips: 15, srLookback: 80, srUseDynamicSlTp: true,
        emaFast: 9, emaSlow: 21, lotMode: 'risk', riskPercent: 0.75,
        slPips: 30, tpPips: 60, maxSpreadPoints: 40, dailyMaxLossPct: 3.0, maxDailyTrades: 200,
        useHtfFilter: false, useSessionFilter: false, useAtrFilter: true,
        autoPartialTp: true, partialTpTriggerPips: 25,
        autoBreakEven: true, breakEvenTriggerPips: 18, breakEvenLockPips: 3,
        autoTrailing: true, trailingStartPips: 26, trailingDistancePips: 16,
      },
    },
    scalping_aktif: {
      label: 'Scalping Aktif (Max 10 Pos / 200 Trade)',
      settings: {
        strategyType: 'sr_hybrid', timeframe: 'M5', sensitivity: 'aktif',
        positionMode: 'multi', maxOpenPositions: 10, minLayerDistancePips: 15,
        srZonePips: 14, srLookback: 70, srUseDynamicSlTp: false,
        emaFast: 9, emaSlow: 21, lotMode: 'risk', riskPercent: 0.5,
        slPips: 22, tpPips: 44, maxSpreadPoints: 40, dailyMaxLossPct: 3.0, maxDailyTrades: 200,
        useHtfFilter: false, useSessionFilter: false, useAtrFilter: true,
        autoPartialTp: true, partialTpTriggerPips: 20,
        autoBreakEven: true, breakEvenTriggerPips: 15, breakEvenLockPips: 2,
        autoTrailing: true, trailingStartPips: 22, trailingDistancePips: 12,
      },
    },
    safe_live: {
      label: 'Safe Live (Konservatif untuk Akun Real)',
      settings: {
        strategyType: 'sr_hybrid', timeframe: 'M15', sensitivity: 'normal',
        positionMode: 'pyramiding', maxOpenPositions: 2, minLayerDistancePips: 25,
        srZonePips: 18, srLookback: 80, srUseDynamicSlTp: true,
        emaFast: 9, emaSlow: 21, lotMode: 'risk', riskPercent: 0.5,
        slPips: 35, tpPips: 75, maxSpreadPoints: 40, dailyMaxLossPct: 2.0, maxDailyTrades: 6,
        useHtfFilter: true, useSessionFilter: true, sessionStartWib: 14, sessionEndWib: 23, useAtrFilter: true,
        autoPartialTp: true, partialTpTriggerPips: 32,
        autoBreakEven: true, breakEvenTriggerPips: 22, breakEvenLockPips: 3,
        autoTrailing: true, trailingStartPips: 30, trailingDistancePips: 18,
      },
    },
  };

  document.querySelectorAll('.bot-preset').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const p = BOT_PRESETS[btn.dataset.preset];
      if (!p) return;
      document.querySelectorAll('.bot-preset').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      try {
        const res = await api('/api/bot/settings', { method: 'POST', body: p.settings });
        state.bot = res.bot;
        syncBotFormFromState();
        renderBotState();
        refreshCandles();
        toast(`Preset "${p.label}" langsung diterapkan!`, 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  });

  // Save Auto-Bot settings
  $('btn-save-bot').addEventListener('click', async () => {
    try {
      const lotMode = $('bot-lot-mode').value;
      const payload = {
        strategyType: $('bot-strategy').value,
        positionMode: $('bot-pos-mode').value,
        sensitivity: $('bot-sensitivity').value,
        maxOpenPositions: Number($('bot-max-pos').value),
        minLayerDistancePips: Number($('bot-min-layer').value),
        timeframe: $('bot-tf').value,
        srZonePips: Number($('bot-sr-zone').value),
        srLookback: Number($('bot-sr-lookback').value),
        maxDailyTrades: Number($('bot-max-daily-trades').value),
        emaFast: Number($('bot-ema-fast').value),
        emaSlow: Number($('bot-ema-slow').value),
        sessionStartWib: Number($('bot-sess-start').value),
        sessionEndWib: Number($('bot-sess-end').value),
        useHtfFilter: $('bot-use-htf').checked,
        useSessionFilter: $('bot-use-session').checked,
        useAtrFilter: $('bot-use-atr').checked,
        srUseDynamicSlTp: $('bot-sr-dynamic').checked,
        autoPartialTp: $('bot-auto-partial').checked,
        lotMode,
        fixedLot: lotMode === 'fixed' ? Number($('bot-lot-val').value) : undefined,
        riskPercent: lotMode === 'risk' ? Number($('bot-lot-val').value) : undefined,
        slPips: Number($('bot-sl').value),
        tpPips: Number($('bot-tp').value),
        maxSpreadPoints: Number($('bot-max-spread').value),
        newsBeforeMin: Number($('bot-news-before').value),
        newsAfterMin: Number($('bot-news-after').value),
        useNewsFilter: $('bot-use-news').checked,
        newsAutoBreakEven: $('bot-news-be').checked,
        dailyMaxLossPct: Number($('bot-daily-loss').value),
        autoBreakEven: $('bot-auto-be').checked,
        autoTrailing: $('bot-auto-trail').checked,
      };
      const res = await api('/api/bot/settings', { method: 'POST', body: payload });
      state.bot = res.bot;
      renderBotState();
      refreshCandles();
      toast('Pengaturan Pro Auto-Bot disimpan.', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // News Filter controls
  $('btn-news-refresh').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/news/refresh', { method: 'POST' }).then((r) => r.json());
      if (res.news) state.news = res.news;
      renderNewsTab();
      toast(res.ok ? `Kalender USD diperbarui (${res.count} berita minggu ini)` : `Offline: ${res.error || 'gunakan jadwal manual'}`, res.ok ? 'ok' : 'err');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('btn-news-test').addEventListener('click', async () => {
    try {
      const res = await api('/api/news/custom', {
        method: 'POST',
        body: { title: 'US Non-Farm Payrolls (Tes)', inMinutes: 5, impact: 'HIGH' },
      });
      state.news = res.news;
      renderNewsTab();
      toast('Simulasi berita NFP (+5m) ditambahkan — News Guard aktif pause!', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('btn-news-add').addEventListener('click', async () => {
    try {
      const title = $('news-custom-title').value.trim() || 'USD High-Impact News';
      const inMinutes = Number($('news-custom-min').value || 10);
      const res = await api('/api/news/custom', {
        method: 'POST',
        body: { title, inMinutes, impact: 'HIGH' },
      });
      $('news-custom-title').value = '';
      state.news = res.news;
      renderNewsTab();
      toast(`Jadwal "${title}" (${inMinutes} menit lagi) ditambahkan.`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // 1-Click Strategy Backtest Runner
  $('btn-run-backtest').addEventListener('click', async () => {
    const btn = $('btn-run-backtest');
    btn.disabled = true;
    btn.textContent = 'Menjalankan Backtest...';
    try {
      const bars = Number($('bt-bars').value || 1000);
      const res = await api('/api/backtest', { method: 'POST', body: { bars } });
      renderBacktestResult(res.result);
      toast(`Backtest selesai (${res.result.totalTrades} trade, Return ${res.result.returnPct >= 0 ? '+' : ''}${res.result.returnPct}%)`, 'ok');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Jalankan Backtest (Setting Bot Saat Ini)';
    }
  });

  // Simulator controls
  document.querySelectorAll('.speed-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api('/api/paper/control', { method: 'POST', body: { speed: Number(btn.dataset.speed) } });
      state.feed.speed = Number(btn.dataset.speed);
      renderHeaderAndAccount();
    });
  });

  $('btn-pause').addEventListener('click', async () => {
    const next = !state.feed.paused;
    await api('/api/paper/control', { method: 'POST', body: { paused: next } });
    state.feed.paused = next;
    renderHeaderAndAccount();
  });

  $('btn-shock-up').addEventListener('click', async () => {
    await api('/api/paper/control', { method: 'POST', body: { shock: { direction: 'up', dollars: 4.5 } } });
    refreshCandles();
    toast('Simulasi News Spike XAUUSD (+$4.50)', 'ok');
  });

  $('btn-shock-down').addEventListener('click', async () => {
    await api('/api/paper/control', { method: 'POST', body: { shock: { direction: 'down', dollars: 4.5 } } });
    refreshCandles();
    toast('Simulasi News Drop XAUUSD (-$4.50)', 'ok');
  });

  $('btn-sync-live').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/paper/sync-live', { method: 'POST' }).then((r) => r.json());
      if (res.synced) {
        toast(`Harga XAUUSD disinkronkan ke spot live: $${res.price.toFixed(2)}`, 'ok');
        loadFullState();
      } else {
        toast(res.reason || 'Feed spot tidak tersedia saat offline.', 'err');
      }
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Broker Modal
  $('btn-broker-modal').addEventListener('click', () => {
    $('broker-modal').classList.remove('hidden');
  });

  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
  });

  document.querySelectorAll('.modal-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.modal-tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.bm-pane').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`bm-${btn.dataset.bmode}`).classList.add('active');
    });
  });

  $('btn-switch-paper').addEventListener('click', async () => {
    try {
      await api('/api/paper/control', {
        method: 'POST',
        body: {
          leverage: Number($('paper-leverage').value),
          accountType: $('paper-acctype').value,
        },
      });
      await api('/api/broker/connect', { method: 'POST', body: { mode: 'paper' } });
      $('broker-modal').classList.add('hidden');
      toast('Mode Paper Trading MT5 aktif.', 'ok');
      loadFullState();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('btn-reset-paper').addEventListener('click', async () => {
    try {
      await api('/api/paper/reset', {
        method: 'POST',
        body: {
          balance: Number($('paper-balance').value),
          leverage: Number($('paper-leverage').value),
          accountType: $('paper-acctype').value,
        },
      });
      $('broker-modal').classList.add('hidden');
      toast('Akun Paper MT5 di-reset bersih!', 'ok');
      loadFullState();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('btn-connect-metaapi').addEventListener('click', async () => {
    try {
      const credentials = {
        token: $('ma-token').value.trim(),
        accountId: $('ma-account').value.trim(),
        region: $('ma-region').value,
        symbol: $('ma-symbol').value.trim() || 'XAUUSD',
      };
      await api('/api/broker/connect', { method: 'POST', body: { mode: 'metaapi', credentials } });
      $('broker-modal').classList.add('hidden');
      toast('Terhubung ke MT5 Broker via MetaApi!', 'ok');
      loadFullState();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('btn-connect-bridge').addEventListener('click', async () => {
    try {
      const credentials = {
        secret: $('br-secret').value.trim(),
        symbol: $('br-symbol').value.trim() || 'XAUUSD',
      };
      await api('/api/broker/connect', { method: 'POST', body: { mode: 'mt5-bridge', credentials } });
      $('broker-modal').classList.add('hidden');
      toast('Terhubung ke MT5 Local Bridge EA!', 'ok');
      loadFullState();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Save SL/TP Modify Modal
  $('btn-save-modify').addEventListener('click', async () => {
    try {
      const slVal = $('mod-sl').value.trim();
      const tpVal = $('mod-tp').value.trim();
      await api(`/api/positions/${state.modifyingTicket}`, {
        method: 'PATCH',
        body: {
          sl: slVal === '' ? null : Number(slVal),
          tp: tpVal === '' ? null : Number(tpVal),
        },
      });
      $('modify-modal').classList.add('hidden');
      toast(`SL/TP posisi #${state.modifyingTicket} diperbarui.`, 'ok');
      loadFullState();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  // Chart hover & zoom
  const canvas = $('xau-chart');
  canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const candles = state.candles.slice(-state.visibleBars);
    if (!candles.length) return;
    const chartW = rect.width - 78;
    const idx = Math.floor(((x - 10) / chartW) * candles.length);
    if (idx >= 0 && idx < candles.length) {
      state.hoverIdx = idx;
      const c = candles[idx];
      const tt = $('chart-tooltip');
      tt.classList.remove('hidden');
      tt.innerHTML = `
        <span>O: <b>${c.open.toFixed(2)}</b></span>
        <span>H: <b class="buy-color">${c.high.toFixed(2)}</b></span>
        <span>L: <b class="sell-color">${c.low.toFixed(2)}</b></span>
        <span>C: <b>${c.close.toFixed(2)}</b></span>
      `;
      drawChart();
    }
  });

  canvas.addEventListener('mouseleave', () => {
    state.hoverIdx = -1;
    $('chart-tooltip').classList.add('hidden');
    drawChart();
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 10 : -10;
    state.visibleBars = Math.min(150, Math.max(30, state.visibleBars + delta));
    drawChart();
  }, { passive: false });

  window.addEventListener('resize', drawChart);
}

window.removeCustomNews = async (id) => {
  try {
    const res = await api(`/api/news/custom/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.news = res.news;
    renderNewsTab();
    toast('Jadwal berita manual dihapus.', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
};

function renderNewsTab() {
  const n = state.news;
  const tbody = $('tbody-news');
  if (!tbody) return;
  const list = n?.upcoming || [];
  $('cnt-news').textContent = list.length;

  const meta = $('news-feed-meta');
  if (n?.paused && n?.activeEvent) {
    meta.textContent = `NEWS PAUSE AKTIF: ${n.activeEvent.title}`;
    meta.className = 'sell-color';
  } else if (n?.lastFetchStatus === 'ok') {
    meta.textContent = `Kalender Live USD aktif (update ${fmtTime(n.lastFetchedAt)})`;
    meta.className = 'buy-color';
  } else {
    meta.textContent = 'Kalender offline / menunggu koneksi — Anda tetap bisa tambah jadwal manual.';
    meta.className = 'muted-small';
  }

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-row">Tidak ada berita High-Impact USD mendatang (atau sedang offline). Klik "Refresh Kalender Live" saat online atau tambah manual.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((ev) => {
      const dt = new Date(ev.timestamp);
      const wibStr = dt.toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      const m = ev.minutesAway;
      const cd = m <= 0 ? `${Math.abs(m)}m lalu` : m < 60 ? `${m}m lagi` : `${Math.floor(m / 60)}j ${m % 60}m`;
      const statusHtml = ev.isActive
        ? `<span class="side-pill SELL">PAUSE BOT</span>`
        : ev.source === 'manual'
          ? `<button class="act-btn close" onclick="removeCustomNews('${ev.id}')">Hapus</button>`
          : `<span class="muted-small">Terjadwal</span>`;

      return `
        <tr>
          <td>${wibStr} WIB</td>
          <td><strong>${cd}</strong></td>
          <td><span class="impact-pill ${ev.impact}">${ev.impact}</span></td>
          <td><strong>${ev.title}</strong></td>
          <td class="muted">${ev.forecast || '—'} / ${ev.previous || '—'}</td>
          <td>${statusHtml}</td>
        </tr>
      `;
    })
    .join('');
}

// Bootstrap
function renderBacktestResult(r) {
  $('bt-meta').textContent = `${r.strategyType.toUpperCase()} | TF ${r.timeframe} | ${r.barsTested} bars | Saldo Akhir: ${fmtMoney(r.finalBalance)}`;

  const netEl = $('bt-net');
  netEl.textContent = `${fmtSigned(r.netProfit)} (${r.returnPct >= 0 ? '+' : ''}${r.returnPct}%)`;
  netEl.className = r.netProfit >= 0 ? 'buy-color' : 'sell-color';

  $('bt-wr').textContent = `${r.winRate}% (${r.wins}W / ${r.losses}L)`;
  const pfEl = $('bt-pf');
  pfEl.textContent = Number(r.profitFactor).toFixed(2);
  pfEl.className = r.profitFactor >= 1.3 ? 'buy-color' : r.profitFactor < 1 ? 'sell-color' : 'gold-color';

  $('bt-dd').textContent = `-${r.maxDrawdownPct}% (${fmtMoney(r.maxDrawdownUsd)})`;
  $('bt-dd').className = r.maxDrawdownPct > 15 ? 'sell-color' : '';

  const expEl = $('bt-exp');
  expEl.textContent = fmtSigned(r.expectancyUsd);
  expEl.className = r.expectancyUsd >= 0 ? 'buy-color' : 'sell-color';

  $('bt-trades').textContent = `${r.totalTrades}`;
  drawEquityCurve(r.equityCurve || [], r.initialBalance);
}

function drawEquityCurve(curve, baseline) {
  const canvas = $('bt-equity-canvas');
  if (!canvas || !curve.length) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const dpr = window.devicePixelRatio || 1;
  const W = Math.floor(rect.width);
  const H = Math.floor(rect.height);
  canvas.width = Math.floor(W * dpr);
  canvas.height = Math.floor(H * dpr);

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const vals = curve.map((p) => p.equity);
  const minV = Math.min(baseline, ...vals);
  const maxV = Math.max(baseline, ...vals);
  const span = Math.max(10, maxV - minV);
  const pad = 12;

  const xOf = (i) => pad + (i / Math.max(1, curve.length - 1)) * (W - pad * 2);
  const yOf = (v) => pad + ((maxV - v) / span) * (H - pad * 2);

  // Baseline
  const baseY = yOf(baseline);
  ctx.save();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(pad, baseY);
  ctx.lineTo(W - pad, baseY);
  ctx.stroke();
  ctx.restore();

  const lastEq = vals[vals.length - 1];
  const lineCol = lastEq >= baseline ? '#10b981' : '#ef4444';

  ctx.strokeStyle = lineCol;
  ctx.lineWidth = 2;
  ctx.beginPath();
  curve.forEach((p, i) => {
    const x = xOf(i);
    const y = yOf(p.equity);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  ctx.fillStyle = '#94a3b8';
  ctx.font = '10px -apple-system, monospace';
  ctx.fillText(`Equity Curve: ${fmtMoney(baseline)} -> ${fmtMoney(lastEq)}`, pad + 4, 14);
}

bindEvents();
loadFullState().then(connectSSE);
