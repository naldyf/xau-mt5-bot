//+------------------------------------------------------------------+
//|                                              XAU_MT5_EasyBot.mq5 |
//| XAUUSD MT5 1-Click Panel + Pro S&R / MTF H1 / Partial TP Bot v3  |
//|   Pasang di Chart XAUUSD (M5/M15) -> Aktifkan Algo Trading       |
//+------------------------------------------------------------------+
#property copyright "XAU MT5 EasyBot Pro"
#property version   "3.00"
#property strict

#include <Trade\Trade.mqh>

enum ENUM_BOT_STRATEGY
{
   STRAT_SR_HYBRID   = 0, // S&R Hybrid (Bounce/Break + EMA/RSI)
   STRAT_SR_BOUNCE   = 1, // Support & Resistance Bounce / Rejection
   STRAT_SR_BREAKOUT = 2, // Support & Resistance Breakout
   STRAT_EMA_RSI     = 3  // EMA Crossover + RSI
};

enum ENUM_POSITION_MODE
{
   POS_MULTI      = 0, // Multi-Posisi (>1 BUY & >1 SELL)
   POS_PYRAMIDING = 1, // Pyramiding (Tambah Saat Profit)
   POS_HEDGING    = 2, // Hedging (Maks 1 BUY + 1 SELL)
   POS_SINGLE     = 3  // Single (1 Posisi — Tunggu Close)
};

//--- Input Parameters
input group "=== PENGATURAN ORDER ==="
input double   InpLotSize          = 0.01;    // Default Lot Size (Aman untuk modal $200)
input bool     InpUseRiskPercent   = true;    // Auto-Lot berdasarkan Risk %
input double   InpRiskPercent      = 1.0;     // Risk % per Trade ($200 -> otomatis 0.01 lot)
input int      InpStopLossPips     = 25;      // Stop Loss Default (Pips, 1 pip XAU = $0.10)
input int      InpTakeProfitPips   = 50;      // Take Profit Default (Pips, 1 pip XAU = $0.10)
input int      InpSlippagePoints   = 30;      // Max Slippage (Points)
input ulong    InpMagicNumber      = 260888;  // Magic Number Bot

input group "=== STRATEGI AUTO-BOT (S&R + EMA + RSI) ==="
input bool              InpAutoBotDefault = false;          // Nyalakan Auto-Bot saat start?
input ENUM_BOT_STRATEGY InpStrategy       = STRAT_SR_HYBRID;// Pilihan Strategi Bot
input ENUM_TIMEFRAMES   InpTimeframe      = PERIOD_M5;      // Timeframe Analisa Bot
input int      InpSRLookback       = 80;      // S&R Lookback (jumlah candle)
input int      InpSRPivotBars      = 3;       // S&R Pivot Fractal kiri/kanan
input int      InpSRZonePips       = 15;      // Lebar Zona S&R (Pips, 15p = $1.50)
input bool     InpDrawSRZones      = true;    // Gambar Zona Support & Resistance di Chart
input bool     InpDynamicSRSlTp    = true;    // SL/TP Dinamis mengikuti Zona S&R
input int      InpEmaFastPeriod    = 9;       // EMA Fast Period
input int      InpEmaSlowPeriod    = 21;      // EMA Slow Period
input int      InpRsiPeriod        = 14;      // RSI Period

input group "=== PRO FILTER (MTF H1 + SESI WIB + ATR) ==="
input bool            InpUseHtfFilter     = false;     // Filter Tren Besar H1 (true = 1 arah ikut H1)
input ENUM_TIMEFRAMES InpHtfTimeframe     = PERIOD_H1; // Timeframe Bias Besar
input int             InpHtfEmaPeriod     = 50;        // EMA Period Timeframe Besar
input bool            InpUseSessionFilter = true;      // Filter Jam Produktif (London-NY)
input int             InpSessionStartWib  = 14;        // Jam Mulai (WIB / UTC+7)
input int             InpSessionEndWib    = 23;        // Jam Selesai (WIB / UTC+7)
input bool            InpUseAtrFilter     = true;      // Filter Volatilitas ATR
input double          InpAtrMin           = 0.25;      // ATR Minimal ($ per bar)
input double          InpAtrMax           = 6.50;      // ATR Maksimal ($ per bar)
input bool            InpUseNewsFilter    = true;      // Native MT5 News Filter (High-Impact USD)
input int             InpNewsBeforeMin    = 15;        // Pause Bot Sebelum Berita Merah USD (Menit)
input int             InpNewsAfterMin     = 15;        // Pause Bot Sesudah Berita Merah USD (Menit)
input bool            InpNewsAutoBE       = true;      // Auto Break-Even Posisi Profit Sebelum News
input int             InpMaxDailyTrades   = 200;       // Batas Maksimal Trade Bot per Hari

