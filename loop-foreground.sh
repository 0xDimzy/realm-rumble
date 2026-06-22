#!/bin/bash
# Foreground supervisor for systemd.
#
# Replaces this shell with `node bot.js` so systemd can signal the
# bot process directly — no orphaned children, no signal forwarding
# needed.
#
# systemd's Restart=always + RestartSec=10 handle crash recovery,
# so we don't need an in-script loop.

set -e
cd /root/realm-rumble-bot
exec node bot.js
