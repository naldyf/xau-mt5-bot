export class PaperAdapter {
  constructor(marketFeed, paperEngine) {
    this.name = 'MT5 Paper Simulator';
    this.mode = 'paper';
    this.feed = marketFeed;
    this.engine = paperEngine;
  }

  isConnected() {
    return true;
  }

  async testConnection() {
    return { ok: true, message: 'Paper trading engine aktif.' };
  }

  async getAccount() {
    return this.engine.getAccount();
  }

  async getQuote() {
    return this.feed.getQuote();
  }

  async getCandles(timeframe = 'M5', limit = 160) {
    return this.feed.getCandles(timeframe, limit);
  }

  async getPositions() {
    return this.engine.getPositions();
  }

  async getPendingOrders() {
    return this.engine.getPendingOrders();
  }

  async getHistory(limit = 100) {
    return this.engine.getHistory(limit);
  }

  async placeOrder(order) {
    return this.engine.placeOrder(order);
  }

  async modifyPosition(ticket, mods) {
    return this.engine.modifyPosition(ticket, mods);
  }

  async moveToBreakEven(ticket, lockPips = 2) {
    return this.engine.moveToBreakEven(ticket, lockPips);
  }

  async closePosition(ticket, opts = {}) {
    return this.engine.closePosition(ticket, opts);
  }

  async cancelPendingOrder(ticket) {
    return this.engine.cancelPendingOrder(ticket);
  }

  async closeAll(filter = 'all') {
    return this.engine.closeAll(filter);
  }
}