input group "=== MANAJEMEN POSISI, PARTIAL TP & TRAILING ==="
input ENUM_POSITION_MODE InpPositionMode  = POS_MULTI; // Mode Posisi (Multi / Pyramiding / Hedging / Single)
input int      InpMaxPositions     = 10;      // Maksimal Posisi Bot Terbuka Bersamaan
input int      InpMinLayerDistPips = 20;      // Jarak Minimal Antar Layer Searah (Pips)
input int      InpMaxSpreadPoints  = 40;      // Batas Spread Maksimal (Points)
input double   InpDailyMaxLossPct  = 4.0;     // Batas Loss Harian (% dari saldo awal hari)
input bool     InpAutoPartialTP    = true;    // Auto Partial TP 50% (aktif saat lot >= 0.02)
input int      InpPartialTPTrigger = 25;      // Trigger Partial TP 50% (Pips)
input bool     InpAutoBreakEven    = true;    // Aktifkan Auto Break-Even
input int      InpBETriggerPips    = 15;      // Trigger Break-Even (Pips)
input int      InpBELockPips       = 3;       // Kunci Profit Break-Even (Pips)
input bool     InpAutoTrailing     = true;    // Aktifkan Auto Trailing Stop
input int      InpTrailStartPips   = 22;      // Mulai Trailing setelah profit (Pips)
input int      InpTrailDistPips    = 14;      // Jarak Trailing Stop (Pips)

//--- Global Objects & State
CTrade   trade;
int      hEmaFast = INVALID_HANDLE;
int      hEmaSlow = INVALID_HANDLE;
int      hRsi     = INVALID_HANDLE;
int      hAtr     = INVALID_HANDLE;
int      hHtfEma  = INVALID_HANDLE;

bool     gAutoBot         = false;
double   gLot             = 0.10;
double   gDayStartBal     = 0.0;
int      gDayOfYear       = -1;
int      gDailyTradeCount = 0;
datetime gLastBarTime     = 0;
datetime gLastSRBarTime   = 0;

double   gNearestSupport    = 0.0;
double   gNearestResistance = 0.0;
string   gHtfBiasText       = "NEUTRAL";
bool     gNewsPaused        = false;
string   gActiveNewsTitle   = "";
datetime gLastNewsCheck     = 0;
ulong    gPartialDone[];

//--- UI Object Names
const string UI_PREFIX   = "XAUBOT_";
const string SR_PREFIX   = "XAUSR_";
const string BTN_BUY     = "XAUBOT_BTN_BUY";
const string BTN_SELL    = "XAUBOT_BTN_SELL";
const string BTN_LOT_DN  = "XAUBOT_BTN_LOTDN";
const string BTN_LOT_UP  = "XAUBOT_BTN_LOTUP";
const string BTN_BE      = "XAUBOT_BTN_BE";
const string BTN_CL_PROF = "XAUBOT_BTN_CLPROF";
const string BTN_CL_ALL  = "XAUBOT_BTN_CLALL";
const string BTN_AUTO    = "XAUBOT_BTN_AUTO";
const string LBL_LOT     = "XAUBOT_LBL_LOT";
const string LBL_PRICE   = "XAUBOT_LBL_PRICE";
const string LBL_SR      = "XAUBOT_LBL_SR";
const string LBL_INFO    = "XAUBOT_LBL_INFO";

double PipValueInPrice()
{
   return SymbolInfoDouble(_Symbol, SYMBOL_POINT) * 10.0;
}

bool IsTicketPartialDone(ulong ticket)
{
   for(int i = 0; i < ArraySize(gPartialDone); i++)
      if(gPartialDone[i] == ticket) return true;
   return false;
}

void MarkTicketPartialDone(ulong ticket)
{
   if(IsTicketPartialDone(ticket)) return;
   int sz = ArraySize(gPartialDone);
   ArrayResize(gPartialDone, sz + 1);
   gPartialDone[sz] = ticket;
}

bool IsWithinSessionWIB()
{
   if(!InpUseSessionFilter) return true;
   MqlDateTime gmt;
   TimeToStruct(TimeGMT() + 7 * 3600, gmt); // UTC+7 = WIB
   int h = gmt.hour;
   if(InpSessionStartWib <= InpSessionEndWib)
      return (h >= InpSessionStartWib && h < InpSessionEndWib);
   return (h >= InpSessionStartWib || h < InpSessionEndWib);
}

//+------------------------------------------------------------------+
//| Native MT5 Economic Calendar Guard (High-Impact USD News)        |
//+------------------------------------------------------------------+
void CheckMT5CalendarNews()
{
   if(!InpUseNewsFilter)
   {
      gNewsPaused = false;
      gActiveNewsTitle = "";
      return;
   }
   datetime now = TimeTradeServer();
   if(now - gLastNewsCheck < 30) return; // Cek setiap 30 detik agar ringan
   gLastNewsCheck = now;

   gNewsPaused = false;
   gActiveNewsTitle = "";

   MqlCalendarValue values[];
   datetime fromTime = now - InpNewsAfterMin * 60;
   datetime toTime   = now + InpNewsBeforeMin * 60;

   if(CalendarValueHistory(values, fromTime, toTime) <= 0) return;

   for(int i = 0; i < ArraySize(values); i++)
   {
      MqlCalendarEvent ev;
      if(!CalendarEventById(values[i].event_id, ev)) continue;
      if(ev.importance != CALENDAR_IMPORTANCE_HIGH) continue;

      MqlCalendarCountry country;
      if(!CalendarCountryById(ev.country_id, country)) continue;
      if(country.currency != "USD") continue;

      gNewsPaused = true;
      gActiveNewsTitle = ev.name;
      if(InpNewsAutoBE) ApplyBreakEvenAll();
      break;
   }
}

