# XAUUSD MetaTrader 5 Trading Bot

Sistem trading **XAUUSD (Gold)** lengkap bergaya **MetaTrader 5** (zero external npm dependencies, jalan langsung dengan Node.js ≥ 20):

1. **Web Terminal MT5 + Paper Trading Realistis** — simulasi 100% spesifikasi kontrak MT5 XAUUSD (`1.00 lot = 100 oz`, leverage `1:100–1:1000`, margin, free margin, margin level %, stop-out 20%, spread dinamis, Market & Pending Orders, Break-Even, Partial Close 50%, Trailing Stop, dan **Auto-Bot**).
2. **Plug-and-Play Live/Demo Broker API** — tinggal klik **Hubungkan API** di kanan atas untuk langsung terhubung ke akun Demo/Real MT5 broker Anda melalui **MT5 Local HTTP Bridge (Gratis)** maupun **MetaApi.cloud**.
3. **Native MetaTrader 5 Expert Advisors (`mql5/`)** — termasuk EA mandiri `XAU_MT5_EasyBot.mq5` (panel 1-klik BUY/SELL + S&R + MTF H1 + Native MT5 Calendar News Filter) dan `XAU_MT5_HTTPBridge.mq5` (sinkronisasi live candle, posisi, pending order, dan history ke Web Dashboard).

---

## Quick Start

```bash
git clone <url-repo-github-anda>
cd xau-mt5-bot
cp .env.example .env   # opsional, untuk konfigurasi port / API broker
npm start
```

Buka browser ke: **`http://127.0.0.1:3456`**

Jalankan unit test engine MT5:
```bash
npm test
```

---

## Fitur Utama

### 1. Mesin Transaksi Persis MetaTrader 5 (XAUUSD)
- **Kontrak XAUUSD:** `1.00 lot = 100 troy oz` (`1 pip = $0.10 = $10/lot`; untuk `0.01 lot`, `1 pip = $0.10`).
- **Margin & Leverage:** `Margin = (Lot × 100 × Harga) / Leverage`.
- **Tipe Akun:** Standard (komisi `$0`) atau Raw ECN (spread tipis + komisi `$7/lot`).
- **Jenis Order:** Market (`BUY`, `SELL`) & Pending (`BUY LIMIT`, `SELL LIMIT`, `BUY STOP`, `SELL STOP`).
- **Proteksi MT5:** Margin Call warning di `≤ 100%` dan **Stop-Out otomatis** di `≤ 20%`.
- **Manajemen Posisi 1-Klik:** Edit SL/TP, **BE** (Break-Even), **50%** (Partial Close), **Close Profit**, **Close Loss**, **Close All**.

### 2. Auto-Bot Pro XAUUSD
- **4 Pilihan Strategi:**
  1. **S&R Hybrid (Default):** Support & Resistance (Bounce/Breakout) + Trend Pullback EMA/RSI.
  2. **Support & Resistance Bounce:** Entry pantulan/rejection di zona Support & Resistance.
  3. **Support & Resistance Breakout:** Entry saat candle close tegas menembus zona S&R.
  4. **EMA Crossover + RSI:** EMA Fast/Slow + filter momentum RSI.
- **Auto-Draw Zona S&R di Chart:** Zona Support (hijau) & Resistance (merah) beserta jumlah sentuhannya tergambar otomatis di chart Web Terminal maupun MT5.
- **4 Preset 1-Klik:** `Modal $200`, `Balanced`, `Scalping`, dan `Safe Live`.
- **Mode Posisi Fleksibel:** `Multi-Posisi`, `Pyramiding (Saat Profit)`, `Hedging`, atau `Single` dengan pengaman *Jarak Minimal Antar Layer*.
- **Filter Pro:**
  - **USD High-Impact News Filter:** Auto pause `±15 menit` sekitar berita merah USD (NFP, CPI, FOMC, PPI, PCE) + Auto Break-Even sebelum berita (Web Calendar + Native MT5 `CalendarValueHistory`).
  - **Multi-Timeframe H1 EMA 50**, **Filter Sesi London–NY (WIB)**, **Filter Volatilitas ATR**, **Spread Guard**, **Daily Max Loss %**, dan **Max Trade/Hari**.
- **Auto Partial TP 50% + Break-Even + Trailing Stop** otomatis mengamankan profit.
- **1-Klik Backtest Engine:** Uji strategi di ratusan–ribuan candle lengkap dengan *Win Rate, Profit Factor, Max Drawdown, Expectancy*, dan grafik *Equity Curve*.

---

## Cara Hubungkan ke Broker MT5 (Demo / Live)

1. **Opsi A — MT5 Local HTTP Bridge (Gratis, Kontrol dari Web Dashboard):**
   - Copy `mql5/XAU_MT5_HTTPBridge.mq5` ke folder `MQL5/Experts/` di MT5 lalu Compile (`F7`).
   - Di MT5: **Tools → Options → Expert Advisors** → centang **Allow Algorithmic Trading** & **Allow WebRequest** untuk `http://127.0.0.1:3456`.
   - Pasang EA di chart emas broker Anda (`XAUUSD` / `XAUUSD.vxc` / `XAUUSDm`) → nyalakan **Algo Trading** → aktifkan tab **MT5 Bridge** di Web Dashboard.
2. **Opsi B — MetaApi.cloud (Tanpa Buka Aplikasi MT5 di Mac):**
   - Hubungkan akun MT5 broker Anda di [MetaApi.cloud](https://app.metaapi.cloud), lalu masukkan Token & Account ID pada tab **MetaApi** di Web Dashboard (atau di file `.env`).
3. **Opsi C — Langsung di MetaTrader 5 (`mql5/XAU_MT5_EasyBot.mq5`):**
   - Copy ke `MQL5/Experts/`, Compile (`F7`), lalu tarik ke chart emas M5/M15 untuk panel 1-Klik BUY/SELL & Auto-Bot langsung di MT5.

---

## Disclaimer
Proyek ini dibuat untuk edukasi, simulasi paper trading, dan otomasi teknis trading. Trading XAUUSD/Forex memiliki risiko tinggi — selalu uji di **Akun Demo Broker** terlebih dahulu dan gunakan manajemen risiko yang disiplin.
