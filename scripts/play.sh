#!/usr/bin/env bash
# Build and run a playable copy: `corepack pnpm play`, then open the printed URL.
#
# No accounts, keys or money: every browser gets its own throwaway identity
# (AUTH_DEV_BYPASS on the API, VITE_DEV_AUTH in the client) and the wallet and
# credits UI stay off. For trusted networks only -- never a public host.
#
#   HOST      address the web page binds (default 127.0.0.1, this machine only)
#   PORT      web port (default 3000)      API_PORT  API port (default 3001)
#   DATA_DIR  where the SQLite database and signing key live (default: a
#             gitignored folder in this checkout)
#   SKIP_BUILD=1  reuse the last build
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

HOST=${HOST:-127.0.0.1}
PORT=${PORT:-3000}
API_PORT=${API_PORT:-3001}
export DATA_DIR=${DATA_DIR:-$PWD/api/data/play}
mkdir -p "$DATA_DIR"
# Fixed here, before the API line below reuses the names HOST and PORT for itself.
ORIGIN="http://$HOST:$PORT"

if [[ -z "${SKIP_BUILD:-}" ]]; then
  corepack pnpm -r --filter '@trading-game/shared' --filter '@trading-game/core' --filter '@trading-game/bot' build
  VITE_DEV_AUTH=true VITE_ENABLE_TRADING_FLOOR=true corepack pnpm --filter @trading-game/web build
fi

# Stop both processes together, whichever one ends first. A silent half-running
# game (page up, API gone) is worse than none.
trap 'kill 0' EXIT

(cd api && PORT=$API_PORT HOST=127.0.0.1 AUTH_DEV_BYPASS=true ENABLE_TRADING_FLOOR=true \
  ALLOWED_ORIGINS="$ORIGIN" exec ./node_modules/.bin/tsx server.ts) &
(cd apps/web && API_PROXY_TARGET="http://127.0.0.1:$API_PORT" \
  exec ./node_modules/.bin/vite preview --host "$HOST" --port "$PORT" --strictPort) &

echo "Playable at $ORIGIN"
wait -n