int GetHtfBias()
{
   double htfEma[2];
   if(CopyBuffer(hHtfEma, 0, 0, 2, htfEma) < 2)
   {
      gHtfBiasText = "NEUTRAL";
      return 0;
   }
   ArraySetAsSeries(htfEma, true);
   double htfClose = iClose(_Symbol, InpHtfTimeframe, 0);
   if(htfClose > htfEma[0]) { gHtfBiasText = "BULL"; return 1; }
   if(htfClose < htfEma[0]) { gHtfBiasText = "BEAR"; return -1; }
   gHtfBiasText = "NEUTRAL";
   return 0;
}

//+------------------------------------------------------------------+
//| Expert initialization                                            |
//+------------------------------------------------------------------+
int OnInit()
{
   gAutoBot = InpAutoBotDefault;
   gLot     = NormalizeLot(InpLotSize);

   trade.SetExpertMagicNumber(InpMagicNumber);
   trade.SetDeviationInPoints(InpSlippagePoints);
   trade.SetTypeFillingBySymbol(_Symbol);

   hEmaFast = iMA(_Symbol, InpTimeframe, InpEmaFastPeriod, 0, MODE_EMA, PRICE_CLOSE);
   hEmaSlow = iMA(_Symbol, InpTimeframe, InpEmaSlowPeriod, 0, MODE_EMA, PRICE_CLOSE);
   hRsi     = iRSI(_Symbol, InpTimeframe, InpRsiPeriod, PRICE_CLOSE);
   hAtr     = iATR(_Symbol, InpTimeframe, 14);
   hHtfEma  = iMA(_Symbol, InpHtfTimeframe, InpHtfEmaPeriod, 0, MODE_EMA, PRICE_CLOSE);

   if(hEmaFast == INVALID_HANDLE || hEmaSlow == INVALID_HANDLE || hRsi == INVALID_HANDLE ||
      hAtr == INVALID_HANDLE || hHtfEma == INVALID_HANDLE)
   {
      Print("Gagal membuat handle indikator.");
      return(INIT_FAILED);
   }

   ResetDailyCountersIfNeeded();
   DetectAndDrawSRLevels();
   GetHtfBias();
   CreatePanelUI();
   UpdatePanelUI();

   Print("XAU_MT5_EasyBot v3.0 Pro aktif di ", _Symbol);
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   ObjectsDeleteAll(0, UI_PREFIX);
   ObjectsDeleteAll(0, SR_PREFIX);
   if(hEmaFast != INVALID_HANDLE) IndicatorRelease(hEmaFast);
   if(hEmaSlow != INVALID_HANDLE) IndicatorRelease(hEmaSlow);
   if(hRsi     != INVALID_HANDLE) IndicatorRelease(hRsi);
   if(hAtr     != INVALID_HANDLE) IndicatorRelease(hAtr);
   if(hHtfEma  != INVALID_HANDLE) IndicatorRelease(hHtfEma);
}

//+------------------------------------------------------------------+
//| Deteksi Otomatis Nearest Support & Resistance (Pivot Fractals)   |
//+------------------------------------------------------------------+
void DetectAndDrawSRLevels()
{
   int bars = MathMin(InpSRLookback, iBars(_Symbol, InpTimeframe) - 2);
   if(bars < InpSRPivotBars * 2 + 5) return;

   double curPrice = iClose(_Symbol, InpTimeframe, 2);
   double bestSup  = 0.0, bestRes = 0.0;
   double minSupDist = DBL_MAX, minResDist = DBL_MAX;

   for(int i = InpSRPivotBars + 1; i < bars - InpSRPivotBars; i++)
   {
      double hi = iHigh(_Symbol, InpTimeframe, i);
      double lo = iLow(_Symbol, InpTimeframe, i);
      bool isPivotHigh = true, isPivotLow = true;

      for(int j = 1; j <= InpSRPivotBars; j++)
      {
         if(iHigh(_Symbol, InpTimeframe, i - j) > hi || iHigh(_Symbol, InpTimeframe, i + j) >= hi)
            isPivotHigh = false;
         if(iLow(_Symbol, InpTimeframe, i - j) < lo || iLow(_Symbol, InpTimeframe, i + j) <= lo)
            isPivotLow = false;
         if(!isPivotHigh && !isPivotLow) break;
      }

      if(isPivotLow && lo <= curPrice)
      {
         double d = curPrice - lo;
         if(d < minSupDist) { minSupDist = d; bestSup = lo; }
      }
      if(isPivotHigh && hi >= curPrice)
      {
         double d = hi - curPrice;
         if(d < minResDist) { minResDist = d; bestRes = hi; }
      }
   }

   gNearestSupport    = bestSup;
   gNearestResistance = bestRes;

   if(!InpDrawSRZones) return;

   ObjectsDeleteAll(0, SR_PREFIX);
   double halfBand = (InpSRZonePips * PipValueInPrice()) * 0.45;
   datetime tStart = iTime(_Symbol, InpTimeframe, bars);
   datetime tEnd   = iTime(_Symbol, InpTimeframe, 0) + PeriodSeconds(InpTimeframe) * 15;

   if(gNearestSupport > 0)
   {
      DrawSRBand(SR_PREFIX + "SUP_ZONE", tStart, tEnd, gNearestSupport - halfBand, gNearestSupport + halfBand, C'16,185,129');
      DrawSRLine(SR_PREFIX + "SUP_LINE", gNearestSupport, C'16,185,129', "SUPPORT");
   }
   if(gNearestResistance > 0)
   {
      DrawSRBand(SR_PREFIX + "RES_ZONE", tStart, tEnd, gNearestResistance - halfBand, gNearestResistance + halfBand, C'239,68,68');
      DrawSRLine(SR_PREFIX + "RES_LINE", gNearestResistance, C'239,68,68', "RESISTANCE");
   }
}

