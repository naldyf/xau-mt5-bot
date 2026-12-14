import { clampLot, roundMoney, roundPrice, XAU_SPECS } from '../config.js';

/**
 * Live/Demo MetaTrader 5 Adapter via MetaApi.cloud REST API
 * Works natively on macOS, Linux, Windows, or Cloud without installing Windows MT5 locally.
 *
 * Docs: https://metaapi.cloud/docs/client/restApi/api/
 * Required credentials:
 *  - token     : MetaApi API Token
 *  - accountId : MetaApi Account ID connected to your MT5 broker (Demo or Real)
 *  - region    : MetaApi region (e.g. new-york, london, singapore)
 *  - symbol    : Broker XAU symbol name (XAUUSD, XAUUSDm, GOLD, XAUUSD.pro, etc.)
 */
export class MetaApiAdapter {
  constructor(options = {}) {
    this.name = 'MetaApi Cloud (MT5 Live/Demo)';
    this.mode = 'metaapi';
    this.token = options.token || '';
    this.accountId = options.accountId || '';
    this.region = options.region || 'new-york';
    this.symbol = options.symbol || 'XAUUSD';
    this.connected = false;
    this._cachedAccount = null;
  }

  configure({ token, accountId, region, symbol } = {}) {
    if (token !== undefined && token !== '') this.token = String(token).trim();
    if (accountId !== undefined && accountId !== '') this.accountId = String(accountId).trim();
    if (region) this.region = String(region).trim();
    if (symbol) this.symbol = String(symbol).trim();
  }

  getPublicConfig() {
    return {
      configured: Boolean(this.token && this.accountId),
      hasToken: Boolean(this.token),
      accountId: this.accountId ? `${this.accountId.slice(0, 6)}...` : '',
      region: this.region,
      symbol: this.symbol,
    };
  }

  isConnected() {
    return this.connected && Boolean(this.token && this.accountId);
  }

  _clientBaseUrl() {
    return `https://mt-client-api-v1.${this.region}.agiliumtrade.ai/users/current/accounts/${this.accountId}`;
  }

  _marketDataBaseUrl() {
    return `https://mt-market-data-client-api-v1.${this.region}.agiliumtrade.ai/users/current/accounts/${this.accountId}`;
  }

  async _request(url, { method = 'GET', body = null } = {}) {
    if (!this.token || !this.accountId) {
      throw new Error('MetaApi Token dan Account ID belum diisi.');
    }
    const headers = {
      'auth-token': this.token,
      'Content-Type': 'application/json',
    };
    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (!res.ok) {
      throw new Error(json?.message || json?.error || `MetaApi HTTP ${res.status}`);
    }
    return json;
  }

  async testConnection() {
    try {
      const info = await this._request(`${this._clientBaseUrl()}/account-information`);
      this.connected = true;
      this._cachedAccount = info;
      return {
        ok: true,
        message: `Terhubung ke ${info.broker || 'Broker MT5'} (Login: ${info.login}, Balance: $${info.balance})`,
      };
    } catch (err) {
      this.connected = false;
      return { ok: false, error: `MetaApi gagal konek: ${err.message}` };
    }
  }

