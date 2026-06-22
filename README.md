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

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now realm-rumble.service
journalctl -u realm-rumble -f
```

Wrapper: `loop-foreground.sh` replays `node bot.js` on every exit; systemd `Restart=always` keeps it up. Anti-crash-loop limit: 10 starts in 5 min.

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
| `loop-foreground.sh` | Foreground loop wrapper for systemd |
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

These were extracted from the game's client bundle at `/assets/index-Byo4HYTC.js` (1.1MB, all logic visible).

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

4. **Snapshot polling** — server emits `snapshot` events every ~3s. Snapshot includes `empire`, `world`, `boss`, `alliance`, `tombstones`.

---

## Known limitations

- `actionDaily()` only fires `daily:get`; the response event name + field names may have changed in newer client builds. The `actionClaimSweep` probes the same channel with relaxed field checks, but if the server renamed the event entirely we'd need to refresh the bundle analysis.
- `attack.units` only sends spearmen. Mixing in villagers for hero XP would be a future improvement.
- No retry/backoff on socket `disconnect` — the process exits and systemd restarts it. This is intentional: a stale connection is worse than a 5s restart.

---

## Teardown

```bash
sudo systemctl disable --now realm-rumble.service
sudo rm /etc/systemd/system/realm-rumble.service
sudo systemctl daemon-reload
```

Then delete `/root/realm-rumble-bot/` if you want a clean uninstall.