void DrawSRBand(string name, datetime t1, datetime t2, double p1, double p2, color clr)
{
   ObjectCreate(0, name, OBJ_RECTANGLE, 0, t1, p1, t2, p2);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(0, name, OBJPROP_FILL, true);
   ObjectSetInteger(0, name, OBJPROP_BACK, true);
   ObjectSetInteger(0, name, OBJPROP_STYLE, STYLE_DOT);
}

void DrawSRLine(string name, double price, color clr, string tooltip)
{
   ObjectCreate(0, name, OBJ_HLINE, 0, 0, price);
   ObjectSetInteger(0, name, OBJPROP_COLOR, clr);
   ObjectSetInteger(0, name, OBJPROP_STYLE, STYLE_DASH);
   ObjectSetInteger(0, name, OBJPROP_WIDTH, 1);
   ObjectSetString(0, name, OBJPROP_TOOLTIP, tooltip);
}

//+------------------------------------------------------------------+
//| Expert tick function                                             |
//+------------------------------------------------------------------+
void OnTick()
{
   ResetDailyCountersIfNeeded();

   datetime curBarTime = iTime(_Symbol, InpTimeframe, 0);
   if(curBarTime != gLastSRBarTime)
   {
      gLastSRBarTime = curBarTime;
      DetectAndDrawSRLevels();
   }

   int htfBias = GetHtfBias();
   CheckMT5CalendarNews();
   UpdatePanelUI();
   ManageOpenPositions();

   if(!gAutoBot) return;

   // Pro Guards: USD News, Spread, Daily Loss, Max Daily Trades, Session WIB, ATR Volatility
   if(gNewsPaused) return;
   if(SymbolInfoInteger(_Symbol, SYMBOL_SPREAD) > InpMaxSpreadPoints) return;
   if(IsDailyLossLimitReached()) return;
   if(gDailyTradeCount >= InpMaxDailyTrades) return;
   if(!IsWithinSessionWIB()) return;

   if(curBarTime == gLastBarTime) return;
   if(CountBotPositions() >= InpMaxPositions) return;

   double emaF[3], emaS[3], rsi[2], atr[2];
   if(CopyBuffer(hEmaFast, 0, 0, 3, emaF) < 3) return;
   if(CopyBuffer(hEmaSlow, 0, 0, 3, emaS) < 3) return;
   if(CopyBuffer(hRsi, 0, 0, 2, rsi) < 2) return;
   if(CopyBuffer(hAtr, 0, 0, 2, atr) < 2) return;

   ArraySetAsSeries(emaF, true);
   ArraySetAsSeries(emaS, true);
   ArraySetAsSeries(rsi, true);
   ArraySetAsSeries(atr, true);

   if(InpUseAtrFilter && (atr[1] < InpAtrMin || atr[1] > InpAtrMax)) return;

   bool bullTrend = (emaF[1] > emaS[1]);
   bool bearTrend = (emaF[1] < emaS[1]);

   double o1 = iOpen(_Symbol, InpTimeframe, 1);
   double c1 = iClose(_Symbol, InpTimeframe, 1);
   double h1 = iHigh(_Symbol, InpTimeframe, 1);
   double l1 = iLow(_Symbol, InpTimeframe, 1);
   double c2 = iClose(_Symbol, InpTimeframe, 2);

   double body      = MathAbs(c1 - o1);
   double lowerWick = MathMin(o1, c1) - l1;
   double upperWick = h1 - MathMax(o1, c1);
   bool   isBullBar = (c1 > o1);
   bool   isBearBar = (c1 < o1);

   double halfBand = (InpSRZonePips * PipValueInPrice()) * 0.45;
   double supLow   = gNearestSupport - halfBand;
   double supHigh  = gNearestSupport + halfBand;
   double resLow   = gNearestResistance - halfBand;
   double resHigh  = gNearestResistance + halfBand;

   bool srBuyBounce  = (gNearestSupport > 0 && l1 <= supHigh && c1 >= supLow && (isBullBar || lowerWick >= body * 1.1) && rsi[1] <= 62.0);
   bool srSellBounce = (gNearestResistance > 0 && h1 >= resLow && c1 <= resHigh && (isBearBar || upperWick >= body * 1.1) && rsi[1] >= 38.0);
   bool srBuyBreak   = (gNearestResistance > 0 && c2 <= resHigh && c1 > resHigh && isBullBar && body >= 2.5 * PipValueInPrice() && rsi[1] <= 76.0);
   bool srSellBreak  = (gNearestSupport > 0 && c2 >= supLow && c1 < supLow && isBearBar && body >= 2.5 * PipValueInPrice() && rsi[1] >= 24.0);
   bool emaBuy       = (emaF[2] <= emaS[2] && emaF[1] > emaS[1] && rsi[1] >= 50.0 && rsi[1] <= 72.0);
   bool emaSell      = (emaF[2] >= emaS[2] && emaF[1] < emaS[1] && rsi[1] >= 28.0 && rsi[1] <= 50.0);

   bool buySignal = false, sellSignal = false;
   string tag = "AutoBot";

   if(InpStrategy == STRAT_SR_BOUNCE)        { buySignal = srBuyBounce; sellSignal = srSellBounce; tag = "SR-Bounce"; }
   else if(InpStrategy == STRAT_SR_BREAKOUT) { buySignal = srBuyBreak;  sellSignal = srSellBreak;  tag = "SR-Break"; }
   else if(InpStrategy == STRAT_SR_HYBRID)
   {
      buySignal  = (srBuyBounce && (bullTrend || rsi[1] <= 42.0)) || (srBuyBreak && bullTrend);
      sellSignal = (srSellBounce && (bearTrend || rsi[1] >= 58.0)) || (srSellBreak && bearTrend);
      tag = "SR-Hybrid";
   }
   else { buySignal = emaBuy; sellSignal = emaSell; tag = "EMA-RSI"; }

   // Multi-Timeframe H1 Trend Filter
   if(InpUseHtfFilter && htfBias != 0)
   {
      if(buySignal && htfBias < 0)  buySignal = false;
      if(sellSignal && htfBias > 0) sellSignal = false;
   }

   if(buySignal && CanOpenBotPosition(POSITION_TYPE_BUY))
   {
      int slP = InpStopLossPips, tpP = InpTakeProfitPips;
      ComputeDynamicSRSlTp(ORDER_TYPE_BUY, slP, tpP);
      double lots = InpUseRiskPercent ? CalculateRiskLot(slP) : gLot;
      if(OpenMarketOrder(ORDER_TYPE_BUY, lots, tag + " BUY", slP, tpP))
      {
         gLastBarTime = curBarTime;
         gDailyTradeCount++;
      }
   }
   else if(sellSignal && CanOpenBotPosition(POSITION_TYPE_SELL))
   {
      int slP = InpStopLossPips, tpP = InpTakeProfitPips;
      ComputeDynamicSRSlTp(ORDER_TYPE_SELL, slP, tpP);
      double lots = InpUseRiskPercent ? CalculateRiskLot(slP) : gLot;
      if(OpenMarketOrder(ORDER_TYPE_SELL, lots, tag + " SELL", slP, tpP))
      {
         gLastBarTime = curBarTime;
         gDailyTradeCount++;
      }
   }
}

