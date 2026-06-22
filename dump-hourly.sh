#!/bin/bash
# dump-hourly.sh — Gather Realm Rumble bot status for hourly DM report.
# Output: a formatted status block suitable for Telegram delivery.

set -e
BOT_DIR="/root/realm-rumble-bot"
LOG="$BOT_DIR/logs/bot.log"

PID_FILE="$BOT_DIR/run.pid"
if [ -f "$PID_FILE" ] && kill -0 "$(cat $PID_FILE)" 2>/dev/null; then
  PID=$(cat $PID_FILE)
  UPTIME=$(ps -p "$PID" -o etime= | tr -d ' ')
  RSS=$(ps -p "$PID" -o rss= | tr -d ' ')
  RUNNING="✅ running"
  RAM_MB=$((RSS / 1024))
else
  RUNNING="❌ NOT running"
  UPTIME="-"
  RAM_MB="-"
fi

# Latest STATS line
LAST_STATS=$(grep STATS "$LOG" | tail -1 | sed 's/^\[[^]]*\] STATS //')

# Last 5 actions
LAST_ACTIONS=$(grep -E '^\[.*\] (TRAIN|UPGRADE|ATTACK|BOSS|GATHER|QUEST|EQUIP|TOURN|AGE|IDLE)' "$LOG" | tail -5 | sed 's/^\[[^]]*\] /  /')

# Action totals since start
TRAINS=$(grep -cE '^\[.*\] TRAIN ' "$LOG" || true)
ATTACKS=$(grep -cE '^\[.*\] ATTACK ' "$LOG" || true)
UPGRADES=$(grep -cE '^\[.*\] UPGRADE ' "$LOG" || true)
QUESTS=$(grep -cE '^\[.*\] QUEST ' "$LOG" || true)

cat <<EOF
🏰 *Realm Rumble Bot — Hourly Status*

*Engine:* $RUNNING (PID $PID, uptime $UPTIME, ${RAM_MB}MB RAM)

*Last stats:*
\`$LAST_STATS\`

*Activity (since session start):*
• Trains: $TRAINS
• Attacks: $ATTACKS
• Upgrades: $UPGRADES
• Quests claimed: $QUESTS

*Recent actions:*
$LAST_ACTIONS

_(auto-report, every 1h)_
EOF