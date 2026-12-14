import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { clampLot, roundMoney, roundPrice, XAU_SPECS } from '../config.js';

/**
 * MetaTrader 5 Accurate Paper Trading Engine for XAUUSD
 * - Contract size: 100 oz / 1.00 lot
 * - Market orders: BUY (at Ask), SELL (at Bid)
 * - Pending orders: BUY_LIMIT, SELL_LIMIT, BUY_STOP, SELL_STOP
 * - Accurate Margin, Free Margin, Equity, Margin Level %, Margin Call & Stop-Out (20%)
 * - Commission (Raw ECN $7/lot or Standard $0), SL/TP trigger, Partial Close, Break-Even, Trailing Stop
 * - Persistent JSON state so positions and trade history survive restarts
 */
export class MT5PaperEngine extends EventEmitter {
  constructor(marketFeed, options = {}) {
    super();
    this.feed = marketFeed;
    this.stateFile = options.stateFile || null;
    this.initialBalance = Number(options.initialBalance || 10000);
    this.leverage = Number(options.leverage || 200);
    this.accountType = options.accountType || 'standard'; // standard | raw

    this.state = this._createFreshState();
    this._loadState();

    this.feed.setAccountType(this.state.account.accountType);
    this.feed.on('tick', (quote) => this.onTick(quote));
  }

  _createFreshState() {
    const today = new Date().toISOString().slice(0, 10);
    return {
      account: {
        id: 'MT5-PAPER-880194',
        broker: 'XAU Paper Simulator (MT5 Spec)',
        currency: 'USD',
        accountType: this.accountType,
        leverage: this.leverage,
        balance: roundMoney(this.initialBalance),
        initialBalance: roundMoney(this.initialBalance),
        dayStartBalance: roundMoney(this.initialBalance),
        dayDate: today,
      },
      nextTicket: 100001,
      positions: [],
      pendingOrders: [],
      history: [],
    };
  }

  _loadState() {
    if (!this.stateFile || !fs.existsSync(this.stateFile)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (raw && raw.account && Array.isArray(raw.positions)) {
        this.state = raw;
      }
    } catch {
      // Ignore corrupt state and keep fresh state
    }
  }