void ComputeDynamicSRSlTp(ENUM_ORDER_TYPE type, int &slPips, int &tpPips)
{
   if(!InpDynamicSRSlTp || InpStrategy == STRAT_EMA_RSI) return;
   double pip      = PipValueInPrice();
   double halfBand = (InpSRZonePips * pip) * 0.45;
   double buffer   = 8.0 * pip;

   if(type == ORDER_TYPE_BUY && gNearestSupport > 0)
   {
      double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      double dSl = (ask - (gNearestSupport - halfBand - buffer)) / pip;
      if(dSl >= 15 && dSl <= 80) slPips = (int)MathRound(dSl);
      if(gNearestResistance > 0)
      {
         double dTp = ((gNearestResistance - halfBand - 3.0 * pip) - ask) / pip;
         if(dTp >= slPips * 1.4 && dTp <= 180) tpPips = (int)MathRound(dTp);
         else tpPips = (int)MathRound(slPips * 2.0);
      }
   }
   else if(type == ORDER_TYPE_SELL && gNearestResistance > 0)
   {
      double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
      double dSl = ((gNearestResistance + halfBand + buffer) - bid) / pip;
      if(dSl >= 15 && dSl <= 80) slPips = (int)MathRound(dSl);
      if(gNearestSupport > 0)
      {
         double dTp = (bid - (gNearestSupport + halfBand + 3.0 * pip)) / pip;
         if(dTp >= slPips * 1.4 && dTp <= 180) tpPips = (int)MathRound(dTp);
         else tpPips = (int)MathRound(slPips * 2.0);
      }
   }
}

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id != CHARTEVENT_OBJECT_CLICK) return;
   ObjectSetInteger(0, sparam, OBJPROP_STATE, false);

   if(sparam == BTN_BUY)         OpenMarketOrder(ORDER_TYPE_BUY, gLot, "EasyPanel BUY", InpStopLossPips, InpTakeProfitPips);
   else if(sparam == BTN_SELL)   OpenMarketOrder(ORDER_TYPE_SELL, gLot, "EasyPanel SELL", InpStopLossPips, InpTakeProfitPips);
   else if(sparam == BTN_LOT_UP) gLot = NormalizeLot(gLot + 0.01);
   else if(sparam == BTN_LOT_DN) gLot = NormalizeLot(gLot - 0.01);
   else if(sparam == BTN_BE)     ApplyBreakEvenAll();
   else if(sparam == BTN_CL_PROF) ClosePositions(true);
   else if(sparam == BTN_CL_ALL)  ClosePositions(false);
   else if(sparam == BTN_AUTO)   gAutoBot = !gAutoBot;

   UpdatePanelUI();
   ChartRedraw(0);
}