  async getAccount() {
    const info = await this._request(`${this._clientBaseUrl()}/account-information`);
    this.connected = true;
    const balance = roundMoney(info.balance || 0);
    const equity = roundMoney(info.equity || balance);
    const usedMargin = roundMoney(info.margin || 0);
    const freeMargin = roundMoney(info.freeMargin ?? equity - usedMargin);
    const marginLevel = roundMoney(info.marginLevel || (usedMargin > 0 ? (equity / usedMargin) * 100 : 0));

    return {
      id: String(info.login || this.accountId),
      broker: info.broker || 'MetaApi MT5 Broker',
      currency: info.currency || 'USD',
      accountType: info.tradeAllowed ? 'live-mt5' : 'read-only',
      leverage: Number(info.leverage || 100),
      balance,
      equity,
      floatingProfit: roundMoney(equity - balance),
      usedMargin,
      freeMargin,
      marginLevel,
      marginCall: usedMargin > 0 && marginLevel <= XAU_SPECS.marginCallLevel,
      dailyPnL: roundMoney(equity - balance),
      dailyPnLPct: balance > 0 ? roundMoney(((equity - balance) / balance) * 100) : 0,
      stats: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, profitFactor: 0, netClosedPnL: 0 },
    };
  }

  async getQuote() {
    const p = await this._request(`${this._clientBaseUrl()}/symbols/${encodeURIComponent(this.symbol)}/current-price`);
    const bid = roundPrice(p.bid);
    const ask = roundPrice(p.ask);
    const spread = roundPrice(ask - bid);
    return {
      symbol: this.symbol,
      bid,
      ask,
      mid: roundPrice((bid + ask) / 2),
      spread,
      spreadPoints: Math.round(spread / XAU_SPECS.point),
      timestamp: p.time ? new Date(p.time).getTime() : Date.now(),
      regime: 'live',
    };
  }

  async getCandles(timeframe = 'M5', limit = 160) {
    const tfMap = { M1: '1m', M5: '5m', M15: '15m', H1: '1h' };
    const tf = tfMap[timeframe] || '5m';
    const raw = await this._request(
      `${this._marketDataBaseUrl()}/historical-market-data/symbols/${encodeURIComponent(this.symbol)}/timeframes/${tf}/candles?limit=${limit}`
    );
    return (Array.isArray(raw) ? raw : []).map((c) => ({
      time: Math.floor(new Date(c.time).getTime() / 1000),
      open: roundPrice(c.open),
      high: roundPrice(c.high),
      low: roundPrice(c.low),
      close: roundPrice(c.close),
      volume: Number(c.tickVolume || 0),
    }));
  }

  async getPositions() {
    const list = await this._request(`${this._clientBaseUrl()}/positions`);
    return (Array.isArray(list) ? list : [])
      .filter((p) => p.symbol === this.symbol)
      .map((p) => {
        const side = p.type === 'POSITION_TYPE_BUY' ? 'BUY' : 'SELL';
        const diff = side === 'BUY' ? p.currentPrice - p.openPrice : p.openPrice - p.currentPrice;
        return {
          ticket: Number(p.id),
          symbol: p.symbol,
          side,
          lots: Number(p.volume),
          openPrice: roundPrice(p.openPrice),
          currentPrice: roundPrice(p.currentPrice),
          sl: p.stopLoss ? roundPrice(p.stopLoss) : null,
          tp: p.takeProfit ? roundPrice(p.takeProfit) : null,
          profit: roundMoney(p.profit || 0),
          commission: roundMoney(p.commission || 0),
          swap: roundMoney(p.swap || 0),
          netProfit: roundMoney((p.profit || 0) + (p.commission || 0) + (p.swap || 0)),
          pips: roundPrice(diff / XAU_SPECS.pipSize),
          comment: p.comment || '',
          source: (p.comment || '').includes('AutoBot') ? 'bot' : 'manual',
          openedAt: p.time ? new Date(p.time).getTime() : Date.now(),
        };
      });
  }

  async getPendingOrders() {
    const list = await this._request(`${this._clientBaseUrl()}/orders`);
    return (Array.isArray(list) ? list : [])
      .filter((o) => o.symbol === this.symbol)
      .map((o) => ({
        ticket: Number(o.id),
        symbol: o.symbol,
        orderType: String(o.type || '').replace('ORDER_TYPE_', ''),
        side: String(o.type || '').includes('BUY') ? 'BUY' : 'SELL',
        lots: Number(o.volume),
        targetPrice: roundPrice(o.openPrice),
        sl: o.stopLoss ? roundPrice(o.stopLoss) : null,
        tp: o.takeProfit ? roundPrice(o.takeProfit) : null,
        comment: o.comment || '',
        createdAt: o.time ? new Date(o.time).getTime() : Date.now(),
      }));
  }

  async getHistory(limit = 50) {
    const startTime = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
    const endTime = new Date().toISOString();
    const res = await this._request(
      `${this._clientBaseUrl()}/history-deals/time/${encodeURIComponent(startTime)}/${encodeURIComponent(endTime)}`
    );
    const deals = Array.isArray(res) ? res : [];
    return deals
      .filter((d) => d.symbol === this.symbol && d.entryType === 'DEAL_ENTRY_OUT')
      .slice(-limit)
      .reverse()
      .map((d) => ({
        ticket: Number(d.positionId || d.id),
        symbol: d.symbol,
        side: d.type === 'DEAL_TYPE_SELL' ? 'BUY' : 'SELL',
        lots: Number(d.volume),
        openPrice: roundPrice(d.price),
        closePrice: roundPrice(d.price),
        profit: roundMoney(d.profit || 0),
        commission: roundMoney(d.commission || 0),
        swap: roundMoney(d.swap || 0),
        netProfit: roundMoney((d.profit || 0) + (d.commission || 0) + (d.swap || 0)),
        pips: 0,
        reason: d.comment || 'MT5 Deal',
        closedAt: d.time ? new Date(d.time).getTime() : Date.now(),
      }));
  }

  async placeOrder({ orderType = 'BUY', lots = 0.01, entryPrice = null, sl = null, tp = null, slPips = null, tpPips = null, comment = 'XAU WebBot' }) {
    const type = String(orderType).toUpperCase();
    const volume = clampLot(lots);
    const quote = await this.getQuote();
    const side = type.startsWith('BUY') ? 'BUY' : 'SELL';
    const refPrice = entryPrice ? roundPrice(entryPrice) : (side === 'BUY' ? quote.ask : quote.bid);

    let stopLoss = sl ? roundPrice(sl) : undefined;
    let takeProfit = tp ? roundPrice(tp) : undefined;
    if (!stopLoss && slPips) {
      stopLoss = roundPrice(side === 'BUY' ? refPrice - slPips * XAU_SPECS.pipSize : refPrice + slPips * XAU_SPECS.pipSize);
    }
    if (!takeProfit && tpPips) {
      takeProfit = roundPrice(side === 'BUY' ? refPrice + tpPips * XAU_SPECS.pipSize : refPrice - tpPips * XAU_SPECS.pipSize);
    }

    const actionMap = {
      BUY: 'ORDER_TYPE_BUY',
      SELL: 'ORDER_TYPE_SELL',
      BUY_LIMIT: 'ORDER_TYPE_BUY_LIMIT',
      SELL_LIMIT: 'ORDER_TYPE_SELL_LIMIT',
      BUY_STOP: 'ORDER_TYPE_BUY_STOP',
      SELL_STOP: 'ORDER_TYPE_SELL_STOP',
    };

    const payload = {
      actionType: actionMap[type],
      symbol: this.symbol,
      volume,
      stopLoss,
      takeProfit,
      comment,
    };
    if (type !== 'BUY' && type !== 'SELL') {
      payload.openPrice = refPrice;
    }

    const res = await this._request(`${this._clientBaseUrl()}/trade`, { method: 'POST', body: payload });
    return {
      ticket: Number(res.positionId || res.orderId || Date.now()),
      symbol: this.symbol,
      side,
      lots: volume,
      openPrice: refPrice,
      sl: stopLoss ?? null,
      tp: takeProfit ?? null,
      brokerResponse: res,
    };
  }

  async modifyPosition(ticket, { sl, tp }) {
    return this._request(`${this._clientBaseUrl()}/trade`, {
      method: 'POST',
      body: {
        actionType: 'POSITION_MODIFY',
        positionId: String(ticket),
        stopLoss: sl ? roundPrice(sl) : undefined,
        takeProfit: tp ? roundPrice(tp) : undefined,
      },
    });
  }

  async moveToBreakEven(ticket, lockPips = 2) {
    const positions = await this.getPositions();
    const pos = positions.find((p) => p.ticket === Number(ticket));
    if (!pos) throw new Error(`Posisi #${ticket} tidak ditemukan di MT5.`);
    const lock = Number(lockPips) * XAU_SPECS.pipSize;
    const newSl = roundPrice(pos.side === 'BUY' ? pos.openPrice + lock : pos.openPrice - lock);
    return this.modifyPosition(ticket, { sl: newSl, tp: pos.tp });
  }

  async closePosition(ticket, { lots = null } = {}) {
    if (lots && Number(lots) > 0) {
      return this._request(`${this._clientBaseUrl()}/trade`, {
        method: 'POST',
        body: {
          actionType: 'POSITION_PARTIAL',
          positionId: String(ticket),
          volume: clampLot(lots),
        },
      });
    }
    return this._request(`${this._clientBaseUrl()}/trade`, {
      method: 'POST',
      body: {
        actionType: 'POSITION_CLOSE_ID',
        positionId: String(ticket),
      },
    });
  }

  async cancelPendingOrder(ticket) {
    return this._request(`${this._clientBaseUrl()}/trade`, {
      method: 'POST',
      body: {
        actionType: 'ORDER_CANCEL',
        orderId: String(ticket),
      },
    });
  }

  async closeAll(filter = 'all') {
    const positions = await this.getPositions();
    const results = [];
    for (const pos of positions) {
      if (filter === 'profit' && pos.netProfit <= 0) continue;
      if (filter === 'loss' && pos.netProfit >= 0) continue;
      if (filter === 'buy' && pos.side !== 'BUY') continue;
      if (filter === 'sell' && pos.side !== 'SELL') continue;
      results.push(await this.closePosition(pos.ticket));
    }
    return results;
  }
}
