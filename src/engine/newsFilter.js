import { EventEmitter } from 'node:events';

/**
 * Automatic USD High-Impact Economic News Filter for XAUUSD (Gold)
 * - Pulls weekly ForexFactory public JSON calendar (zero API key required)
 * - Filters USD High-Impact events (NFP, CPI, FOMC, PPI, PCE, Rate Decision, Powell, etc.)
 * - Supports manual custom events & test news injection for offline paper verification
 * - Gracefully degrades if offline without blocking normal trading
 */
export class NewsFilter extends EventEmitter {
  constructor() {
    super();
    this.feedUrl = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
    this.feedEvents = [];
    this.customEvents = [];
    this.lastFetchedAt = null;
    this.lastFetchStatus = 'idle'; // 'idle' | 'ok' | 'offline'
    this.lastError = null;
    this._timer = null;
  }

  startAutoRefresh() {
    if (this._timer) return;
    this.refreshFromFeed().catch(() => {});
    // Refresh every 30 minutes
    this._timer = setInterval(() => {
      this.refreshFromFeed().catch(() => {});
    }, 30 * 60 * 1000);
  }

  stopAutoRefresh() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  async refreshFromFeed() {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(this.feedUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'XAU-MT5-Bot/1.0' },
      });
      clearTimeout(timeout);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const raw = await res.json();
      if (!Array.isArray(raw)) throw new Error('Format kalender tidak valid');

      this.feedEvents = raw
        .filter((ev) => {
          const cur = String(ev.country || '').toUpperCase();
          const imp = String(ev.impact || '').toLowerCase();
          return cur === 'USD' && (imp === 'high' || imp === 'medium');
        })
        .map((ev, i) => {
          const ts = new Date(ev.date).getTime();
          return {
            id: `ff-${ts}-${i}`,
            title: String(ev.title || 'USD News'),
            currency: 'USD',
            impact: String(ev.impact || 'High').toUpperCase(), // HIGH | MEDIUM
            timestamp: ts,
            forecast: ev.forecast || '—',
            previous: ev.previous || '—',
            source: 'live-calendar',
          };
        })
        .filter((ev) => Number.isFinite(ev.timestamp))
        .sort((a, b) => a.timestamp - b.timestamp);

      this.lastFetchedAt = Date.now();
      this.lastFetchStatus = 'ok';
      this.lastError = null;
      this.emit('updated', this.getStatus());
      return { ok: true, count: this.feedEvents.length };
    } catch (err) {
      this.lastFetchStatus = 'offline';
      this.lastError = err.message;
      return { ok: false, error: err.message, count: this.feedEvents.length };
    }
  }

  addCustomEvent({ title, timestamp, impact = 'HIGH', forecast = '—', previous = '—' }) {
    const ts = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime();
    if (!Number.isFinite(ts)) {
      throw new Error('Waktu berita tidak valid.');
    }
    const ev = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: String(title || 'Custom USD High-Impact News').trim(),
      currency: 'USD',
      impact: String(impact).toUpperCase() === 'MEDIUM' ? 'MEDIUM' : 'HIGH',
      timestamp: ts,
      forecast,
      previous,
      source: 'manual',
    };
    this.customEvents.push(ev);
    this.customEvents.sort((a, b) => a.timestamp - b.timestamp);
    this.emit('updated', this.getStatus());
    return ev;
  }

  removeCustomEvent(id) {
    const before = this.customEvents.length;
    this.customEvents = this.customEvents.filter((e) => e.id !== id);
    return this.customEvents.length !== before;
  }

  getAllEvents(includeMedium = false) {
    const combined = [...this.feedEvents, ...this.customEvents];
    return combined
      .filter((e) => includeMedium || e.impact === 'HIGH')
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Evaluate whether trading should pause around an upcoming/ongoing USD news release.
   * Uses real wall-clock Date.now() by default so calendar timestamps align accurately.
   */
  checkGuard({
    nowMs = Date.now(),
    enabled = true,
    beforeMin = 15,
    afterMin = 15,
    includeMedium = false,
  } = {}) {
    const events = this.getAllEvents(includeMedium);
    const beforeMs = Math.max(1, Number(beforeMin)) * 60 * 1000;
    const afterMs = Math.max(1, Number(afterMin)) * 60 * 1000;

    let activeEvent = null;
    let nextEvent = null;

    for (const ev of events) {
      const diff = ev.timestamp - nowMs; // positive = in future, negative = in past
      if (diff <= beforeMs && diff >= -afterMs) {
        activeEvent = {
          ...ev,
          minutesAway: Math.round(diff / 60000),
        };
        break;
      }
      if (diff > beforeMs && !nextEvent) {
        nextEvent = {
          ...ev,
          minutesAway: Math.round(diff / 60000),
        };
      }
    }

    const paused = Boolean(enabled && activeEvent);
    const upcoming = events
      .filter((e) => e.timestamp >= nowMs - afterMs)
      .slice(0, 15)
      .map((e) => ({
        ...e,
        minutesAway: Math.round((e.timestamp - nowMs) / 60000),
        isActive: activeEvent ? e.id === activeEvent.id : false,
      }));

    return {
      newsOk: !paused,
      paused,
      activeEvent,
      nextEvent,
      upcoming,
      lastFetchStatus: this.lastFetchStatus,
      lastFetchedAt: this.lastFetchedAt,
      lastError: this.lastError,
    };
  }

  getStatus(opts = {}) {
    return this.checkGuard(opts);
  }
}