bool OpenMarketOrder(ENUM_ORDER_TYPE type, double lots, string comment, int slPips, int tpPips)
{
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double pip = PipValueInPrice();
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);

   double sl = 0.0, tp = 0.0;
   bool ok = false;

   if(type == ORDER_TYPE_BUY)
   {
      if(slPips > 0) sl = NormalizeDouble(ask - slPips * pip, digits);
      if(tpPips > 0) tp = NormalizeDouble(ask + tpPips * pip, digits);
      ok = trade.Buy(lots, _Symbol, ask, sl, tp, comment);
   }
   else if(type == ORDER_TYPE_SELL)
   {
      if(slPips > 0) sl = NormalizeDouble(bid + slPips * pip, digits);
      if(tpPips > 0) tp = NormalizeDouble(bid - tpPips * pip, digits);
      ok = trade.Sell(lots, _Symbol, bid, sl, tp, comment);
   }
   return ok;
}

//+------------------------------------------------------------------+
//| Auto Partial TP (50%), Break-Even, and Trailing Stop             |
//+------------------------------------------------------------------+
void ManageOpenPositions()
{
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double pip = PipValueInPrice();
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);

   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(!PositionSelectByTicket(ticket)) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;

      long   type  = PositionGetInteger(POSITION_TYPE);
      double openP = PositionGetDouble(POSITION_PRICE_OPEN);
      double curSL = PositionGetDouble(POSITION_SL);
      double curTP = PositionGetDouble(POSITION_TP);
      double vol   = PositionGetDouble(POSITION_VOLUME);

      double profitPips = (type == POSITION_TYPE_BUY) ? (bid - openP) / pip : (openP - ask) / pip;
      if(profitPips <= 0) continue;

      // 1. Auto Partial TP 50%
      if(InpAutoPartialTP && !IsTicketPartialDone(ticket) && vol >= 0.02 && profitPips >= InpPartialTPTrigger)
      {
         double halfLot = NormalizeLot(MathFloor((vol / 2.0) * 100.0) / 100.0);
         if(halfLot >= SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN) && halfLot < vol)
         {
            if(trade.PositionClosePartial(ticket, halfLot))
            {
               MarkTicketPartialDone(ticket);
               Print("Auto Partial TP 50% berhasil untuk #", ticket, " (", halfLot, " lot)");
            }
         }
      }

      // 2. Auto Break-Even
      if(InpAutoBreakEven && profitPips >= InpBETriggerPips)
      {
         double beSL = (type == POSITION_TYPE_BUY)
            ? NormalizeDouble(openP + InpBELockPips * pip, digits)
            : NormalizeDouble(openP - InpBELockPips * pip, digits);

         bool needBE = (type == POSITION_TYPE_BUY) ? (curSL == 0 || beSL > curSL) : (curSL == 0 || beSL < curSL);
         if(needBE) trade.PositionModify(ticket, beSL, curTP);
      }

      // 3. Auto Trailing Stop
      if(InpAutoTrailing && profitPips >= InpTrailStartPips)
      {
         double newSL = (type == POSITION_TYPE_BUY)
            ? NormalizeDouble(bid - InpTrailDistPips * pip, digits)
            : NormalizeDouble(ask + InpTrailDistPips * pip, digits);

         bool needTrail = (type == POSITION_TYPE_BUY)
            ? (curSL == 0 || newSL > curSL + 2 * SymbolInfoDouble(_Symbol, SYMBOL_POINT))
            : (curSL == 0 || newSL < curSL - 2 * SymbolInfoDouble(_Symbol, SYMBOL_POINT));

         if(needTrail) trade.PositionModify(ticket, newSL, curTP);
      }
   }
}

