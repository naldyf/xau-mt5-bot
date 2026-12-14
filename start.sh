#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
echo "Menjalankan XAUUSD MT5 Trading Bot..."
echo "Buka di browser: http://127.0.0.1:3456"
node src/server.js