  _saveState() {
    if (!this.stateFile) return;
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
    } catch {
      // Non-fatal persistence error
    }
  }

  resetAccount({ balance, leverage, accountType } = {}) {
    if (balance !== undefined && Number(balance) >= 50) {
      this.initialBalance = Number(balance);
    }
    if (leverage !== undefined && [50, 100, 200, 500, 1000].includes(Number(leverage))) {
      this.leverage = Number(leverage);
    }
    if (accountType === 'raw' || accountType === 'standard') {
      this.accountType = accountType;
    }
    this.state = this._createFreshState();
    this.feed.setAccountType(this.accountType);
    this._saveState();
    this.emit('update', this.getSnapshot());
    return this.getAccount();
  }

  updateAccountSettings({ leverage, accountType } = {}) {
    if (leverage && [50, 100, 200, 500, 1000].includes(Number(leverage))) {
      this.state.account.leverage = Number(leverage);
    }
    if (accountType === 'raw' || accountType === 'standard') {
      this.state.account.accountType = accountType;
      this.feed.setAccountType(accountType);
    }
    this._saveState();
    this.emit('update', this.getSnapshot());
    return this.getAccount();
  }

  _calcMargin(lots, price) {
    return roundMoney((lots * XAU_SPECS.contractSize * price) / this.state.account.leverage);
  }

  _calcCommission(lots) {
    // Raw ECN account: $7 round-turn per 1.00 standard lot
    return this.state.account.accountType === 'raw' ? roundMoney(-7.0 * lots) : 0;
  }

  _calcPositionPnL(pos, quote) {
    const closePrice = pos.side === 'BUY' ? quote.bid : quote.ask;
    const priceDiff = pos.side === 'BUY' ? closePrice - pos.openPrice : pos.openPrice - closePrice;
    const grossProfit = roundMoney(priceDiff * pos.lots * XAU_SPECS.contractSize);
    const pips = roundPrice(priceDiff / XAU_SPECS.pipSize);
    return {
      currentPrice: closePrice,
      profit: grossProfit,
      netProfit: roundMoney(grossProfit + pos.commission + pos.swap),
      pips,
    };
  }

  getAccount() {
    const quote = this.feed.getQuote();
    let floatingProfit = 0;
    let totalCommission = 0;
    let totalSwap = 0;
    let usedMargin = 0;

    for (const pos of this.state.positions) {
      const m = this._calcPositionPnL(pos, quote);
      floatingProfit += m.profit;
      totalCommission += pos.commission;
      totalSwap += pos.swap;
      usedMargin += pos.margin;
    }

    const balance = roundMoney(this.state.account.balance);
    const equity = roundMoney(balance + floatingProfit + totalCommission + totalSwap);
    usedMargin = roundMoney(usedMargin);
    const freeMargin = roundMoney(equity - usedMargin);
    const marginLevel = usedMargin > 0 ? roundMoney((equity / usedMargin) * 100) : 0;

    // Reset daily reference when UTC date rolls over
    const today = new Date().toISOString().slice(0, 10);
    if (this.state.account.dayDate !== today) {
      this.state.account.dayDate = today;
      this.state.account.dayStartBalance = balance;
    }

    const dailyPnL = roundMoney(equity - this.state.account.dayStartBalance);
    const dailyPnLPct = this.state.account.dayStartBalance > 0
      ? roundMoney((dailyPnL / this.state.account.dayStartBalance) * 100)
      : 0;

    const closed = this.state.history;
    const wins = closed.filter((h) => h.netProfit > 0);
    const losses = closed.filter((h) => h.netProfit < 0);
    const grossWin = wins.reduce((s, h) => s + h.netProfit, 0);
    const grossLoss = Math.abs(losses.reduce((s, h) => s + h.netProfit, 0));

    return {
      ...this.state.account,
      balance,
      equity,
      floatingProfit: roundMoney(floatingProfit + totalCommission + totalSwap),
      usedMargin,
      freeMargin,
      marginLevel,
      marginCall: usedMargin > 0 && marginLevel <= XAU_SPECS.marginCallLevel,
      dailyPnL,
      dailyPnLPct,
      stats: {
        totalTrades: closed.length,
        wins: wins.length,
        losses: losses.length,
        winRate: closed.length ? roundMoney((wins.length / closed.length) * 100) : 0,
        profitFactor: grossLoss > 0 ? roundMoney(grossWin / grossLoss) : grossWin > 0 ? 99.9 : 0,
        netClosedPnL: roundMoney(closed.reduce((s, h) => s + h.netProfit, 0)),
      },
    };
  }

  getPositions() {
    const quote = this.feed.getQuote();
    return this.state.positions.map((pos) => {
      const m = this._calcPositionPnL(pos, quote);
      return {
        ...pos,
        ...m,
      };
    });
  }

  getPendingOrders() {
    return this.state.pendingOrders.map((o) => ({ ...o }));
  }

  getHistory(limit = 100) {
    return this.state.history.slice(0, limit);
  }

  getSnapshot() {
    return {
      account: this.getAccount(),
      quote: this.feed.getQuote(),
      positions: this.getPositions(),
      pendingOrders: this.getPendingOrders(),
      history: this.getHistory(100),
    };
  }

  /**
   * Place a Market or Pending Order (MT5-compatible)
   * orderType: BUY | SELL | BUY_LIMIT | SELL_LIMIT | BUY_STOP | SELL_STOP
   */
  placeOrder({
    orderType = 'BUY',
    lots = 0.01,
    entryPrice = null,
    sl = null,
    tp = null,
    slPips = null,
    tpPips = null,
    comment = 'Manual',
    source = 'manual',
  }) {
    const type = String(orderType).toUpperCase();
    const validTypes = ['BUY', 'SELL', 'BUY_LIMIT', 'SELL_LIMIT', 'BUY_STOP', 'SELL_STOP'];
    if (!validTypes.includes(type)) {
      throw new Error(`Tipe order tidak valid: ${type}`);
    }

    const cleanLots = clampLot(lots);
    const quote = this.feed.getQuote();

    if (type === 'BUY' || type === 'SELL') {
      return this._executeMarketOrder({
        side: type,
        lots: cleanLots,
        sl,
        tp,
        slPips,
        tpPips,
        comment,
        source,
        quote,
      });
    }

    // Pending order validation (exact MT5 rules)
    const target = roundPrice(entryPrice);
    if (!Number.isFinite(target) || target <= 0) {
      throw new Error('Harga Entry (Price) wajib diisi untuk Pending Order.');
    }
    if (type === 'BUY_LIMIT' && target >= quote.ask) {
      throw new Error(`BUY LIMIT harus di bawah harga Ask saat ini (${quote.ask.toFixed(2)}).`);
    }
    if (type === 'SELL_LIMIT' && target <= quote.bid) {
      throw new Error(`SELL LIMIT harus di atas harga Bid saat ini (${quote.bid.toFixed(2)}).`);
    }
    if (type === 'BUY_STOP' && target <= quote.ask) {
      throw new Error(`BUY STOP harus di atas harga Ask saat ini (${quote.ask.toFixed(2)}).`);
    }
    if (type === 'SELL_STOP' && target >= quote.bid) {
      throw new Error(`SELL STOP harus di bawah harga Bid saat ini (${quote.bid.toFixed(2)}).`);
    }

    const side = type.startsWith('BUY') ? 'BUY' : 'SELL';
    const { finalSl, finalTp } = this._resolveSlTp(side, target, sl, tp, slPips, tpPips);

    const pending = {
      ticket: this.state.nextTicket++,
      symbol: XAU_SPECS.symbol,
      orderType: type,
      side,
      lots: cleanLots,
      targetPrice: target,
      sl: finalSl,
      tp: finalTp,
      comment,
      source,
      createdAt: quote.timestamp,
    };

    this.state.pendingOrders.push(pending);
    this._saveState();
    this.emit('order', { action: 'PENDING_PLACED', order: pending });
    this.emit('update', this.getSnapshot());
    return pending;
  }

  _executeMarketOrder({ side, lots, sl, tp, slPips, tpPips, comment, source, quote }) {
    const openPrice = side === 'BUY' ? quote.ask : quote.bid;
    const requiredMargin = this._calcMargin(lots, openPrice);
    const acc = this.getAccount();

    if (requiredMargin > acc.freeMargin) {
      throw new Error(
        `Free Margin tidak cukup! Butuh $${requiredMargin.toFixed(2)}, tersedia $${acc.freeMargin.toFixed(2)}.`
      );
    }

    const { finalSl, finalTp } = this._resolveSlTp(side, openPrice, sl, tp, slPips, tpPips);

    const position = {
      ticket: this.state.nextTicket++,
      symbol: XAU_SPECS.symbol,
      side,
      lots,
      openPrice,
      sl: finalSl,
      tp: finalTp,
      margin: requiredMargin,
      commission: this._calcCommission(lots),
      swap: 0,
      comment,
      source,
      openedAt: quote.timestamp,
      breakEvenApplied: false,
      partialTpApplied: false,
    };

    this.state.positions.push(position);
    this._saveState();
    this.emit('order', { action: 'OPENED', position });
    this.emit('update', this.getSnapshot());
    return { ...position, ...this._calcPositionPnL(position, quote) };
  }

  _resolveSlTp(side, refPrice, sl, tp, slPips, tpPips) {
    let finalSl = sl !== null && sl !== '' && sl !== undefined && Number(sl) > 0 ? roundPrice(sl) : null;
    let finalTp = tp !== null && tp !== '' && tp !== undefined && Number(tp) > 0 ? roundPrice(tp) : null;

    if (finalSl === null && slPips && Number(slPips) > 0) {
      const dist = Number(slPips) * XAU_SPECS.pipSize;
      finalSl = roundPrice(side === 'BUY' ? refPrice - dist : refPrice + dist);
    }
    if (finalTp === null && tpPips && Number(tpPips) > 0) {
      const dist = Number(tpPips) * XAU_SPECS.pipSize;
      finalTp = roundPrice(side === 'BUY' ? refPrice + dist : refPrice - dist);
    }

    // Validate SL/TP orientation like MT5 (Invalid Stops check)
    if (finalSl !== null) {
      if (side === 'BUY' && finalSl >= refPrice) {
        throw new Error(`Invalid SL: untuk BUY, Stop Loss (${finalSl}) harus di bawah Entry (${refPrice}).`);
      }
      if (side === 'SELL' && finalSl <= refPrice) {
        throw new Error(`Invalid SL: untuk SELL, Stop Loss (${finalSl}) harus di atas Entry (${refPrice}).`);
      }
    }
    if (finalTp !== null) {
      if (side === 'BUY' && finalTp <= refPrice) {
        throw new Error(`Invalid TP: untuk BUY, Take Profit (${finalTp}) harus di atas Entry (${refPrice}).`);
      }
      if (side === 'SELL' && finalTp >= refPrice) {
        throw new Error(`Invalid TP: untuk SELL, Take Profit (${finalTp}) harus di bawah Entry (${refPrice}).`);
      }
    }

    return { finalSl, finalTp };
  }

  modifyPosition(ticket, { sl, tp }) {
    const pos = this.state.positions.find((p) => p.ticket === Number(ticket));
    if (!pos) throw new Error(`Posisi #${ticket} tidak ditemukan.`);

    const quote = this.feed.getQuote();
    const curPrice = pos.side === 'BUY' ? quote.bid : quote.ask;

    if (sl !== undefined) {
      if (sl === null || sl === '' || Number(sl) === 0) {
        pos.sl = null;
      } else {
        const newSl = roundPrice(sl);
        if (pos.side === 'BUY' && newSl >= curPrice) {
          throw new Error(`SL BUY (${newSl}) harus di bawah harga Bid saat ini (${curPrice}).`);
        }
        if (pos.side === 'SELL' && newSl <= curPrice) {
          throw new Error(`SL SELL (${newSl}) harus di atas harga Ask saat ini (${curPrice}).`);
        }
        pos.sl = newSl;
      }
    }

    if (tp !== undefined) {
      if (tp === null || tp === '' || Number(tp) === 0) {
        pos.tp = null;
      } else {
        const newTp = roundPrice(tp);
        if (pos.side === 'BUY' && newTp <= curPrice) {
          throw new Error(`TP BUY (${newTp}) harus di atas harga Bid saat ini (${curPrice}).`);
        }
        if (pos.side === 'SELL' && newTp >= curPrice) {
          throw new Error(`TP SELL (${newTp}) harus di bawah harga Ask saat ini (${curPrice}).`);
        }
        pos.tp = newTp;
      }
    }

    this._saveState();
    this.emit('update', this.getSnapshot());
    return { ...pos, ...this._calcPositionPnL(pos, quote) };
  }

  moveToBreakEven(ticket, lockPips = 2) {
    const pos = this.state.positions.find((p) => p.ticket === Number(ticket));
    if (!pos) throw new Error(`Posisi #${ticket} tidak ditemukan.`);
    const quote = this.feed.getQuote();
    const lock = Number(lockPips) * XAU_SPECS.pipSize;
    const targetSl = roundPrice(pos.side === 'BUY' ? pos.openPrice + lock : pos.openPrice - lock);

    if (pos.side === 'BUY' && quote.bid <= targetSl) {
      throw new Error('Posisi BUY belum cukup profit untuk Break-Even.');
    }
    if (pos.side === 'SELL' && quote.ask >= targetSl) {
      throw new Error('Posisi SELL belum cukup profit untuk Break-Even.');
    }
    pos.sl = targetSl;
    pos.breakEvenApplied = true;
    this._saveState();
    this.emit('update', this.getSnapshot());
    return { ...pos, ...this._calcPositionPnL(pos, quote) };
  }

  closePosition(ticket, { lots = null, reason = 'Manual Close', executionPrice = null } = {}) {
    const idx = this.state.positions.findIndex((p) => p.ticket === Number(ticket));
    if (idx === -1) throw new Error(`Posisi #${ticket} tidak ditemukan.`);

    const pos = this.state.positions[idx];
    const quote = this.feed.getQuote();
    const closeLots = lots !== null && Number(lots) > 0 && Number(lots) < pos.lots
      ? clampLot(lots)
      : pos.lots;

    const isPartial = closeLots < pos.lots - 1e-9;
    const ratio = closeLots / pos.lots;

    const closePrice = executionPrice !== null
      ? roundPrice(executionPrice)
      : (pos.side === 'BUY' ? quote.bid : quote.ask);

    const priceDiff = pos.side === 'BUY' ? closePrice - pos.openPrice : pos.openPrice - closePrice;
    const grossProfit = roundMoney(priceDiff * closeLots * XAU_SPECS.contractSize);
    const commShare = roundMoney(pos.commission * ratio);
    const swapShare = roundMoney(pos.swap * ratio);
    const netProfit = roundMoney(grossProfit + commShare + swapShare);
    const pips = roundPrice(priceDiff / XAU_SPECS.pipSize);

    this.state.account.balance = roundMoney(this.state.account.balance + netProfit);

    const deal = {
      ticket: pos.ticket,
      symbol: pos.symbol,
      side: pos.side,
      lots: closeLots,
      openPrice: pos.openPrice,
      closePrice,
      sl: pos.sl,
      tp: pos.tp,
      profit: grossProfit,
      commission: commShare,
      swap: swapShare,
      netProfit,
      pips,
      reason: isPartial ? `${reason} (Partial)` : reason,
      comment: pos.comment,
      source: pos.source,
      openedAt: pos.openedAt,
      closedAt: quote.timestamp,
    };

    this.state.history.unshift(deal);
    if (this.state.history.length > 500) this.state.history.pop();

    if (isPartial) {
      pos.lots = roundPrice(pos.lots - closeLots);
      pos.margin = this._calcMargin(pos.lots, pos.openPrice);
      pos.commission = roundMoney(pos.commission - commShare);
      pos.swap = roundMoney(pos.swap - swapShare);
      if (String(reason).toLowerCase().includes('partial tp')) {
        pos.partialTpApplied = true;
      }
    } else {
      this.state.positions.splice(idx, 1);
    }

    this._saveState();
    this.emit('order', { action: 'CLOSED', deal });
    this.emit('update', this.getSnapshot());
    return deal;
  }

  cancelPendingOrder(ticket) {
    const idx = this.state.pendingOrders.findIndex((o) => o.ticket === Number(ticket));
    if (idx === -1) throw new Error(`Pending order #${ticket} tidak ditemukan.`);
    const [removed] = this.state.pendingOrders.splice(idx, 1);
    this._saveState();
    this.emit('order', { action: 'PENDING_CANCELLED', order: removed });
    this.emit('update', this.getSnapshot());
    return removed;
  }

  closeAll(filter = 'all') {
    const quote = this.feed.getQuote();
    const targets = this.state.positions.filter((pos) => {
      const m = this._calcPositionPnL(pos, quote);
      if (filter === 'profit') return m.netProfit > 0;
      if (filter === 'loss') return m.netProfit < 0;
      if (filter === 'buy') return pos.side === 'BUY';
      if (filter === 'sell') return pos.side === 'SELL';
      return true;
    });

    const closed = [];
    for (const pos of targets) {
      closed.push(this.closePosition(pos.ticket, { reason: `Close ${filter.toUpperCase()}` }));
    }
    return closed;
  }

  // Triggered every market tick: checks Pending Orders, SL/TP, and Stop-Out
  onTick(quote) {
    let changed = false;

    // 1. Check pending orders trigger
    const remainingPending = [];
    for (const ord of this.state.pendingOrders) {
      const hit =
        (ord.orderType === 'BUY_LIMIT' && quote.ask <= ord.targetPrice) ||
        (ord.orderType === 'SELL_LIMIT' && quote.bid >= ord.targetPrice) ||
        (ord.orderType === 'BUY_STOP' && quote.ask >= ord.targetPrice) ||
        (ord.orderType === 'SELL_STOP' && quote.bid <= ord.targetPrice);

      if (hit) {
        try {
          this._executeMarketOrder({
            side: ord.side,
            lots: ord.lots,
            sl: ord.sl,
            tp: ord.tp,
            comment: `${ord.comment} (${ord.orderType})`,
            source: ord.source,
            quote,
          });
          changed = true;
        } catch {
          // Insufficient margin on trigger -> auto-cancel like MT5
          changed = true;
        }
      } else {
        remainingPending.push(ord);
      }
    }
    if (remainingPending.length !== this.state.pendingOrders.length) {
      this.state.pendingOrders = remainingPending;
      changed = true;
    }

    // 2. Check SL / TP triggers on open positions
    const openCopy = [...this.state.positions];
    for (const pos of openCopy) {
      if (pos.side === 'BUY') {
        if (pos.sl !== null && quote.bid <= pos.sl) {
          this.closePosition(pos.ticket, { reason: 'Stop Loss', executionPrice: pos.sl });
          changed = true;
          continue;
        }
        if (pos.tp !== null && quote.bid >= pos.tp) {
          this.closePosition(pos.ticket, { reason: 'Take Profit', executionPrice: pos.tp });
          changed = true;
          continue;
        }
      } else {
        if (pos.sl !== null && quote.ask >= pos.sl) {
          this.closePosition(pos.ticket, { reason: 'Stop Loss', executionPrice: pos.sl });
          changed = true;
          continue;
        }
        if (pos.tp !== null && quote.ask <= pos.tp) {
          this.closePosition(pos.ticket, { reason: 'Take Profit', executionPrice: pos.tp });
          changed = true;
          continue;
        }
      }
    }

    // 3. MT5 Stop-Out protection (Margin Level <= 20%)
    while (this.state.positions.length > 0) {
      const acc = this.getAccount();
      if (acc.usedMargin > 0 && acc.marginLevel <= XAU_SPECS.stopOutLevel) {
        // Close most losing position first (exact MT5 behavior)
        const worst = [...this.getPositions()].sort((a, b) => a.netProfit - b.netProfit)[0];
        this.closePosition(worst.ticket, { reason: 'STOP OUT (Margin <= 20%)' });
        changed = true;
      } else {
        break;
      }
    }

    if (changed) {
      this._saveState();
    }
  }
}
