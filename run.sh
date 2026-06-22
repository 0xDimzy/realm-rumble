#!/bin/bash
# Run Realm Rumble bot in background, log to file, restart on crash.
# Usage: ./run.sh [start|stop|status|logs]

set -e

BOT_DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$BOT_DIR/run.pid"
LOG_DIR="$BOT_DIR/logs"

mkdir -p "$LOG_DIR"

start() {
  if [ -f "$PID_FILE" ] && kill -0 "$(cat $PID_FILE)" 2>/dev/null; then
    echo "Already running (PID $(cat $PID_FILE))"
    return
  fi
  cd "$BOT_DIR"
  nohup node bot.js > "$LOG_DIR/stdout.log" 2>&1 &
  echo $! > "$PID_FILE"
  echo "Started (PID $(cat $PID_FILE)). Logs: $LOG_DIR/"
}

stop() {
  if [ ! -f "$PID_FILE" ]; then
    echo "Not running"
    return
  fi
  PID="$(cat $PID_FILE)"
  if kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID"
    sleep 1
    if kill -0 "$PID" 2>/dev/null; then kill -KILL "$PID"; fi
  fi
  rm -f "$PID_FILE"
  echo "Stopped"
}

status() {
  if [ -f "$PID_FILE" ] && kill -0 "$(cat $PID_FILE)" 2>/dev/null; then
    echo "Running (PID $(cat $PID_FILE))"
    ps -p "$(cat $PID_FILE)" -o pid,etime,rss,cmd
  else
    echo "Not running"
  fi
}

logs() {
  echo "=== bot.log (last 30) ==="
  tail -n 30 "$LOG_DIR/bot.log" 2>/dev/null || echo "(no bot.log yet)"
  echo ""
  echo "=== stdout.log (last 20) ==="
  tail -n 20 "$LOG_DIR/stdout.log" 2>/dev/null || echo "(no stdout.log yet)"
}

case "${1:-status}" in
  start)   start ;;
  stop)    stop ;;
  restart) stop; sleep 1; start ;;
  status)  status ;;
  logs)    logs ;;
  *)       echo "Usage: $0 {start|stop|restart|status|logs}"; exit 1 ;;
esac