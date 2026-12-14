//+------------------------------------------------------------------+
//|                                          XAU_MT5_HTTPBridge.mq5  |
//|   Bridge Gratis: Hubungkan Web Dashboard Bot ke MetaTrader 5     |
//|   Sinkronisasi: Akun, Harga, Candle M1/H1, Posisi, Pending, Deal |
//|                                                                  |
//| Cara Pasang:                                                     |
//| 1. MT5 -> Tools -> Options -> Expert Advisors                    |
//| 2. Centang "Allow Algorithmic Trading"                           |
//| 3. Centang "Allow WebRequest for listed URL:"                    |
//| 4. Tambahkan URL: http://127.0.0.1:3456                          |
//| 5. Pasang EA ini ke chart XAUUSD.vxc / XAUUSD                    |
//+------------------------------------------------------------------+
#property copyright "XAU MT5 HTTP Bridge v2"
#property version   "2.00"
#property strict

#include <Trade\Trade.mqh>

input string InpServerUrl     = "http://127.0.0.1:3456/api/bridge/heartbeat"; // URL Web Bot Lokal
input string InpBridgeSecret  = "xau-local-secret-change-me";                 // Harus sama dengan Web UI
input int    InpPollMs        = 350;                                          // Interval sinkronisasi (ms)
input ulong  InpMagicNumber   = 260999;                                       // Magic Number Bridge

CTrade   trade;
datetime gLastCandleSync = 0;

double PipSize()
{
   return SymbolInfoDouble(_Symbol, SYMBOL_POINT) * 10.0;
}

int OnInit()
{
   trade.SetExpertMagicNumber(InpMagicNumber);
   trade.SetDeviationInPoints(30);
   trade.SetTypeFillingBySymbol(_Symbol);
   EventSetMillisecondTimer(InpPollMs);
   Print("XAU_MT5_HTTPBridge v2 aktif di ", _Symbol, " -> ", InpServerUrl);
   SendHeartbeatAndProcessCommands();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   SendHeartbeatAndProcessCommands();
}

string BuildCandlesJson(ENUM_TIMEFRAMES tf, int count)
{
   int avail = MathMin(count, iBars(_Symbol, tf));
   string arr = "[";
   int written = 0;
   for(int i = avail - 1; i >= 0; i--)
   {
      if(written > 0) arr += ",";
      arr += StringFormat(
         "{\"time\":%I64d,\"open\":%.2f,\"high\":%.2f,\"low\":%.2f,\"close\":%.2f,\"volume\":%I64d}",
         (long)iTime(_Symbol, tf, i),
         iOpen(_Symbol, tf, i),
         iHigh(_Symbol, tf, i),
         iLow(_Symbol, tf, i),
         iClose(_Symbol, tf, i),
         (long)iVolume(_Symbol, tf, i)
      );
      written++;
   }
   arr += "]";
   return arr;
}

string BuildHistoryJson(int maxDeals)
{
   datetime toT   = TimeCurrent() + 3600;
   datetime fromT = TimeCurrent() - 3 * 86400; // 3 hari terakhir
   if(!HistorySelect(fromT, toT)) return "[]";

   int total = HistoryDealsTotal();
   string arr = "[";
   int written = 0;
   for(int i = total - 1; i >= 0 && written < maxDeals; i--)
   {
      ulong dealTicket = HistoryDealGetTicket(i);
      if(dealTicket == 0) continue;
      if(HistoryDealGetString(dealTicket, DEAL_SYMBOL) != _Symbol) continue;
      long entry = HistoryDealGetInteger(dealTicket, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY) continue;

      if(written > 0) arr += ",";
      long dType   = HistoryDealGetInteger(dealTicket, DEAL_TYPE);
      string side  = (dType == DEAL_TYPE_SELL) ? "BUY" : "SELL";
      double vol   = HistoryDealGetDouble(dealTicket, DEAL_VOLUME);
      double price = HistoryDealGetDouble(dealTicket, DEAL_PRICE);
      double prof  = HistoryDealGetDouble(dealTicket, DEAL_PROFIT);
      double comm  = HistoryDealGetDouble(dealTicket, DEAL_COMMISSION);
      double swap  = HistoryDealGetDouble(dealTicket, DEAL_SWAP);
      long   tm    = HistoryDealGetInteger(dealTicket, DEAL_TIME);
      string cmt   = HistoryDealGetString(dealTicket, DEAL_COMMENT);
      StringReplace(cmt, "\"", "");

      arr += StringFormat(
         "{\"ticket\":%I64u,\"symbol\":\"%s\",\"side\":\"%s\",\"lots\":%.2f,\"openPrice\":%.2f,\"closePrice\":%.2f,\"pips\":0,\"profit\":%.2f,\"commission\":%.2f,\"swap\":%.2f,\"netProfit\":%.2f,\"reason\":\"%s\",\"closedAt\":%I64d}",
         dealTicket, _Symbol, side, vol, price, price, prof, comm, swap, prof + comm + swap,
         StringLen(cmt) > 0 ? cmt : "MT5 Closed",
         tm * 1000
      );
      written++;
   }
   arr += "]";
   return arr;
}