void ApplyBreakEvenAll()
{
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double pip = PipValueInPrice();
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);

   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(!PositionSelectByTicket(ticket)) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;

      long   type  = PositionGetInteger(POSITION_TYPE);
      double openP = PositionGetDouble(POSITION_PRICE_OPEN);
      double curTP = PositionGetDouble(POSITION_TP);

      if(type == POSITION_TYPE_BUY && bid > openP + InpBELockPips * pip)
         trade.PositionModify(ticket, NormalizeDouble(openP + InpBELockPips * pip, digits), curTP);
      else if(type == POSITION_TYPE_SELL && ask < openP - InpBELockPips * pip)
         trade.PositionModify(ticket, NormalizeDouble(openP - InpBELockPips * pip, digits), curTP);
   }
}

void ClosePositions(bool profitOnly)
{
   for(int i = PositionsTotal() - 1; i >= 0; i--)
   {
      ulong ticket = PositionGetTicket(i);
      if(!PositionSelectByTicket(ticket)) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if(profitOnly && PositionGetDouble(POSITION_PROFIT) <= 0) continue;
      trade.PositionClose(ticket);
   }
}

double NormalizeLot(double lot)
{
   double minL  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MIN);
   double maxL  = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_MAX);
   double stepL = SymbolInfoDouble(_Symbol, SYMBOL_VOLUME_STEP);
   lot = MathMax(minL, MathMin(maxL, lot));
   return NormalizeDouble(MathRound(lot / stepL) * stepL, 2);
}

double CalculateRiskLot(int slPips)
{
   if(slPips <= 0) return gLot;
   double balance   = AccountInfoDouble(ACCOUNT_BALANCE);
   double riskMoney = balance * (InpRiskPercent / 100.0);
   double tickVal   = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_VALUE);
   double tickSize  = SymbolInfoDouble(_Symbol, SYMBOL_TRADE_TICK_SIZE);
   double slDist    = slPips * PipValueInPrice();
   if(tickVal <= 0 || tickSize <= 0 || slDist <= 0) return gLot;
   double moneyPerLot = (slDist / tickSize) * tickVal;
   return NormalizeLot(riskMoney / moneyPerLot);
}

int CountBotPositions()
{
   int count = 0;
   for(int i = 0; i < PositionsTotal(); i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(!PositionSelectByTicket(ticket)) continue;
      if(PositionGetString(POSITION_SYMBOL) == _Symbol && PositionGetInteger(POSITION_MAGIC) == InpMagicNumber)
         count++;
   }
   return count;
}

bool CanOpenBotPosition(ENUM_POSITION_TYPE side)
{
   int totalBot = CountBotPositions();
   int maxPos   = (InpPositionMode == POS_SINGLE) ? 1 : InpMaxPositions;
   if(totalBot >= maxPos) return false;
   if(InpPositionMode == POS_SINGLE) return (totalBot == 0);

   double pip     = PipValueInPrice();
   double minDist = InpMinLayerDistPips * pip;
   double entryP  = (side == POSITION_TYPE_BUY) ? SymbolInfoDouble(_Symbol, SYMBOL_ASK) : SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double curCloseP = (side == POSITION_TYPE_BUY) ? SymbolInfoDouble(_Symbol, SYMBOL_BID) : SymbolInfoDouble(_Symbol, SYMBOL_ASK);

   int sameSideCount = 0;
   for(int i = 0; i < PositionsTotal(); i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(!PositionSelectByTicket(ticket)) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
      if(PositionGetInteger(POSITION_MAGIC) != InpMagicNumber) continue;
      if(PositionGetInteger(POSITION_TYPE) != side) continue;

      sameSideCount++;
      if(InpPositionMode == POS_HEDGING) return false;

      double openP = PositionGetDouble(POSITION_PRICE_OPEN);
      if(MathAbs(entryP - openP) < minDist) return false;

      if(InpPositionMode == POS_PYRAMIDING)
      {
         double pipsProf = (side == POSITION_TYPE_BUY) ? (curCloseP - openP) / pip : (openP - curCloseP) / pip;
         if(pipsProf < 10.0) return false;
      }
   }
   return true;
}

void ResetDailyCountersIfNeeded()
{
   MqlDateTime dt;
   TimeToStruct(TimeCurrent(), dt);
   if(dt.day_of_year != gDayOfYear)
   {
      gDayOfYear       = dt.day_of_year;
      gDayStartBal     = AccountInfoDouble(ACCOUNT_BALANCE);
      gDailyTradeCount = 0;
   }
}

bool IsDailyLossLimitReached()
{
   if(gDayStartBal <= 0) return false;
   double eq   = AccountInfoDouble(ACCOUNT_EQUITY);
   double loss = ((gDayStartBal - eq) / gDayStartBal) * 100.0;
   return (loss >= InpDailyMaxLossPct);
}

