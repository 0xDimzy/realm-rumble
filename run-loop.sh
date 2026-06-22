#!/bin/bash
# Run Realm Rumble bot in a loop — auto-restart on crash.
# Usage: ./run-loop.sh [start|stop|status|logs]
# Designed for long-running unattended operation. Will restart on:
#   - FATAL exits (no snapshot, auth fail, etc.)
#   - process.exit(1) anywhere in the code
#   - OOM kills, segfaults, SIGTERM
# Backoff: 5s, 10s, 20s, 40s, 60s, then 60s forever.

set -e

BOT_DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$BOT_DIR/loop.pid"
LOG_DIR="$BOT_DIR/logs"

mkdir -p "$LOG_DIR"

start() {
  if [ -f "$PID_FILE" ] && kill -0 "$(cat $PID_FILE)" 2>/dev/null; then
    echo "Loop already running (PID $(cat $PID_FILE))"
    return
  fi
  cd "$BOT_DIR"
  nohup bash -c '
    crash_count=0
    while true; do
      echo "[loop $(date -u +%H:%M:%S)] starting bot (crash_count=$crash_count)"
      node bot.js
      code=$?
      crash_count=$((crash_count + 1))
      backoff=$((5 * (2 ** (crash_count - 1 > 6 ? 6 : crash_count - 1))))
      [ $backoff -gt 60 ] && backoff=60
      echo "[loop $(date -u +%H:%M:%S)] bot exited code=$code, restarting in ${backoff}s (crash $crash_count)"
      sleep $backoff
    done
  ' > "$LOG_DIR/loop.log" 2>&1 &
  echo $! > "$PID_FILE"
  echo "Loop started (PID $(cat $PID_FILE)). Logs: $LOG_DIR/loop.log + bot.log"
}

stop() {
  if [ ! -f "$PID_FILE" ]; then
    echo "Loop not running"
    return
  fi
  PID="$(cat $PID_FILE)"
  if kill -0 "$PID" 2>/dev/null; then
    # Also kill the inner bot.js if running
    pkill -P "$PID" 2>/dev/null || true
    kill -TERM "$PID" 2>/dev/null || true
    sleep 1
    if kill -0 "$PID" 2>/dev/null; then kill -KILL "$PID"; fi
  fi
  # Clean up the bot if it's a separate process
  pkill -f "node bot.js" 2>/dev/null || true
  rm -f "$PID_FILE" "$BOT_DIR/run.pid"
  echo "Stopped"
}

status() {
  if [ -f "$PID_FILE" ] && kill -0 "$(cat $PID_FILE)" 2>/dev/null; then
    echo "Loop running (PID $(cat $PID_FILE))"
    ps -p "$(cat $PID_FILE)" -o pid,etime,rss,cmd
    if [ -f "$BOT_DIR/run.pid" ] && kill -0 "$(cat $BOT_DIR/run.pid)" 2>/dev/null; then
      echo "  └─ bot.js (PID $(cat $BOT_DIR/run.pid))"
      ps -p "$(cat $BOT_DIR/run.pid)" -o pid,etime,rss,cmd
    fi
    echo ""
    echo "Recent restarts:"
    tail -n 10 "$LOG_DIR/loop.log" 2>/dev/null | grep "starting bot\|exited code" | tail -n 5
  else
    echo "Loop not running"
  fi
}

logs() {
  echo "=== bot.log (last 30) ==="
  tail -n 30 "$LOG_DIR/bot.log" 2>/dev/null || echo "(no bot.log yet)"
  echo ""
  echo "=== loop.log (last 20) ==="
  tail -n 20 "$LOG_DIR/loop.log" 2>/dev/null || echo "(no loop.log yet)"
}

case "${1:-status}" in
  start)   start ;;
  stop)    stop ;;
  status)  status ;;
  logs)    logs ;;
  *)       echo "Usage: $0 {start|stop|status|logs}"; exit 1 ;;
esac
