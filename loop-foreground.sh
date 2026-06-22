#!/bin/bash
# Foreground loop wrapper for systemd supervision.
# Runs `node bot.js` in a loop with a short fixed backoff. systemd handles
# its own restart policy on top, so a non-zero exit simply replays the
# script. Output goes to stdout/stderr so the systemd journal captures it.

set -u

BOT_DIR="/root/realm-rumble-bot"
cd "$BOT_DIR" || exit 127

TAG="[loop-fg $(date -u +%H:%M:%S)]"
echo "$TAG starting bot.js under systemd supervision"
while true; do
  node bot.js
  code=$?
  echo "[loop-fg $(date -u +%H:%M:%S)] bot.js exited code=$code, restarting in 5s"
  sleep 5
done