string BuildHeartbeatJson()
{
   double bid = SymbolInfoDouble(_Symbol, SYMBOL_BID);
   double ask = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
   double pip = PipSize();

   string brokerName = AccountInfoString(ACCOUNT_COMPANY);
   StringReplace(brokerName, "\"", "");

   string accJson = StringFormat(
      "{\"id\":\"%I64d\",\"broker\":\"%s\",\"currency\":\"%s\",\"leverage\":%I64d,\"balance\":%.2f,\"equity\":%.2f,\"floatingProfit\":%.2f,\"usedMargin\":%.2f,\"freeMargin\":%.2f,\"marginLevel\":%.2f}",
      AccountInfoInteger(ACCOUNT_LOGIN),
      brokerName,
      AccountInfoString(ACCOUNT_CURRENCY),
      AccountInfoInteger(ACCOUNT_LEVERAGE),
      AccountInfoDouble(ACCOUNT_BALANCE),
      AccountInfoDouble(ACCOUNT_EQUITY),
      AccountInfoDouble(ACCOUNT_PROFIT),
      AccountInfoDouble(ACCOUNT_MARGIN),
      AccountInfoDouble(ACCOUNT_MARGIN_FREE),
      AccountInfoDouble(ACCOUNT_MARGIN_LEVEL)
   );

   string quoteJson = StringFormat("{\"symbol\":\"%s\",\"bid\":%.2f,\"ask\":%.2f}", _Symbol, bid, ask);

   // Open Positions
   string posArr = "[";
   int pCount = 0;
   for(int i = 0; i < PositionsTotal(); i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(!PositionSelectByTicket(ticket)) continue;
      if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;

      if(pCount > 0) posArr += ",";
      string side = (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY) ? "BUY" : "SELL";
      double openP = PositionGetDouble(POSITION_PRICE_OPEN);
      double curP  = PositionGetDouble(POSITION_PRICE_CURRENT);
      double diff  = (side == "BUY") ? (curP - openP) : (openP - curP);
      double pips  = (pip > 0) ? (diff / pip) : 0;
      double prof  = PositionGetDouble(POSITION_PROFIT);
      double swap  = PositionGetDouble(POSITION_SWAP);
      string cmt   = PositionGetString(POSITION_COMMENT);
      StringReplace(cmt, "\"", "");
      string src   = (StringFind(cmt, "AutoBot") >= 0) ? "bot" : "manual";

      posArr += StringFormat(
         "{\"ticket\":%I64u,\"symbol\":\"%s\",\"side\":\"%s\",\"lots\":%.2f,\"openPrice\":%.2f,\"currentPrice\":%.2f,\"sl\":%.2f,\"tp\":%.2f,\"pips\":%.1f,\"profit\":%.2f,\"netProfit\":%.2f,\"comment\":\"%s\",\"source\":\"%s\"}",
         ticket, _Symbol, side,
         PositionGetDouble(POSITION_VOLUME),
         openP, curP,
         PositionGetDouble(POSITION_SL),
         PositionGetDouble(POSITION_TP),
         pips, prof, prof + swap,
         cmt, src
      );
      pCount++;
   }
   posArr += "]";

   // Pending Orders
   string pendArr = "[";
   int oCount = 0;
   for(int i = 0; i < OrdersTotal(); i++)
   {
      ulong ticket = OrderGetTicket(i);
      if(!OrderSelect(ticket)) continue;
      if(OrderGetString(ORDER_SYMBOL) != _Symbol) continue;

      if(oCount > 0) pendArr += ",";
      long oType = OrderGetInteger(ORDER_TYPE);
      string oName = "BUY_LIMIT", side = "BUY";
      if(oType == ORDER_TYPE_BUY_LIMIT)       { oName = "BUY_LIMIT";  side = "BUY"; }
      else if(oType == ORDER_TYPE_SELL_LIMIT) { oName = "SELL_LIMIT"; side = "SELL"; }
      else if(oType == ORDER_TYPE_BUY_STOP)   { oName = "BUY_STOP";   side = "BUY"; }
      else if(oType == ORDER_TYPE_SELL_STOP)  { oName = "SELL_STOP";  side = "SELL"; }

      string cmt = OrderGetString(ORDER_COMMENT);
      StringReplace(cmt, "\"", "");

      pendArr += StringFormat(
         "{\"ticket\":%I64u,\"symbol\":\"%s\",\"orderType\":\"%s\",\"side\":\"%s\",\"lots\":%.2f,\"targetPrice\":%.2f,\"sl\":%.2f,\"tp\":%.2f,\"comment\":\"%s\"}",
         ticket, _Symbol, oName, side,
         OrderGetDouble(ORDER_VOLUME_CURRENT),
         OrderGetDouble(ORDER_PRICE_OPEN),
         OrderGetDouble(ORDER_SL),
         OrderGetDouble(ORDER_TP),
         cmt
      );
      oCount++;
   }
   pendArr += "]";

   // Sync candles & history immediately on start, then every 15 seconds
   string extra = "";
   datetime now = TimeCurrent();
   if(gLastCandleSync == 0 || (now - gLastCandleSync) >= 15)
   {
      gLastCandleSync = now;
      extra = ",\"m1Candles\":" + BuildCandlesJson(PERIOD_M1, 300)
            + ",\"m5Candles\":" + BuildCandlesJson(PERIOD_M5, 160)
            + ",\"m15Candles\":" + BuildCandlesJson(PERIOD_M15, 160)
            + ",\"h1Candles\":" + BuildCandlesJson(PERIOD_H1, 100)
            + ",\"history\":" + BuildHistoryJson(40);
   }

   return StringFormat("{\"secret\":\"%s\",\"account\":%s,\"quote\":%s,\"positions\":%s,\"pendingOrders\":%s%s}",
      InpBridgeSecret, accJson, quoteJson, posArr, pendArr, extra);
}