void CreateRect(string name, int x, int y, int w, int h, color bg, color border)
{
   ObjectCreate(0, name, OBJ_RECTANGLE_LABEL, 0, 0, 0);
   ObjectSetInteger(0, name, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, name, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, name, OBJPROP_XSIZE, w);
   ObjectSetInteger(0, name, OBJPROP_YSIZE, h);
   ObjectSetInteger(0, name, OBJPROP_BGCOLOR, bg);
   ObjectSetInteger(0, name, OBJPROP_COLOR, border);
   ObjectSetInteger(0, name, OBJPROP_CORNER, CORNER_LEFT_UPPER);
}

void CreateButton(string name, int x, int y, int w, int h, string text, color bg, color fg)
{
   ObjectCreate(0, name, OBJ_BUTTON, 0, 0, 0);
   ObjectSetInteger(0, name, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, name, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, name, OBJPROP_XSIZE, w);
   ObjectSetInteger(0, name, OBJPROP_YSIZE, h);
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetInteger(0, name, OBJPROP_BGCOLOR, bg);
   ObjectSetInteger(0, name, OBJPROP_COLOR, fg);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, 9);
   ObjectSetInteger(0, name, OBJPROP_CORNER, CORNER_LEFT_UPPER);
}

void CreateLabel(string name, int x, int y, string text, color fg, int size=9)
{
   ObjectCreate(0, name, OBJ_LABEL, 0, 0, 0);
   ObjectSetInteger(0, name, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, name, OBJPROP_YDISTANCE, y);
   ObjectSetString(0, name, OBJPROP_TEXT, text);
   ObjectSetInteger(0, name, OBJPROP_COLOR, fg);
   ObjectSetInteger(0, name, OBJPROP_FONTSIZE, size);
   ObjectSetInteger(0, name, OBJPROP_CORNER, CORNER_LEFT_UPPER);
}

void CreatePanelUI()
{
   int x = 16, y = 26;
   CreateRect(UI_PREFIX + "BG", x, y, 252, 248, C'17,24,39', C'55,65,81');
   CreateLabel(UI_PREFIX + "TITLE", x + 12, y + 10, "XAU MT5 PRO BOT v3 (S&R)", C'245,185,66', 9);
   CreateLabel(LBL_PRICE, x + 12, y + 29, "Bid: -- | Ask: --", clrWhite, 8);
   CreateLabel(LBL_SR,    x + 12, y + 46, "H1:-- | S:-- | R:--", C'147,197,253', 8);

   CreateButton(BTN_LOT_DN, x + 12,  y + 68, 36, 24, "-", C'31,41,55', clrWhite);
   CreateLabel(LBL_LOT,     x + 74,  y + 73, "Lot: 0.10", clrWhite, 9);
   CreateButton(BTN_LOT_UP, x + 204, y + 68, 36, 24, "+", C'31,41,55', clrWhite);

   CreateButton(BTN_SELL, x + 12,  y + 100, 110, 38, "SELL", C'220,38,38', clrWhite);
   CreateButton(BTN_BUY,  x + 130, y + 100, 110, 38, "BUY",  C'16,185,129', clrWhite);

   CreateButton(BTN_BE,      x + 12,  y + 146, 70, 24, "BE",      C'31,41,55', clrWhite);
   CreateButton(BTN_CL_PROF, x + 90,  y + 146, 70, 24, "Cl Prof", C'31,41,55', C'52,211,153');
   CreateButton(BTN_CL_ALL,  x + 168, y + 146, 72, 24, "Cl All",  C'31,41,55', C'248,113,113');

   CreateButton(BTN_AUTO, x + 12, y + 178, 228, 28, "AUTO-BOT: OFF", C'55,65,81', clrWhite);
   CreateLabel(LBL_INFO,  x + 12, y + 214, "Trd:0/6 | Spr:-- | Pos:0", C'156,163,175', 8);
}

void UpdatePanelUI()
{
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   long spread = SymbolInfoInteger(_Symbol, SYMBOL_SPREAD);

   ObjectSetString(0, LBL_PRICE, OBJPROP_TEXT, StringFormat("Bid: %.2f  |  Ask: %.2f", bid, ask));
   ObjectSetString(0, LBL_SR,    OBJPROP_TEXT, StringFormat("H1:%s | S:%.1f | R:%.1f", gHtfBiasText, gNearestSupport, gNearestResistance));
   ObjectSetString(0, LBL_LOT,   OBJPROP_TEXT, StringFormat("Lot: %.2f", gLot));
   ObjectSetString(0, BTN_AUTO,  OBJPROP_TEXT, gAutoBot ? "AUTO-BOT: ON (RUNNING)" : "AUTO-BOT: OFF");
   ObjectSetInteger(0, BTN_AUTO, OBJPROP_BGCOLOR, gAutoBot ? C'16,185,129' : C'55,65,81');
   ObjectSetString(0, LBL_INFO,  OBJPROP_TEXT,
      gNewsPaused
         ? "NEWS PAUSE USD: " + StringSubstr(gActiveNewsTitle, 0, 18)
         : StringFormat("Trd:%d/%d | Spr:%d | Pos:%d", gDailyTradeCount, InpMaxDailyTrades, spread, PositionsTotal()));
}
//+------------------------------------------------------------------+
