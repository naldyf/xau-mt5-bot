import { EventEmitter } from 'node:events';
import { PaperAdapter } from './paperAdapter.js';
import { MetaApiAdapter } from './metaApiAdapter.js';
import { MT5BridgeAdapter } from './mt5BridgeAdapter.js';

/**
 * Unified Broker Manager
 * Allows seamless 1-click switching between:
 *  - paper      : Built-in MT5-accurate simulator (zero setup)
 *  - metaapi    : Live/Demo MT5 via MetaApi.cloud REST API (works on macOS)
 *  - mt5-bridge : Live/Demo MT5 via local XAU_MT5_HTTPBridge.mq5 (free, direct)
 */
export class BrokerManager extends EventEmitter {
  constructor({ marketFeed, paperEngine, config }) {
    super();
    this.adapters = {
      paper: new PaperAdapter(marketFeed, paperEngine),
      metaapi: new MetaApiAdapter(config.metaApi),
      'mt5-bridge': new MT5BridgeAdapter(config.mt5Bridge),
    };

    const initial = this.adapters[config.brokerMode] ? config.brokerMode : 'paper';
    this.activeMode = initial;
  }

  getActiveMode() {
    return this.activeMode;
  }

  getActiveAdapter() {
    return this.adapters[this.activeMode];
  }

  getAdapter(mode) {
    return this.adapters[mode];
  }

  getStatus() {
    const adapter = this.getActiveAdapter();
    return {
      mode: this.activeMode,
      isLive: this.activeMode !== 'paper',
      name: adapter.name,
      connected: adapter.isConnected(),
      configSummary: {
        metaapi: this.adapters.metaapi.getPublicConfig(),
        'mt5-bridge': this.adapters['mt5-bridge'].getPublicConfig(),
      },
    };
  }

  async configureAndSwitch(mode, credentials = {}) {
    if (!this.adapters[mode]) {
      throw new Error(`Mode broker tidak dikenal: ${mode}`);
    }
    const target = this.adapters[mode];
    if (typeof target.configure === 'function') {
      target.configure(credentials);
    }

    if (mode !== 'paper') {
      const test = await target.testConnection();
      if (!test.ok) {
        throw new Error(test.error || `Gagal koneksi ke ${target.name}`);
      }
    }

    this.activeMode = mode;
    this.emit('modeChanged', this.getStatus());
    return this.getStatus();
  }
}