string ExtractJsonString(string src, string key)
{
   string pattern = "\"" + key + "\":\"";
   int pos = StringFind(src, pattern);
   if(pos < 0) return "";
   int start = pos + StringLen(pattern);
   int end   = StringFind(src, "\"", start);
   if(end < 0) return "";
   return StringSubstr(src, start, end - start);
}

double ExtractJsonNumber(string src, string key)
{
   string pattern = "\"" + key + "\":";
   int pos = StringFind(src, pattern);
   if(pos < 0) return 0.0;
   int start = pos + StringLen(pattern);
   int end = start;
   int len = StringLen(src);
   while(end < len)
   {
      ushort ch = StringGetCharacter(src, end);
      if((ch >= '0' && ch <= '9') || ch == '.' || ch == '-') end++;
      else break;
   }
   return StringToDouble(StringSubstr(src, start, end - start));
}

void ExecuteBridgeCommand(string cmdJson)
{
   string action = ExtractJsonString(cmdJson, "action");
   int digits = (int)SymbolInfoInteger(_Symbol, SYMBOL_DIGITS);
   double pip = PipSize();

   if(action == "PLACE_ORDER")
   {
      string orderType = ExtractJsonString(cmdJson, "orderType");
      string comment   = ExtractJsonString(cmdJson, "comment");
      if(StringLen(comment) == 0) comment = "WebBridge";
      double lots      = ExtractJsonNumber(cmdJson, "lots");
      double entryP    = ExtractJsonNumber(cmdJson, "entryPrice");
      double sl        = ExtractJsonNumber(cmdJson, "sl");
      double tp        = ExtractJsonNumber(cmdJson, "tp");
      double slPips    = ExtractJsonNumber(cmdJson, "slPips");
      double tpPips    = ExtractJsonNumber(cmdJson, "tpPips");
      double ask       = SymbolInfoDouble(_Symbol, SYMBOL_ASK);
      double bid       = SymbolInfoDouble(_Symbol, SYMBOL_BID);

      if(orderType == "BUY")
      {
         if(sl <= 0 && slPips > 0) sl = NormalizeDouble(ask - slPips * pip, digits);
         if(tp <= 0 && tpPips > 0) tp = NormalizeDouble(ask + tpPips * pip, digits);
         trade.Buy(lots, _Symbol, ask, sl, tp, comment);
      }
      else if(orderType == "SELL")
      {
         if(sl <= 0 && slPips > 0) sl = NormalizeDouble(bid + slPips * pip, digits);
         if(tp <= 0 && tpPips > 0) tp = NormalizeDouble(bid - tpPips * pip, digits);
         trade.Sell(lots, _Symbol, bid, sl, tp, comment);
      }
      else if(orderType == "BUY_LIMIT" && entryP > 0)
      {
         if(sl <= 0 && slPips > 0) sl = NormalizeDouble(entryP - slPips * pip, digits);
         if(tp <= 0 && tpPips > 0) tp = NormalizeDouble(entryP + tpPips * pip, digits);
         trade.BuyLimit(lots, NormalizeDouble(entryP, digits), _Symbol, sl, tp, ORDER_TIME_GTC, 0, comment);
      }
      else if(orderType == "SELL_LIMIT" && entryP > 0)
      {
         if(sl <= 0 && slPips > 0) sl = NormalizeDouble(entryP + slPips * pip, digits);
         if(tp <= 0 && tpPips > 0) tp = NormalizeDouble(entryP - tpPips * pip, digits);
         trade.SellLimit(lots, NormalizeDouble(entryP, digits), _Symbol, sl, tp, ORDER_TIME_GTC, 0, comment);
      }
      else if(orderType == "BUY_STOP" && entryP > 0)
      {
         if(sl <= 0 && slPips > 0) sl = NormalizeDouble(entryP - slPips * pip, digits);
         if(tp <= 0 && tpPips > 0) tp = NormalizeDouble(entryP + tpPips * pip, digits);
         trade.BuyStop(lots, NormalizeDouble(entryP, digits), _Symbol, sl, tp, ORDER_TIME_GTC, 0, comment);
      }
      else if(orderType == "SELL_STOP" && entryP > 0)
      {
         if(sl <= 0 && slPips > 0) sl = NormalizeDouble(entryP + slPips * pip, digits);
         if(tp <= 0 && tpPips > 0) tp = NormalizeDouble(entryP - tpPips * pip, digits);
         trade.SellStop(lots, NormalizeDouble(entryP, digits), _Symbol, sl, tp, ORDER_TIME_GTC, 0, comment);
      }
   }
   else if(action == "CLOSE_POSITION")
   {
      ulong ticket = (ulong)ExtractJsonNumber(cmdJson, "ticket");
      double lots  = ExtractJsonNumber(cmdJson, "lots");
      if(lots > 0) trade.PositionClosePartial(ticket, lots);
      else         trade.PositionClose(ticket);
   }
   else if(action == "MODIFY_POSITION")
   {
      ulong ticket = (ulong)ExtractJsonNumber(cmdJson, "ticket");
      double sl    = ExtractJsonNumber(cmdJson, "sl");
      double tp    = ExtractJsonNumber(cmdJson, "tp");
      trade.PositionModify(ticket, sl > 0 ? NormalizeDouble(sl, digits) : 0.0, tp > 0 ? NormalizeDouble(tp, digits) : 0.0);
   }
   else if(action == "BREAK_EVEN")
   {
      ulong ticket   = (ulong)ExtractJsonNumber(cmdJson, "ticket");
      double lockPip = ExtractJsonNumber(cmdJson, "lockPips");
      if(PositionSelectByTicket(ticket))
      {
         long type = PositionGetInteger(POSITION_TYPE);
         double openP = PositionGetDouble(POSITION_PRICE_OPEN);
         double curTP = PositionGetDouble(POSITION_TP);
         double newSL = (type == POSITION_TYPE_BUY)
            ? NormalizeDouble(openP + lockPip * pip, digits)
            : NormalizeDouble(openP - lockPip * pip, digits);
         trade.PositionModify(ticket, newSL, curTP);
      }
   }
   else if(action == "CANCEL_PENDING")
   {
      ulong ticket = (ulong)ExtractJsonNumber(cmdJson, "ticket");
      trade.OrderDelete(ticket);
   }
   else if(action == "CLOSE_ALL")
   {
      string filter = ExtractJsonString(cmdJson, "filter");
      for(int i = PositionsTotal() - 1; i >= 0; i--)
      {
         ulong ticket = PositionGetTicket(i);
         if(!PositionSelectByTicket(ticket)) continue;
         if(PositionGetString(POSITION_SYMBOL) != _Symbol) continue;
         double prof = PositionGetDouble(POSITION_PROFIT);
         long type   = PositionGetInteger(POSITION_TYPE);
         if(filter == "profit" && prof <= 0) continue;
         if(filter == "loss"   && prof >= 0) continue;
         if(filter == "buy"    && type != POSITION_TYPE_BUY) continue;
         if(filter == "sell"   && type != POSITION_TYPE_SELL) continue;
         trade.PositionClose(ticket);
      }
   }
}

void SendHeartbeatAndProcessCommands()
{
   string payload = BuildHeartbeatJson();
   char post[], result[];
   string headers = "Content-Type: application/json\r\nx-bridge-secret: " + InpBridgeSecret + "\r\n";
   string resHeaders;

   StringToCharArray(payload, post, 0, StringLen(payload));
   int code = WebRequest("POST", InpServerUrl, headers, 3000, post, result, resHeaders);
   if(code != 200) return;

   string body = CharArrayToString(result);
   int idx = StringFind(body, "\"commands\":[");
   if(idx < 0) return;

   int cur = StringFind(body, "{", idx);
   while(cur >= 0)
   {
      int closeIdx = StringFind(body, "}", cur);
      if(closeIdx < 0) break;
      string cmdObj = StringSubstr(body, cur, closeIdx - cur + 1);
      if(StringFind(cmdObj, "\"action\"") >= 0)
         ExecuteBridgeCommand(cmdObj);
      cur = StringFind(body, "{", closeIdx + 1);
   }
}
//+------------------------------------------------------------------+
