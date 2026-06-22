#!/bin/bash
# Run Realm Rumble multi-wallet orchestrator (5 wallets × 25 proxies).
# Usage: ./run-multi.sh [start|stop|restart|status|logs [wallet-id]|logs-all]

set -e

BOT_DIR="$(cd "$(dirname "$0")" && pwd)"
LOG_DIR="$BOT_DIR/logs/multi"
STATE_DIR="$BOT_DIR/state/multi"
MASTER_LOG="$LOG_DIR/orchestrator.log"

mkdir -p "$LOG_DIR" "$STATE_DIR"

start() {
  if [ -f "$BOT_DIR/multi.pid" ] && kill -0 "$(cat $BOT_DIR/multi.pid)" 2>/dev/null; then
    echo "Already running (master PID $(cat $BOT_DIR/multi.pid))"
    return
  fi
  # Clean any stale multi.pid from previous crashed runs (multi.js also handles this).
  rm -f "$BOT_DIR/multi.pid"
  cd "$BOT_DIR"
  # Run directly with output appended to master log (no `tee` pipe — that
  # writes the wrong PID to multi.pid before multi.js starts).
  nohup node multi.js start >> "$MASTER_LOG" 2>&1 &
  # Find the actual master pid (multi.js writes its own pid to multi.pid).
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if [ -f "$BOT_DIR/multi.pid" ]; then break; fi
    sleep 0.3
  done
  if [ -f "$BOT_DIR/multi.pid" ]; then
    MASTER_PID=$(cat "$BOT_DIR/multi.pid")
    echo "Started multi-wallet orchestrator."
    echo "  master PID:    $MASTER_PID"
  else
    echo "Started multi-wallet orchestrator (PID not yet detected, check $MASTER_LOG)"
  fi
  echo "  wallet count:  $(node -e "console.log(JSON.parse(require('fs').readFileSync('$BOT_DIR/wallets.json','utf8')).wallets.length)")"
  echo "  proxy count:   $(node -e "console.log(JSON.parse(require('fs').readFileSync('$BOT_DIR/wallets.json','utf8')).proxies.length)")"
  echo "  master log:    $MASTER_LOG"
  echo "  per-wallet:    $LOG_DIR/<wN>.log"
  echo "  per-wallet:    $STATE_DIR/<wN>/"
  echo ""
  echo "Next: ./run-multi.sh status    (see workers + uptime)"
  echo "      ./run-multi.sh logs w1   (tail a single wallet's log)"
}

stop() {
  if [ ! -f "$BOT_DIR/multi.pid" ]; then
    echo "Not running"
    return
  fi
  PID="$(cat $BOT_DIR/multi.pid)"
  if kill -0 "$PID" 2>/dev/null; then
    echo "Sending SIGTERM to master pid=$PID (workers get forwarded signal)..."
    kill -TERM "$PID"
    # Wait up to 15s for graceful shutdown, then SIGKILL stragglers.
    for i in $(seq 1 15); do
      if ! kill -0 "$PID" 2>/dev/null; then break; fi
      sleep 1
    done
    if kill -0 "$PID" 2>/dev/null; then
      echo "Master did not exit in 15s, sending SIGKILL..."
      kill -KILL "$PID" || true
    fi
  fi
  # Belt-and-suspenders: nuke any orphan worker.js processes.
  pkill -f "node worker.js" 2>/dev/null && echo "killed orphan workers" || true
  rm -f "$BOT_DIR/multi.pid"
  echo "Stopped"
}

status() {
  cd "$BOT_DIR"
  if [ -f "$BOT_DIR/multi.pid" ] && kill -0 "$(cat $BOT_DIR/multi.pid)" 2>/dev/null; then
    echo "🟢 master running (PID $(cat $BOT_DIR/multi.pid))"
    ps -p "$(cat $BOT_DIR/multi.pid)" -o pid,etime,rss,cmd
    echo ""
    echo "Workers:"
    ps -ef | grep -E "[w]orker\.js" | awk '{printf "  pid=%-8s elapsed=%-10s rss=%-7s cmd=%s\n", $2, $5, $6, $8" "$9" "$10}' || echo "  (none)"
    echo ""
    echo "Last 3 master log lines:"
    tail -n 3 "$MASTER_LOG" 2>/dev/null | sed 's/^/  /' || echo "  (no master log yet)"
  else
    echo "🔴 not running"
    [ -f "$BOT_DIR/multi.pid" ] && rm -f "$BOT_DIR/multi.pid"
  fi
}

logs() {
  WALLET_ID="${1:-}"
  if [ -z "$WALLET_ID" ]; then
    echo "=== orchestrator.log (last 30) ==="
    tail -n 30 "$MASTER_LOG" 2>/dev/null || echo "(no orchestrator.log yet)"
    echo ""
    echo "=== per-wallet logs ==="
    for f in "$LOG_DIR"/w*.log; do
      [ -f "$f" ] && echo "--- $(basename $f) (last 5) ---" && tail -n 5 "$f"
    done
  else
    LOG_FILE="$LOG_DIR/${WALLET_ID}.log"
    if [ ! -f "$LOG_FILE" ]; then
      echo "no log file: $LOG_FILE"
      echo "known wallets:"
      node -e "console.log('  ' + JSON.parse(require('fs').readFileSync('$BOT_DIR/wallets.json','utf8')).wallets.map(w=>w.id).join(', '))"
      exit 1
    fi
    echo "Tailing $LOG_FILE (Ctrl-C to stop)..."
    tail -f "$LOG_FILE"
  fi
}

logs_all() {
  for f in "$LOG_DIR"/w*.log; do
    [ -f "$f" ] && echo "=== $(basename $f) ===" && tail -n 15 "$f" && echo ""
  done
}

case "${1:-status}" in
  start)     start ;;
  stop)      stop ;;
  restart)   stop; sleep 2; start ;;
  status)    status ;;
  logs)      logs "${2:-}" ;;
  logs-all)  logs_all ;;
  *)
    echo "Usage: $0 {start|stop|restart|status|logs [wallet-id]|logs-all}"
    exit 1
    ;;
esac
