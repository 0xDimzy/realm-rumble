# Realm Rumble Autoplay Bot

Safe-mode 24h autoplay for [playrealmrumble.com](https://www.playrealmrumble.com). Single-wallet and multi-wallet orchestrators, system-service supervised, log-rotated, memory-bounded.

> **Scope:** token-only game actions. Wallet key is loaded but **never signed**. No exchange, market buy, shop, or governance emits.

---

## What it does

| Action | Cadence | Notes |
|---|---|---|
| Train spearmen + villagers | 35s tick, batch 1–4 | caps at 200/5 spearmen/villagers |
| Upgrade idle production buildings | 3 min | skips maxed & recently failed |
| Attack weak bot empires | 6 min (smart) | target rotation + 70s self-cooldown + sliding-window backoff |
| Gather resources | 90s | when any resource < 1500 |
| Build new buildings | 4 min | disabled on settlement-cap toast |
| Attack World Boss | 5 min | aligned probe at 00/06/12/18 UTC if no boss in snapshot |
| Claim quest / daily | 60s + 5min sweep | probes regardless of snapshot field names |
| Equip unequipped relics | 30s + sweep | slots-open aware, sorts by relic score |
| Join tournament | 30s | 2h cooldown after a loss |
| Claim tournament prize | 10min probe | tries even without explicit flag |
| **v1.1 Spinner Wheel** (free, 12h CD) | 30 min probe | server-enforced cooldown |
| **v1.1 Army Armoury** (weapon/armour) | 2 min | auto priority, spearman/archer/knight, caps W=8 / A=12 |
| **v1.1 Hero Equipment** (helmet/body) | 3 min | **conditional** — only if coins > `RESERVE_COINS=500` |
| **v1.1 Learn Traits** | 2 min | free traits auto-grab, paid gated by reserve |
| **v1.1 Upgrade Tools** (sword/axe/pickaxe) | 3 min | **conditional** — best-effort, server validates cost |

## What it does NOT do

- **No token actions** — wallet key is loaded but never signed. The 10 SOL/day pool, exchange, shop, and market are all untouched.
- **No exploits** — natural pacing, respects server cooldown, no race conditions, no concurrent march stacking.
- **No on-chain txs** — every action is a server-side game emit.
- **No real-player targeting** — only `isBot` candidates.

---

## Quick start

```bash
cd /root/realm-rumble-bot
npm install
cp .env.example .env
# edit .env: WALLET_ADDRESS=... WALLET_PRIVATE_KEY=...
node bot.js
```

### System service (production)

The bundled unit file is at `systemd/realm-rumble.service`. It expects the bot at `/root/realm-rumble-bot/` running as root — edit `User=` and `WorkingDirectory=` if yours differs.

```bash
# 1. install
sudo cp systemd/realm-rumble.service /etc/systemd/system/realm-rumble.service
sudo systemctl daemon-reload

# 2. enable + start
sudo systemctl enable --now realm-rumble.service

# 3. verify it's actually running under systemd
systemctl status realm-rumble.service
ps -o pid,ppid,etime,cmd -p "$(pgrep -f 'node bot.js')"   # ppid must be 1 (init) — bash execs into node, so they share a PID
```

**What's in the wrapper:**

`loop-foreground.sh` is a 3-line shim that `exec`s into `node bot.js`. This means **bash and node share a PID** — systemd signals the bot process directly, no wrapper loop, no orphaned children, no signal-forwarding bugs.

If the bot exits for any reason, systemd's `Restart=always` + `RestartSec=10` brings it back up after a 10s pause.

**What's in the unit:**

| Setting | Why |
|---|---|
| `Restart=always` + `RestartSec=10` | Auto-restart on any exit (crash, memory cap, OOM). 10s pause is enough to let the socket fully close. |
| `StartLimitBurst=10` / `StartLimitIntervalSec=300` | Give up after 10 starts in 5 min (catches crash loops) |
| `KillMode=process` | Only kill the main PID (which IS node, after `exec`) — no children to manage |
| `KillSignal=SIGTERM` + `TimeoutStopSec=15` | Graceful stop — node handles SIGTERM cleanly, systemd hard-kills after 15s |
| `WorkingDirectory=…/realm-rumble-bot` | `node bot.js` resolves `package.json` + relative paths from here |
| `Environment=NODE_OPTIONS="--max-old-space-size=1024 --expose-gc"` | Allows `global.gc()` to be called from `checkMemory()` |
| `MemoryMax=2G` | Hard cap; exceeding triggers OOM-kill → systemd restarts |
| `StandardOutput=journal` | All stdout/stderr (including from `bot.log`) goes to journal |

**Tail the log:**

```bash
journalctl -u realm-rumble -f              # live tail
journalctl -u realm-rumble --since "1h ago" # last hour
journalctl -u realm-rumble -n 100 --no-pager
```

> **Troubleshooting:** if the service is `inactive (dead)` but `node bot.js` is still running, you have a **stale orphan** from a previous broken wrapper. See "Common gotchas" below.

### Multi-wallet

For running N wallets in parallel, use `multi.js` (orchestrator) + `worker.js` (per-wallet template). Each wallet gets its own `LOG_FILE` + `STATE_DIR` via env.

```bash
# Edit wallets.json (copy from wallets.example.json first): [{address, privateKey, label}, ...]
bash run-multi.sh
```

> **⚠️ Multi-wallet secrets:** `wallets.json` contains real Solana private keys + proxy credentials. **NEVER commit it** — it's already in `.gitignore`. Use `wallets.example.json` as the template.

---

## Files

| File | Purpose |
|---|---|
| `bot.js` | Main autoplay loop, single wallet |
| `wallet.js` | Multi-format Solana private key loader (base58, hex, 0x-hex, JSON, base64, seed) |
| `net.js` | Browser-grade HTTP + socket.io client (TLS fingerprint, cookie jar) |
| `multi.js` | Multi-wallet orchestrator |
| `worker.js` | Per-wallet template (invoked by multi.js) |
| `wallets.example.json` | Multi-wallet roster template — copy to `wallets.json` and fill in your data (NOT gitignored) |
| `systemd/realm-rumble.service` | Bundled systemd unit (copy to `/etc/systemd/system/`) |
| `loop-foreground.sh` | Foreground supervisor — `exec node bot.js` (systemd signals node directly; no wrapper loop) |
| `dump-hourly.sh` | Hourly snapshot dump (for analysis) |
| `archive/` | Historical bot versions (v1, v2.1, v2.2) — kept on disk, gitignored |
| `logs/` | Runtime logs (`bot.log`, rotated to `bot.log.old` at 50MB) |
| `state/` | Persistent state (maxed buildings, invalid build coords, tournament history) |
| `scripts/` | Dev/test scripts (auth, snapshot, train probes) |
| `.env.example` | Config template — copy to `.env` |

---

## Architecture

### Action loop

```
main()
  └─ loop every TICK_MS (6s)
       ├─ actionClaimSweep    — daily:get + tournament:claim + equip probe
       ├─ actionClaimQuest    — claim completed quests from snap
       ├─ actionClaimDaily    — daily:get probe
       ├─ actionEquipRelics   — equip best unequipped
       ├─ actionAdvanceAge    — auto-advance at imperial threshold
       ├─ actionBuild         — place missing production buildings
       ├─ actionTrain         — spearman + villager batch
       ├─ actionUpgrade       — upgrade non-maxed production
       ├─ actionGather        — gather when any resource low
       ├─ actionAttack        — raid weak bot (with rotation + cooldown)
       ├─ actionBoss          — attack world boss if alive
       ├─ actionBossProbe     — aligned probe at 00/06/12/18 UTC
       ├─ actionTournament    — join + claim
       └─ checkMemory         — RSS log + soft-restart at 450MB
```

### Target rotation

Every successful attack blacklists the target ID for `ATTACK_TARGET_RECENT_TTL_MS` (default 3 min). Subsequent candidate fetches filter out blacklisted IDs. If all bots are blacklisted, falls back to the weakest bot (with a log note) — never goes idle.

### Smart cooldown

Two layers:

1. **Self-cooldown floor** — `ATTACK_MIN_SEND_INTERVAL_MS` (70s) between any two attack emits. Prevents self-inflicted clashes regardless of what the server reports.
2. **Sliding-window backoff** — every "too recently" toast pushes a timestamp into a 5-min window. If ≥ 3 fails in the window, `effectiveAttackInterval()` returns `ATTACK_BACKOFF_INTERVAL_MS` (3 min) for `ATTACK_BACKOFF_INTERVAL_MS` duration.

### Boss probe

`actionBoss` only fires when `S.snap.boss.status === 'alive'`. If the server omits boss from the snapshot during off-hours, the bot would otherwise miss every world boss. `actionBossProbe` fixes this:

- Aligned to UTC hours `[0, 6, 12, 18]` (the game's known boss windows)
- Sends just 5 spearmen — a rejected probe costs almost nothing
- Deduped per `(date, hour)` so a restart doesn't re-fire
- Independent 4h guard interval

### Memory safety

- RSS logged every 30 min
- Log file rotated at 50MB → `bot.log.old` (single generation)
- Soft-restart at 450MB: `process.exit(0)` and systemd brings it back fresh
- `global.gc()` opportunistically called if `--expose-gc` is in `NODE_OPTIONS` (it is, by default in the systemd unit)

---

## Configuration

All knobs are at the top of `bot.js` in the `CFG` object. Things you'll most likely tune:

| Knob | Default | Effect |
|---|---|---|
| `TRAIN_INTERVAL_MS` | 35s | how often to attempt training |
| `ATTACK_INTERVAL_MS` | 6 min | base attack pacing (jittered ±35%) |
| `ATTACK_MIN_SEND_INTERVAL_MS` | 70s | self-cooldown floor (must be > server cd) |
| `ATTACK_BACKOFF_AFTER_FAILS` | 3 | fails-in-window to trigger backoff |
| `ATTACK_BACKOFF_INTERVAL_MS` | 3 min | bumped interval during backoff |
| `ATTACK_TARGET_RECENT_TTL_MS` | 3 min | target blacklist duration |
| `BOSS_PROBE_HOURS_UTC` | `[0,6,12,18]` | when to fire boss probe |
| `BOSS_PROBE_TROOPS` | 5 | troops sent on probe |
| `CLAIM_SWEEP_INTERVAL_MS` | 5 min | claim sweep cadence |
| `MAX_LOG_FILE_BYTES` | 50MB | log rotation threshold |
| `MEMORY_SOFT_RESTART_BYTES` | 450MB | exit-cleanly threshold |
| `MAX_SPEARMAN` | 200 | army cap for spearmen |
| `MIN_RESERVE_SPEARMEN` | 50 | never send below this |

### Environment overrides (multi-wallet)

These are read at startup and let the multi-wallet orchestrator isolate per-instance state:

```bash
LOG_FILE=...      # default: /root/realm-rumble-bot/logs/bot.log
STATE_DIR=...     # default: /root/realm-rumble-bot/state
LABEL=...         # shown in log lines (default: bot)
QUIET=1           # suppress stdout (logs only to file)
```

Optional residential proxy (set if VPS IP gets `HOST_BLOCKED` on `/api/auth/privy`):

```bash
RESIDENTIAL_PROXY_URL=http://user:pass@resi.example.com:8000
```

---

## Logs

`logs/bot.log` — one line per event, `[YYYY-MM-DD HH:MM:SS] LEVEL message`.

- `INFO` — startup, snapshot, claims, build/train/attack success
- `WARN` — non-fatal anomalies (cooldown fails, backoff triggers, build blacklist)
- `TOAST` — every server toast (game-side rejection message)
- `STATS` — every 5 min: army / actions / cdFails / raids / coins / RSS

Example `STATS`:

```
army=207 train=0 attack=1 upgrade=0 build=1 gather=0 boss=0 bossProbe=1/0 questClaim=0 dailyClaim=0 equip=0 tourn=0 tournClaim=0 age=0 cdFails=1 uptime=0m cap=158 free=-49 power=9476 coins=540 raids=274W/3L age=imperial rss=82MB
```

---

## Reverse engineering notes

These were extracted from the game's client bundle at `/assets/index-Byo4HYTC.js` (1.1MB) and `/assets/index-BNryvm51.js` (1.2MB, v1.1 features).

1. **Auth bypass** — `POST /api/auth/privy` accepts `{identity: pubkey}` without requiring a Solana signature. The wallet key is therefore **never signed** in this bot.
2. **Game state via socket.io** — `/` namespace, `websocket + polling`. Auth handshake is `emit('hello', token)` after `connect`.
3. **Action emits** — server processes these on the same socket:

   | Action | Emit |
   |---|---|
   | Train | `{building: TYPE, unit, quantity}` (TYPE is a string like `barracks`) |
   | Upgrade | `{buildingId}` |
   | Demolish | `{buildingId}` |
   | Build | `{type, wx, wy}` |
   | Attack | `{targetEmpireId, units: {type: count}}` |
   | AttackBoss | `{units: {type: count}}` |
   | Gather | `{resource}` |
   | AdvanceAge | `{}` |
   | Daily | `daily:get` (no payload) / `daily:claim {id}` |
   | Quest | `claimQuest {questId}` |
   | Equip | `market:equip {instanceId}` (relics) / `character:equip {instanceId}` (characters) |
   | Tournament | `tournament:join` / `tournament:claim {tournamentId}` |
   | **Spinner** (v1.1) | `spinner:spin` (no payload) → `spinner:result` event |
   | **Army Armoury** (v1.1) | `buyArmoury {kind: "weapon"\|"armour", unit}` — cost `round(40 * 1.7^level)` coins, max W=8 / A=12 |
   | **Hero Equipment** (v1.1) | `buyArmoury {kind: "helmet"\|"heroArmour"}` — cost `round(35 * 1.65^level)` coins, max 8 |
   | **Learn Traits** (v1.1) | `buyTrait {traitId}` — 3 free (hardy/keen/brawler), 7 paid, 2 premium (real-money, skipped) |
   | **Upgrade Tools** (v1.1) | `upgradeTool {tool: "sword"\|"axe"\|"pickaxe"}` — best-effort, server validates cost |

4. **Snapshot polling** — server emits `snapshot` events every ~3s. Snapshot includes `empire`, `world`, `boss`, `alliance`, `tombstones`, `spinner` (v1.1, top-level or under `empire`).

---

## Known limitations

- `actionDaily()` only fires `daily:get`; the response event name + field names may have changed in newer client builds. The `actionClaimSweep` probes the same channel with relaxed field checks, but if the server renamed the event entirely we'd need to refresh the bundle analysis.
- `attack.units` only sends spearmen. Mixing in villagers for hero XP would be a future improvement.
- No retry/backoff on socket `disconnect` — the process exits and systemd restarts it. This is intentional: a stale connection is worse than a 5s restart.

---

## Common gotchas

### 1. Service is `inactive (dead)` but `node bot.js` is still running

You have a **stale orphan** from a previous wrapper version that didn't `exec` into node (it had a bash loop). systemd sent SIGTERM to bash, bash exited, but `node` kept running outside supervision.

```bash
# Check: is the bot a child of loop-foreground.sh?
ps -o pid,ppid,cmd -p "$(pgrep -f 'node bot.js')"
#                  ^ ppid must be 1 (init) if running under systemd — bash execs into node, so they share a PID

# Fix:
sudo pkill -f 'node bot.js'   # kill the orphan
sudo systemctl restart realm-rumble.service
```

The current `loop-foreground.sh` uses `exec node bot.js` so this can't happen on a clean install — bash and node share a PID, so SIGTERM to that PID = SIGTERM to node.

### 2. "Unit process X (node) remains running after unit stopped"

Same root cause as #1 — old wrapper with a bash loop that didn't `exec` into node. The current `loop-foreground.sh` uses `exec` so this can't happen. Pull the latest from the repo, copy over, and restart.

### 3. Service keeps restarting every 10 seconds

Likely a **crash loop**. The bot is exiting cleanly, systemd restarts, it crashes again.

```bash
journalctl -u realm-rumble -n 50 --no-pager
# Look for: 'auth failed', 'ECONNREFUSED', 'ws error', or stack traces

# Common causes:
#   - wrong WALLET_ADDRESS / WALLET_PRIVATE_KEY in .env
#   - server blocking VPS IP → set RESIDENTIAL_PROXY_URL
#   - missing dependencies → run `npm install`
```

The unit caps restarts at 10 in 5 min (`StartLimitBurst=10`). If you hit that, the service goes `inactive (dead)` and won't auto-recover — clear the rate-limit counter with `systemctl reset-failed realm-rumble.service` and re-investigate.

### 4. Bot connects, takes one action, then disconnects

This is the **memory soft-restart** at 450MB, or the **connection-staleness exit** in `bot.js`. Check the last log lines for `rss=…` exceeding 450, or `socket closed`/`ping timeout` events.

### 5. `node bot.js` works manually but not under systemd

Working directory or env vars differ. systemd runs with a minimal env (no `PATH` to your nvm bins, no `~/.bashrc` exports). The unit sets `WorkingDirectory=`, but if you need extra env, add `Environment=` lines.

---

## Teardown

```bash
# 1. stop the service and kill any orphans
sudo systemctl disable --now realm-rumble.service
sudo pkill -f 'node bot.js'   # only if you see orphans after stop

# 2. remove the unit
sudo rm /etc/systemd/system/realm-rumble.service
sudo systemctl daemon-reload
sudo systemctl reset-failed realm-rumble.service

# 3. (optional) remove the bot itself
rm -rf /root/realm-rumble-bot/
```

If you skip step 1's `pkill` and there was an orphan, it survives the teardown and keeps running. Always check `pgrep -f 'node bot.js'` after disabling.

