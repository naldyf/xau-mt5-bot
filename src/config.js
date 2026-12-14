import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');

// Minimal zero-dependency .env loader
function loadEnvFile() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

export const XAU_SPECS = {
  symbol: 'XAUUSD',
  description: 'Gold vs US Dollar',
  digits: 2,
  point: 0.01,        // 1 point = $0.01
  pipSize: 0.10,      // 1 pip = 10 points = $0.10
  contractSize: 100,  // 1.00 lot = 100 troy ounces
  minLot: 0.01,
  maxLot: 50.0,
  lotStep: 0.01,
  marginCallLevel: 100, // %
  stopOutLevel: 20,     // %
};

export const config = {
  port: Number(process.env.PORT || 3456),
  host: process.env.HOST || '127.0.0.1',
  brokerMode: process.env.BROKER_MODE || 'paper',
  paper: {
    initialBalance: Number(process.env.PAPER_INITIAL_BALANCE || 200),
    leverage: Number(process.env.PAPER_LEVERAGE || 500),
    accountType: process.env.PAPER_ACCOUNT_TYPE || 'standard',
    initialPrice: Number(process.env.PAPER_INITIAL_PRICE || 2650.0),
    syncLivePrice: process.env.PAPER_SYNC_LIVE_PRICE === 'true',
    stateFile: path.join(DATA_DIR, 'paper-state.json'),
  },
  metaApi: {
    token: process.env.METAAPI_TOKEN || '',
    accountId: process.env.METAAPI_ACCOUNT_ID || '',
    region: process.env.METAAPI_REGION || 'new-york',
    symbol: process.env.METAAPI_SYMBOL || 'XAUUSD',
  },
  mt5Bridge: {
    secret: process.env.MT5_BRIDGE_SECRET || 'xau-local-secret-change-me',
    symbol: process.env.MT5_BRIDGE_SYMBOL || 'XAUUSD',
  },
};

export function roundPrice(value) {
  return Math.round(Number(value) * 100) / 100;
}

export function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

export function clampLot(lot) {
  const n = Number(lot);
  if (!Number.isFinite(n)) return XAU_SPECS.minLot;
  const clamped = Math.min(XAU_SPECS.maxLot, Math.max(XAU_SPECS.minLot, n));
  return Math.round(clamped * 100) / 100;
}
