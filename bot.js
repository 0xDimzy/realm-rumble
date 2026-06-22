// bot.js — Realm Rumble autoplay bot
//
// PURPOSE
//   Safe-mode 24h autoplay. Token-only actions (no wallet signing).
//   Covers all in-game actions: train/upgrade/attack, gather, boss,
//   quest, daily, equip, tournament, plus v1.1 coin-features
//   (spinner, armoury, hero equip, traits, tools). Systemd-supervised.
//
// FEATURES
//   • Target rotation    — recent-attack blacklist (3 min TTL) prevents
//                          tunnel-vision on a single bot
//   • Smart cooldown     — 70s self-cooldown floor + sliding-window backoff
//                          that triggers after repeated server rejects
//   • Boss scheduling    — periodic probe at 06/12/18/00 UTC even when
//                          the snapshot doesn't include a live boss
//   • Claim sweep        — every 5 min probe daily:get + tournament:claim
//                          + relic equip; relaxes field-name dependency
//   • Tightened pacing   — distracted pause 25-90s @ 0.5% (was 5-15min @ 1.2%)
//   • Memory safety      — RSS watch every 30min, log rotation @ 50MB,
//                          soft-restart @ 450MB (systemd brings it back fresh)
//   • v1.1 coin features — spinner wheel (free 12h), army armoury (auto),
//                          hero equip/traits/tools (conditional on 500+ coins)
//
// EMIT CONVENTIONS (extracted from /assets/index-Byo4HYTC.js / index-BNryvm51.js)
//   • train            { building: TYPE, unit, quantity }         ← TYPE string
//   • upgrade          { buildingId }
//   • demolish         { buildingId }
//   • build            { type, wx, wy }
//   • attack           { targetEmpireId, units }
//   • attackBoss       { units }
//   • gather           { resource }
//   • advanceAge
//   • daily:get        (no payload)
//   • daily:claim      { id }
//   • claimQuest       { questId }
//   • market:equip     { instanceId }                             ← relics
//   • character:equip  { instanceId }                             ← characters
//   • tournament:join
//
//   v1.1 (from /assets/index-BNryvm51.js):
//   • spinner:spin       (no payload)                              ← free 12h
//   • buyArmoury       { kind: "weapon"|"armour", unit }           ← army eq (auto)
//   • buyArmoury       { kind: "helmet"|"heroArmour" }             ← hero eq (cond)
//   • buyTrait         { traitId }                                 ← cond on gold
//   • upgradeTool      { tool: "sword"|"axe"|"pickaxe" }           ← cond on gold
//   • spinner:result   event (server pushes reward after spinner:spin)
//
//   Wallet is read-only. NO exchange/market buy/shop/governance.

require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const fs = require('fs');
const path = require('path');
const { loadWallet } = require('./wallet');
const { createHttp, createSocket } = require('./net');

// ─── Config ────────────────────────────────────────────────────────
const CFG = {
  TICK_MS:        6_000,
  TRAIN_INTERVAL_MS:  35_000,
  ATTACK_INTERVAL_MS: 6 * 60_000,
  UPGRADE_INTERVAL_MS: 3 * 60_000,
  GATHER_INTERVAL_MS:  90_000,
  BOSS_INTERVAL_MS:    5 * 60_000,
  QUEST_INTERVAL_MS:  60_000,
  EQUIP_INTERVAL_MS: 30_000,
  TOURNAMENT_INTERVAL_MS: 30_000,

  MIN_ARMY_TO_ATTACK: 25,
  MIN_SPEARMAN_TO_ATTACK: 30,
  MIN_TOTAL_ARMY_TO_ATTACK: 25,
  MAX_SPEARMAN: 200,             // was 90 — bot was stuck, never training above 90
  MAX_VILLAGER: 5,               // was implicit <2 — was blocking resource growth
  MIN_RESERVE_SPEARMEN: 50,        // was 35 — was overkill with army 179+
  MIN_SEND_FOR_ATTACK: 8,
  ATTACK_MAX_TROOPS_PER_RAID: 50, // was 30 — Crimson Horde 41x weaker, safe to send more
  ATTACK_TARGET_BRACKET_LO: 0.3,
  ATTACK_TARGET_BRACKET_HI: 1.5,
  HOUSE_TARGET_LEVEL: 2,
  RESERVE_PER_RESOURCE: 200,
  RELIC_EQUIP_SLOTS: 3,
  TOURNAMENT_INTERVAL_MS: 30_000,
  TOURNAMENT_ENTRY_FEE_MAX: 1000,
  TOURNAMENT_MIN_COINS: 3000,
  BUILD_ENABLED: true,           // actionBuild — fill in missing resource buildings
  BUILD_INTERVAL_MS: 4 * 60_000, // try to build every 4 min
  BUILD_BUDGET_PER_RESOURCE: 5000, // don't build if cost would drop resource below this

  MAX_SESSION_HOURS: 24,
  // target rotation: skip recent targets to avoid tunnel-vision
  ATTACK_TARGET_RECENT_TTL_MS: 3 * 60_000,
  // smart attack cooldown: floor + sliding-window backoff
  ATTACK_MIN_SEND_INTERVAL_MS: 70_000,        // server is ~60s, we wait 70s to never collide
  ATTACK_BACKOFF_AFTER_FAILS: 3,              // fails in window before backoff
  ATTACK_BACKOFF_WINDOW_MS: 5 * 60_000,
  ATTACK_BACKOFF_INTERVAL_MS: 3 * 60_000,     // bumped interval during backoff
  // boss probe: aligned UTC hours for when to fire a small-troop probe
  BOSS_PROBE_INTERVAL_MS: 4 * 60 * 60_000,   // 4h guard
  BOSS_PROBE_HOURS_UTC: [6, 12, 18, 0],       // aligned to common boss windows
  BOSS_PROBE_TROOPS: 5,                       // small payload so a reject doesn't burn army
  // claim sweep: periodic probe to catch unclaimable rewards
  CLAIM_SWEEP_INTERVAL_MS: 5 * 60_000,        // 5 min
  TOURNAMENT_CLAIM_PROBE_INTERVAL_MS: 10 * 60_000,  // 10 min
  // v1.1 features: spinner, army armoury, hero equip, traits, tools
  SPIN_INTERVAL_MS:        30 * 60_000,       // probe spinner every 30 min
  ARMOURY_INTERVAL_MS:     2 * 60_000,        // army eq (auto, priority)
  HERO_EQUIP_INTERVAL_MS:  3 * 60_000,        // hero helmet/armour (conditional)
  TRAIT_INTERVAL_MS:       2 * 60_000,        // learn traits (conditional)
  TOOL_INTERVAL_MS:        3 * 60_000,        // hero tools (conditional)
  RESERVE_COINS:           500,               // keep >=500 coins untouched for conditional features
  ARMOURY_MAX_WEAPON:      8,                 // server cap (Y2)
  ARMOURY_MAX_ARMOUR:      12,                // server cap (Fc)
  HERO_EQUIP_MAX:          8,                 // server cap (Ty)
  HERO_TOOLS:              ['sword', 'axe', 'pickaxe'],
  TRAIT_BUY_ORDER:         ['hardy','keen','brawler','ironhide','swift','gatherer','berserker','warlord','juggernaut','duelist'],
  SPINNER_COOLDOWN_MS:     12 * 60 * 60 * 1000,   // 12h (Z7)
  // memory safety
  MAX_LOG_FILE_BYTES: 50 * 1024 * 1024,      // rotate bot.log at 50MB
  MEMORY_CHECK_INTERVAL_MS: 30 * 60_000,      // log RSS every 30 min
  MEMORY_SOFT_RESTART_BYTES: 450 * 1024 * 1024, // 450MB → clean exit, systemd restarts
  // LOG_FILE / STATE_DIR / LABEL can be overridden by env when running
  // under multi.js orchestrator (one log/state dir per wallet instance).
  LOG_FILE: process.env.LOG_FILE || '/root/realm-rumble-bot/logs/bot.log',
  STATE_DIR: process.env.STATE_DIR || '/root/realm-rumble-bot/state',
  MAXED_BUILDINGS_FILE: (process.env.STATE_DIR || '/root/realm-rumble-bot/state') + '/maxed-buildings.json',
  INVALID_BUILD_COORDS_FILE: (process.env.STATE_DIR || '/root/realm-rumble-bot/state') + '/invalid-build-coords.json',
  TOURNAMENT_STATS_FILE: (process.env.STATE_DIR || '/root/realm-rumble-bot/state') + '/tournament-stats.json',
  LABEL: process.env.LABEL || 'bot',
  QUIET_MODE: process.env.QUIET === '1' || !process.stdout.isTTY,
};

// ─── Humanize layer (anti-pattern detection) ───────────────────────
// Makes timing/behavior look like a real player, not a bot.
// All actions get jittered intervals, occasional skips, variable
// batch sizes, "thinking" delays, and simulated sleep windows.
const HUMANIZE = {
  ENABLED:         true,
  JITTER:          0.35,    // ±35% on every interval
  SKIP_RATE:       0.08,    // 8% chance to skip a cycle entirely
  THINK_MIN:       700,     // "thinking" before decisions
  THINK_MAX:       3200,
  BURST_PAUSE_MIN: 1200,    // between actions in a burst
  BURST_PAUSE_MAX: 3500,
  BATCH_MIN:       1,       // variable train batch
  BATCH_MAX:       4,
  MISTAKE_RATE:    0.04,    // 4% suboptimal choice (weaker target, etc)
  DISTRACT_RATE:   0.005,  // 0.5% per tick — short, low-rate micro-pause
  DISTRACT_MIN:    25_000, // 25s
  DISTRACT_MAX:    90_000, // 90s
  // Simulated sleep windows (UTC). During window, bot pauses once
  // (cooldown: see _lastSleepWindowKey) instead of re-firing every tick.
  // Designed around server region: low-activity hours to look natural.
  SLEEP_WINDOWS:   [
    { startH: 4,  endH: 6.5, prob: 0.18 },  // 04:00–06:30 UTC, 18% per-tick chance (first fire wins)
  ],
  SLEEP_MIN:       8 * 60_000,  // 8 min — short nap, looks like a break
  SLEEP_MAX:       10 * 60_000, // 10 min cap per Dimzy 2026-06-20
};

const BUILD_COST = {
  house:          { wood: 60 },
  lumber_camp:    { wood: 80, food: 20 },
  farm:           { wood: 60 },
  gold_mine:      { wood: 100, stone: 40 },
  quarry:         { wood: 90, food: 30 },
  barracks:       { wood: 150, food: 50 },
  archery_range:  { wood: 175, gold: 25 },
  stable:         { wood: 200, gold: 100 },
  wall:           { stone: 60 },
  tower:          { stone: 110, wood: 40 },
  gatehouse:      { stone: 90, wood: 60 },
  market:         { wood: 175, stone: 50 },
  keep:           { wood: 300, stone: 400 },
  temple:         { wood: 220, stone: 180 },
};
const UPGRADE_MULT = 1.8;

// v1.1: coin-based cost formulas (mirror server-side; from RE of index-BNryvm51.js)
// Army weapon/armour: Q2(level) = round(40 * 1.7^level)
// Hero helmet/body:   J2(level) = round(35 * 1.65^level)
const ARMOURY_COST = (l) => Math.round(40 * Math.pow(1.7, l));
const HERO_EQUIP_COST = (l) => Math.round(35 * Math.pow(1.65, l));
// Tool cost formula not exposed in bundle — best-effort, server validates.
// Spinner cooldown is server-side (Z7 = 12h).

fs.mkdirSync(path.dirname(CFG.LOG_FILE), { recursive: true });
fs.mkdirSync(CFG.STATE_DIR, { recursive: true });
function ts() { return new Date().toISOString().replace('T', ' ').slice(0, 19); }
function log(level, msg) {
  const line = `[${ts()}] ${level.padEnd(5)} ${msg}`;
  if (!CFG.QUIET_MODE) console.log(line);
  try {
    // track bytes for log rotation; sync write also acts as a natural
    // rate limiter on bursts
    const buf = line + '\n';
    S.logBytesWritten += buf.length;
    fs.appendFileSync(CFG.LOG_FILE, buf);
    if (S.logBytesWritten >= CFG.MAX_LOG_FILE_BYTES) rotateLog();
  } catch (_) {}
}

// Log rotation: move current → .old (overwrite), start fresh. Single
// generation — systemd captures stdout in journal anyway.
function rotateLog() {
  try {
    fs.renameSync(CFG.LOG_FILE, CFG.LOG_FILE + '.old');
    S.logBytesWritten = 0;
    STATS.logRotations++;
    log('INFO', `log rotated (${CFG.LABEL})`);
  } catch (e) {
    // If rename failed (file in use), try copy+truncate
    try {
      const data = fs.readFileSync(CFG.LOG_FILE);
      fs.writeFileSync(CFG.LOG_FILE + '.old', data);
      fs.truncateSync(CFG.LOG_FILE, 0);
      S.logBytesWritten = 0;
      STATS.logRotations++;
    } catch (_) {}
  }
}

// Memory watch: log RSS every 30 min, soft-restart at cap so systemd
// brings the bot back clean
function getRSS() {
  return process.memoryUsage().rss;
}
function checkMemory() {
  const now = Date.now();
  if (now - S.lastMemoryCheckAt < CFG.MEMORY_CHECK_INTERVAL_MS) return;
  S.lastMemoryCheckAt = now;
  const rss = getRSS();
  const mb = Math.round(rss / 1024 / 1024);
  log('INFO', `rss=${mb}MB heap=${Math.round(process.memoryUsage().heapUsed/1024/1024)}MB`);
  if (rss >= CFG.MEMORY_SOFT_RESTART_BYTES) {
    STATS.memoryRestarts++;
    log('WARN', `rss ${mb}MB >= ${CFG.MEMORY_SOFT_RESTART_BYTES/1024/1024}MB — exiting for clean restart`);
    process.exit(0);  // systemd restarts within 5s via loop-foreground.sh
  }
  // Best-effort GC if --expose-gc was passed
  if (typeof global.gc === 'function') {
    try { global.gc(); } catch (_) {}
  }
}

// Persistent state: load maxed buildings + invalid build coords
function loadState() {
  try {
    const data = JSON.parse(fs.readFileSync(CFG.MAXED_BUILDINGS_FILE, 'utf8'));
    S.maxedBuildings = new Set(data);
  } catch (_) { /* fresh */ }
  try {
    const data = JSON.parse(fs.readFileSync(CFG.INVALID_BUILD_COORDS_FILE, 'utf8'));
    S.invalidBuildCoords = new Set(data);
  } catch (_) { /* fresh */ }
}
function saveMaxedBuildings() {
  try { fs.writeFileSync(CFG.MAXED_BUILDINGS_FILE, JSON.stringify([...S.maxedBuildings])); } catch (_) {}
}
function saveInvalidBuildCoords() {
  try { fs.writeFileSync(CFG.INVALID_BUILD_COORDS_FILE, JSON.stringify([...S.invalidBuildCoords])); } catch (_) {}
}
function loadTournamentStats() {
  try {
    const d = JSON.parse(fs.readFileSync(CFG.TOURNAMENT_STATS_FILE, 'utf8'));
    if (Array.isArray(d.history)) S._tournamentHistory = d.history.slice(-20);
    if (typeof d.lastResult === 'string') S._tournamentLastResult = d.lastResult;
    if (typeof d.lastResultAt === 'number') S._tournamentLastResultAt = d.lastResultAt;
    if (d.lastResult === 'loss') S._tournamentLossCooldownUntil = Date.now() + 2 * 60 * 60 * 1000; // 2h cooldown after loss
  } catch (_) {}
}
function saveTournamentStats() {
  try {
    fs.writeFileSync(CFG.TOURNAMENT_STATS_FILE, JSON.stringify({
      history: S._tournamentHistory.slice(-20),
      lastResult: S._tournamentLastResult,
      lastResultAt: S._tournamentLastResultAt,
      joined: STATS.tournamentJoins,
      wins: S._tournamentHistory.filter(r => r === 'win').length,
      losses: S._tournamentHistory.filter(r => r === 'loss').length,
    }, null, 2));
  } catch (_) {}
}
let _maxedMtime = 0, _invalidMtime = 0;
function maybeReloadState() {
  // Hot-reload blacklist files so manual edits / external scripts take effect.
  // Only reloads when file mtime changes — cheap.
  for (const [file, key, mtimeKey] of [
    [CFG.MAXED_BUILDINGS_FILE, 'maxedBuildings', '_maxedMtime'],
    [CFG.INVALID_BUILD_COORDS_FILE, 'invalidBuildCoords', '_invalidMtime'],
  ]) {
    try {
      const st = fs.statSync(file);
      const m = st.mtimeMs;
      if (m > S[mtimeKey]) {
        S[key] = new Set(JSON.parse(fs.readFileSync(file, 'utf8')));
        S[mtimeKey] = m;
      }
    } catch (_) {}
  }
}

const S = {
  token: null, empireId: null, userId: null, sock: null, snap: null,
  lastTrainAt: 0, lastAttackAt: 0, lastUpgradeAt: 0, lastGatherAt: 0,
  lastBuildAt: 0,
  lastBossAt: 0, lastQuestAt: 0, lastEquipAt: 0, lastTournamentAt: 0,
  lastTournamentClaimAt: 0,
  // v1.1: 5 new features
  lastSpinAt: 0,
  lastArmouryAt: 0,
  lastHeroEquipAt: 0,
  lastTraitAt: 0,
  lastToolAt: 0,
  _lastTournamentId: null,      // for win-flag reset on new tournament
  _loggedLastWin: false,
  _tournamentHistory: [],        // ['win', 'loss', ...] — last 20 tournaments
  _tournamentLastResult: null,    // 'win' | 'loss' | null
  _tournamentLastResultAt: 0,     // timestamp of last detected result
  _tournamentLossCooldownUntil: 0, // skip tournament joins until this timestamp
  _lastSeenChampionAt: 0,           // for new-result detection
  _maxedMtime: 0,
  _invalidMtime: 0,
  tokenExpired: false,             // true during WS reconnect — pauses all actions
  startedAt: Date.now(),
  dailyClaimAttempted: new Set(),
  maxedBuildings: new Set(),     // buildingIds that returned "Already at maximum level"
  invalidBuildCoords: new Set(), // "wx,wy" strings that the server rejected
  lastTargets: [],               // recent attack targets to rotate
  lastUpgradeBuildingId: null,   // for toast correlation
  lastBuildCoord: null,          // for toast correlation
  // target rotation + cooldown tracking
  recentAttackTargets: new Map(), // id → timestamp (TTL = ATTACK_TARGET_RECENT_TTL_MS)
  lastAttackSentAt: 0,           // floor for self-cooldown
  cooldownFails: [],             // timestamps of "too recently" toasts (sliding window)
  bossProbedHours: new Set(),    // UTC hours we've already probed this UTC day
  lastBossProbeAt: 0,            // last probe timestamp
  lastClaimSweepAt: 0,           // last claim sweep
  lastTournamentClaimProbeAt: 0, // last claim probe
  lastMemoryCheckAt: 0,          // last RSS log
  logBytesWritten: 0,            // estimate bytes written since last rotation
  backoffActiveUntil: 0,         // if > now, ATTACK_INTERVAL_MS is bumped
};

const STATS = {
  trains: 0, attacks: 0, upgrades: 0, gathers: 0, builds: 0, dailyClaims: 0,
  bossAttacks: 0, questClaims: 0, equips: 0, tournamentJoins: 0,
 tournamentClaims: 0,
 ageAdvances: 0,
 // v1.1: 5 new features
 spins: 0,                // spinner:spin attempts
 armouryUpgrades: 0,      // buyArmoury weapon/armour for units
 heroEquips: 0,           // buyArmoury helmet/heroArmour
 traitsLearned: 0,        // buyTrait success
 toolUpgrades: 0,         // upgradeTool success
 // extended metrics
  attackCooldownFails: 0,    // times we hit server-side cooldown
  bossProbes: 0,             // boss probe attempts (success or fail)
  bossProbeRejects: 0,       // boss probe rejected by server
  claimSweeps: 0,            // claim sweep count
  equipProbes: 0,            // relic equip attempts
  tournClaimProbes: 0,       // tournament claim probes
  dailyClaimProbes: 0,       // daily claim probes
  memoryRestarts: 0,         // times we exited for memory > soft cap
  logRotations: 0,           // times we rotated bot.log
};

loadState(); // Run after S is initialized
loadTournamentStats(); // Restore prior tournament history + cooldown

const http = createHttp();
async function api(method, p, body) { const r = await http.request(method, p, body); return r.data; }

// ─── Population calc (matches /tmp/rr_bundle.js formula) ─────────
const POP_BASE = { town_center: 8, house: 6, keep: 10, temple: 4, wonder: 30 };
function popAt(type, level) {
  return POP_BASE[type] ? Math.round(POP_BASE[type] * (1 + (level - 1) * 0.5)) : 0;
}
function popCap(empire) {
  let c = 0;
  for (const b of (empire.buildings || [])) c += popAt(b.type, b.level);
  return c;
}
function popUsed(empire) {
  let u = 0;
  for (const [k, v] of Object.entries(empire.army || {})) {
    if (k === 'knight') u += v * 2; else u += v;
  }
  for (const tq of (empire.trainQueue || [])) u += tq.quantity;
  return u;
}

const totalArmy = (a) => (a.villager + a.spearman + a.archer + a.knight);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = (min, max) => min + Math.random() * (max - min);

// ─── Humanize helpers ───────────────────────────────────────────────
function jitter(ms) {
  if (!HUMANIZE.ENABLED) return ms;
  const j = ms * HUMANIZE.JITTER;
  return Math.max(200, ms + rand(-j, j));
}
function shouldSkip(rate = HUMANIZE.SKIP_RATE) {
  if (S.tokenExpired) return true;  // pause all actions while reconnecting
  return HUMANIZE.ENABLED && Math.random() < rate;
}
async function humanThink() {
  if (!HUMANIZE.ENABLED) return;
  await sleep(rand(HUMANIZE.THINK_MIN, HUMANIZE.THINK_MAX));
}
async function burstPause() {
  await sleep(rand(HUMANIZE.BURST_PAUSE_MIN, HUMANIZE.BURST_PAUSE_MAX));
}
function humanBatch() {
  // Weighted: 1 (40%), 2 (30%), 3 (20%), 4 (10%)
  const r = Math.random();
  if (r < 0.4) return 1;
  if (r < 0.7) return 2;
  if (r < 0.9) return 3;
  return 4;
}
// Sleep window cooldown: identifies which window we last fired in so we
// don't re-trigger inside the same window. Resets when we leave all windows.
let _lastSleepWindowKey = null;
function currentSleepWindowKey() {
  if (!HUMANIZE.ENABLED) return null;
  const h = new Date().getUTCHours() + new Date().getUTCMinutes() / 60;
  for (const w of HUMANIZE.SLEEP_WINDOWS) {
    if (h >= w.startH && h < w.endH) return `${w.startH}-${w.endH}`;
  }
  return null;
}
function isSleepTime() {
  if (!HUMANIZE.ENABLED) return false;
  const key = currentSleepWindowKey();
  if (!key) { _lastSleepWindowKey = null; return false; }   // outside any window — reset cooldown
  if (_lastSleepWindowKey === key) return false;            // already slept in this window
  const w = HUMANIZE.SLEEP_WINDOWS.find(x => `${x.startH}-${x.endH}` === key);
  return Math.random() < w.prob;
}
function markSleepFired() { _lastSleepWindowKey = currentSleepWindowKey(); }
async function maybeDistracted() {
  if (!HUMANIZE.ENABLED) return false;
  if (Math.random() < HUMANIZE.DISTRACT_RATE) {
    const ms = rand(HUMANIZE.DISTRACT_MIN, HUMANIZE.DISTRACT_MAX);
    log('IDLE', `distracted — pausing ${Math.round(ms/1000)}s`);
    await sleep(ms);
    return true;
  }
  return false;
}

async function emitSafe(name, payload) {
  if (!S.sock || !S.sock.connected) return false;
  try { S.sock.emit(name, payload); return true; }
  catch (e) { log('WARN', `emit ${name} failed: ${e.message}`); return false; }
}

// ─── Target rotation + cooldown tracking ─────────────────────────
//
// Recent target map prunes itself on every read. No timer-based cleanup
// (avoids adding another async loop).
function pruneRecentTargets() {
  const cutoff = Date.now() - CFG.ATTACK_TARGET_RECENT_TTL_MS;
  for (const [id, ts] of S.recentAttackTargets) {
    if (ts < cutoff) S.recentAttackTargets.delete(id);
  }
}
function markTargetHit(id) {
  S.recentAttackTargets.set(id, Date.now());
}
function isTargetRecent(id) {
  return S.recentAttackTargets.has(id);
}
// Sliding window of cooldown-fail timestamps. Bump backoff if window count > threshold.
function recordCooldownFail() {
  const now = Date.now();
  S.cooldownFails.push(now);
  STATS.attackCooldownFails++;
  // Prune
  const cutoff = now - CFG.ATTACK_BACKOFF_WINDOW_MS;
  while (S.cooldownFails.length && S.cooldownFails[0] < cutoff) S.cooldownFails.shift();
  // Bump backoff
  if (S.cooldownFails.length >= CFG.ATTACK_BACKOFF_AFTER_FAILS) {
    S.backoffActiveUntil = now + CFG.ATTACK_BACKOFF_INTERVAL_MS;
    log('WARN', `cooldown fails x${S.cooldownFails.length} in 5m — backing off attacks for ${CFG.ATTACK_BACKOFF_INTERVAL_MS/1000}s`);
  }
}
function effectiveAttackInterval() {
  // While backoff active, return the bumped interval
  if (Date.now() < S.backoffActiveUntil) return CFG.ATTACK_BACKOFF_INTERVAL_MS;
  return CFG.ATTACK_INTERVAL_MS;
}

// ─── Actions ───────────────────────────────────────────────────────

async function actionTrain() {
  if (Date.now() - S.lastTrainAt < jitter(CFG.TRAIN_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const tq = e.trainQueue || [];
  if (tq.length > 0) return;

  const army = e.army || { villager: 0, spearman: 0, archer: 0, knight: 0 };
  const cap = popCap(e);
  const used = popUsed(e);
  const free = cap - used;
  if (free < 1) return;

  // Priority: villager if <MAX_VILLAGER, else spearman up to MAX_SPEARMAN
  let unit, building, cost;
  if ((army.villager || 0) < CFG.MAX_VILLAGER) {
    unit = 'villager';
    building = 'town_center';
    cost = { food: 50 };
    if (!e.buildings.some(b => b.type === 'town_center' && !b.job)) return;
  } else if ((army.spearman || 0) < CFG.MAX_SPEARMAN || totalArmy(army) < 90) {
    unit = 'spearman';
    building = 'barracks';
    cost = { food: 35, wood: 25 };
    if (!e.buildings.some(b => b.type === 'barracks' && !b.job)) return;
  } else {
    return;
  }

  for (const [k, v] of Object.entries(cost)) {
    if ((e.resources[k] || 0) < v + CFG.RESERVE_PER_RESOURCE) return;
  }
  await humanThink();
  // Variable batch: real players train 1-4 at a time, not always 1
  const qty = Math.min(humanBatch(), free);
  if (await emitSafe('train', { building, unit, quantity: qty })) {
    S.lastTrainAt = Date.now();
    STATS.trains++;
    log('TRAIN', `${unit}@${building} ×${qty} (free=${free}, cap=${cap})`);
    await burstPause();
  }
}

async function actionAttack() {
  if (Date.now() - S.lastAttackAt < jitter(effectiveAttackInterval())) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  // self-cooldown floor — server is ~60s, we wait 70s to never collide
  if (Date.now() - S.lastAttackSentAt < CFG.ATTACK_MIN_SEND_INTERVAL_MS) return;
  const e = S.snap.empire;
  const outgoing = e.outgoingMarches || e.marches || [];
  if (outgoing.length > 0) return;
  const army = e.army || { villager: 0, spearman: 0, archer: 0, knight: 0 };
  if (totalArmy(army) < CFG.MIN_ARMY_TO_ATTACK) return;
  if ((army.spearman || 0) < CFG.MIN_SPEARMAN_TO_ATTACK) return;
  // Need safe reserve: keep MIN_RESERVE_SPEARMEN at home
  const sendable = army.spearman - CFG.MIN_RESERVE_SPEARMEN;
  if (sendable < CFG.MIN_SEND_FOR_ATTACK) return;

  await humanThink();
  const r = await api('GET', '/api/empires');
  if (!r?.ok || !r.rows) return;
  // prune recent-target map before reading candidates
  pruneRecentTargets();
  // Prefer bots, sorted by power ascending (weakest first)
  const candidates = r.rows
    .filter(t => t.isBot && t.id !== e.id && t.power > 0)
    .filter(t => !isTargetRecent(t.id))
    .sort((a, b) => a.power - b.power);
  if (candidates.length === 0) {
    // All bots are on cooldown — fall back to oldest-recent target so we still raid
    const fallback = r.rows
      .filter(t => t.isBot && t.id !== e.id && t.power > 0)
      .sort((a, b) => a.power - b.power);
    if (fallback.length === 0) { log('ATTACK', 'no bot targets'); return; }
    log('ATTACK', 'all candidates on cooldown — falling back to weakest bot');
    return doAttack(fallback[0], sendable, e);
  }
  // Pick weak target: power < ours but > 30% of ours (avoid zero-power + too strong)
  const myPower = e.power || 0;
  const goodTarget = candidates.find(t => t.power <= myPower && t.power >= myPower * 0.3)
                  || candidates.find(t => t.power <= myPower * 1.5)
                  || candidates[0];
  // MISTAKE_RATE: occasionally pick a suboptimal target (real players mis-click)
  const target = (HUMANIZE.ENABLED && Math.random() < HUMANIZE.MISTAKE_RATE)
    ? candidates[Math.floor(Math.random() * Math.min(3, candidates.length))]
    : goodTarget;

  doAttack(target, sendable, e);
}

async function doAttack(target, sendable, e) {
  const sendN = Math.min(sendable, CFG.ATTACK_MAX_TROOPS_PER_RAID);
  if (await emitSafe('attack', {
    targetEmpireId: target.id,
    units: { spearman: sendN },
  })) {
    S.lastAttackAt = Date.now();
    S.lastAttackSentAt = Date.now();
    markTargetHit(target.id);   // blacklist for ATTACK_TARGET_RECENT_TTL_MS
    STATS.attacks++;
    log('ATTACK', `→ ${target.name} (${target.power}p) with ${sendN} spearmen`);
  }
}

async function actionUpgrade() {
  if (Date.now() - S.lastUpgradeAt < jitter(CFG.UPGRADE_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  maybeReloadState();
  const e = S.snap.empire;
  const idleBuildings = e.buildings.filter(b => !b.job);
  if (idleBuildings.length === 0) return;

  const priorityType = (t) => {
    if (t === 'house') return 0;
    if (t === 'barracks') return 1;
    if (['lumber_camp', 'farm', 'gold_mine', 'quarry'].includes(t)) return 2;
    if (t === 'town_center') return 3;
    if (['wall', 'tower'].includes(t)) return 4;
    return 5;
  };
  const candidates = idleBuildings
    .filter(b => BUILD_COST[b.type])
    .filter(b => !S.maxedBuildings.has(b.id))   // skip known-maxed
    .sort((a, b) => {
      const pa = priorityType(a.type);
      const pb = priorityType(b.type);
      return pa - pb || a.level - b.level;
    });

  for (const b of candidates) {
    const base = BUILD_COST[b.type];
    const costMult = Math.pow(UPGRADE_MULT, b.level);
    const cost = {};
    let affordable = true;
    for (const [k, v] of Object.entries(base)) {
      cost[k] = Math.ceil(v * costMult);
      if ((e.resources[k] || 0) < cost[k] + CFG.RESERVE_PER_RESOURCE) { affordable = false; break; }
    }
    if (!affordable) continue;
    await humanThink();
    S.lastUpgradeBuildingId = b.id;   // for toast correlation
    if (await emitSafe('upgrade', { buildingId: b.id })) {
      S.lastUpgradeAt = Date.now();
      STATS.upgrades++;
      log('UPGRADE', `${b.type} L${b.level}→L${b.level + 1} (cost=${JSON.stringify(cost)})`);
      return;
    }
  }
}

// ─── actionBuild: place missing resource buildings ─────────────────
// Strategy: scan existing buildings, find empty tiles adjacent to same-type
// clusters, build resource buildings that are currently under-represented.
const BUILD_PRIORITY = [
  // Lower number = higher priority. Resource buildings first (we have 0 of some).
  'lumber_camp', 'farm', 'gold_mine', 'quarry',
  // Then defense/military enablers
  'tower', 'wall', 'barracks',
  // Then pop cap
  'house',
  // Last — uncertain return
  'archery_range', 'stable', 'temple', 'keep', 'market', 'wonder', 'gatehouse',
];

function findBuildCandidates(e) {
  // Map existing buildings by type and (wx,wy) for adjacency
  const occupied = new Set(e.buildings.map(b => `${b.wx},${b.wy}`));
  const byType = {};
  for (const b of e.buildings) {
    byType[b.type] = byType[b.type] || [];
    byType[b.type].push({ x: b.wx, y: b.wy });
  }
  // Decide which type to build: lowest-count type in priority order
  const counts = {};
  for (const t of BUILD_PRIORITY) counts[t] = (byType[t] || []).length;
  let wantType = null;
  for (const t of BUILD_PRIORITY) {
    if ((counts[t] || 0) === 0) { wantType = t; break; }  // missing type — build first
  }
  if (!wantType) {
    // All types exist — pick the one with fewest that we can afford to grow
    wantType = BUILD_PRIORITY.find(t => (counts[t] || 0) < 15) || 'lumber_camp';
  }
  // Find empty tile adjacent to ANY existing building (prefer near same type if any)
  const sameType = byType[wantType] || [];
  const pool = sameType.length > 0 ? sameType : e.buildings.map(b => ({ x: b.wx, y: b.wy }));
  const candidates = [];
  for (const anchor of pool) {
    for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]) {
      const wx = anchor.x + dx, wy = anchor.y + dy;
      const key = `${wx},${wy}`;
      if (occupied.has(key)) continue;
      if (S.invalidBuildCoords.has(key)) continue;
      candidates.push({ wx, wy });
    }
  }
  // Shuffle (or shuffle-adjacent) so we don't always pick the first slot
  // Prefer candidates near same-type cluster if any
  if (sameType.length > 0) {
    candidates.sort((a, b) => {
      const da = Math.min(...sameType.map(s => Math.abs(s.x - a.wx) + Math.abs(s.y - a.wy)));
      const db = Math.min(...sameType.map(s => Math.abs(s.x - b.wx) + Math.abs(s.y - b.wy)));
      return da - db;
    });
  } else {
    // No same-type anchor — pick random empty adjacent
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
    }
  }
  return { wantType, candidates: candidates.slice(0, 8) };  // top 8 candidates
}

async function actionBuild() {
  if (!CFG.BUILD_ENABLED) return;
  if (Date.now() - S.lastBuildAt < jitter(CFG.BUILD_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  maybeReloadState();
  const e = S.snap.empire;
  if (e.ageUpCompletesAt) return;  // wait for age-up to finish

  const { wantType, candidates } = findBuildCandidates(e);
  if (candidates.length === 0) {
    log('BUILD', `no valid coord for ${wantType} (all adjacent tiles occupied/blacklisted)`);
    return;
  }

  const base = BUILD_COST[wantType];
  if (!base) return;
  // Affordability check: must keep BUILD_BUDGET_PER_RESOURCE of each
  for (const [k, v] of Object.entries(base)) {
    if ((e.resources[k] || 0) < v + CFG.BUILD_BUDGET_PER_RESOURCE) {
      log('BUILD', `skip ${wantType}: ${k} budget short (have ${e.resources[k]}, need ${v + CFG.BUILD_BUDGET_PER_RESOURCE})`);
      return;
    }
  }

  await humanThink();
  const c = candidates[Math.floor(Math.random() * Math.min(3, candidates.length))];
  S.lastBuildCoord = c;
  if (await emitSafe('build', { type: wantType, wx: c.wx, wy: c.wy })) {
    S.lastBuildAt = Date.now();
    STATS.builds++;
    log('BUILD', `${wantType} at (${c.wx},${c.wy})`);
  }
}

async function actionGather() {
  if (Date.now() - S.lastGatherAt < jitter(CFG.GATHER_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const min = Math.min(...Object.values(e.resources).filter(v => typeof v === 'number'));
  if (min > 1500) return;
  const resource = Object.entries(e.resources)
    .filter(([k]) => ['wood', 'food', 'gold', 'stone'].includes(k))
    .sort((a, b) => a[1] - b[1])[0][0];
  if (await emitSafe('gather', { resource })) {
    S.lastGatherAt = Date.now();
    STATS.gathers++;
    log('GATHER', resource);
  }
}

async function actionBoss() {
  if (Date.now() - S.lastBossAt < jitter(CFG.BOSS_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const boss = S.snap.boss;
  if (!boss || boss.status !== 'alive' || !boss.alive) return;
  const outgoing = e.outgoingMarches || e.marches || [];
  if (outgoing.length > 0) return;
  if (totalArmy(e.army) < 30) return;
  if ((e.army.spearman || 0) < 15) return;
  if ((boss.yourCooldownMs || 0) > 0) return;

  await humanThink();
  const sendN = Math.min(20, Math.floor((e.army.spearman || 0) / 2));
  if (await emitSafe('attackBoss', { units: { spearman: sendN } })) {
    S.lastBossAt = Date.now();
    STATS.bossAttacks++;
    log('BOSS', `→ ${boss.name} (${boss.hp}/${boss.maxHp}) with ${sendN} spearmen`);
  }
}

// Boss probe: fires even when S.snap.boss is missing. Aligned to UTC hours
// (00/06/12/18) so we hit known active windows. Tiny troops (5) so a
// rejected probe doesn't burn the army.
async function actionBossProbe() {
  if (Date.now() - S.lastBossProbeAt < CFG.BOSS_PROBE_INTERVAL_MS) return;
  if (!S.sock || !S.sock.connected) return;
  const e = S.snap?.empire;
  if (!e) return;
  const outgoing = e.outgoingMarches || e.marches || [];
  if (outgoing.length > 0) return;
  if ((e.army?.spearman || 0) < 20) return;   // need some buffer for probe
  // Only fire at aligned hours (so we don't spam)
  const hour = new Date().getUTCHours();
  if (!CFG.BOSS_PROBE_HOURS_UTC.includes(hour)) return;
  // Track which hours we've probed today (UTC) to avoid double-firing within an hour
  const todayKey = new Date().toISOString().slice(0, 10);
  const key = `${todayKey}-${hour}`;
  if (S.bossProbedHours.has(key)) return;

  S.bossProbedHours.add(key);
  // Prune old keys (keep today + yesterday)
  for (const k of [...S.bossProbedHours]) {
    if (!k.startsWith(todayKey)) S.bossProbedHours.delete(k);
  }

  await humanThink();
  STATS.bossProbes++;
  S.lastBossProbeAt = Date.now();
  const sendN = CFG.BOSS_PROBE_TROOPS;
  log('BOSS', `probe (${sendN} spearmen) — checking if boss active at ${hour}UTC`);
  if (await emitSafe('attackBoss', { units: { spearman: sendN } })) {
    log('BOSS', `probe accepted — boss may be active`);
  }
}

async function actionClaimQuest() {
  if (Date.now() - S.lastQuestAt < jitter(CFG.QUEST_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const claimable = (S.snap.empire.quests || []).filter(q => q.completed && !q.claimed);
  if (claimable.length === 0) return;
  for (const q of claimable) {
    log('QUEST', `claim ${q.questId}`);
    await emitSafe('claimQuest', { questId: q.questId });
    await sleep(800);
    STATS.questClaims++;
  }
  S.lastQuestAt = Date.now();
}

async function actionClaimDaily() {
  if (Date.now() - S.lastQuestAt < jitter(CFG.QUEST_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  if (!S.sock || !S.sock.connected) return;
  S.sock.emit('daily:get');
  S.lastQuestAt = Date.now();
}

// Claim sweep: every 5 min, force probes for daily / equip / tournament
// claim. The per-action functions only fire when the S.snap fields are
// present; this sweep emits the probe events unconditionally so we catch
// servers that don't include the data in the snapshot.
async function actionClaimSweep() {
  if (Date.now() - S.lastClaimSweepAt < CFG.CLAIM_SWEEP_INTERVAL_MS) return;
  // 70% chance to actually sweep (skip if humanize wants a micro-pause)
  if (shouldSkip(0.3)) return;
  if (!S.snap) return;
  if (!S.sock || !S.sock.connected) return;
  S.lastClaimSweepAt = Date.now();
  STATS.claimSweeps++;
  // 1) Daily quest probe
  S.sock.emit('daily:get');
  STATS.dailyClaimProbes++;
  await sleep(300);
  // 2) Tournament claim probe (relaxed — try even if canClaim flag is missing)
  const t = S.snap.tournament;
  if (t && t.id) {
    if (Date.now() - S.lastTournamentClaimProbeAt > CFG.TOURNAMENT_CLAIM_PROBE_INTERVAL_MS) {
      S.lastTournamentClaimProbeAt = Date.now();
      STATS.tournClaimProbes++;
      // Best-effort: if canClaim or unclaimedPrize or claimable, try; else skip silently
      if (t.canClaim || t.unclaimedPrize || t.claimable || t.prizeAvailable) {
        await emitSafe('tournament:claim', { tournamentId: t.id });
        STATS.tournamentClaims++;
        log('TOURN', `sweep claim from ${t.id}`);
      }
    }
  }
  // 3) Equip sweep — if there are unequipped relics, try equip
  const inv = S.snap.inventory || [];
  const slotsOpen = CFG.RELIC_EQUIP_SLOTS - inv.filter(i => i.equipped).length;
  if (slotsOpen > 0) {
    const candidates = inv
      .filter(i => (i.canEquip ?? true) && !i.equipped && !i.listed)
      .sort((a, b) => RELIC_SCORE(b.effect || '') - RELIC_SCORE(a.effect || ''))
      .slice(0, slotsOpen);
    for (const r of candidates) {
      STATS.equipProbes++;
      log('EQUIP', `sweep ${r.name} (${r.effect || '?'})`);
      await emitSafe('market:equip', { instanceId: r.instanceId });
      await sleep(400);
    }
  }
}

const RELIC_SCORE = (effect) => {
  let s = 0;
  if (effect.includes('+50 power')) s += 100;
  if (effect.includes('+10% gather')) s += 30;
  if (effect.includes('+8% speed')) s += 20;
  if (effect.includes('+6% gather')) s += 10;
  if (effect.includes('+4% speed')) s += 8;
  if (effect.includes('+4% gather')) s += 6;
  return s;
};
async function actionEquipRelics() {
  if (Date.now() - S.lastEquipAt < jitter(CFG.EQUIP_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const inv = S.snap.inventory || [];
  const equipped = inv.filter(i => i.equipped);
  if (equipped.length >= CFG.RELIC_EQUIP_SLOTS) return;
  const slotsOpen = CFG.RELIC_EQUIP_SLOTS - equipped.length;
  const candidates = inv
    .filter(i => i.canEquip && !i.equipped && !i.listed)
    .sort((a, b) => RELIC_SCORE(b.effect) - RELIC_SCORE(a.effect))
    .slice(0, slotsOpen);
  for (const r of candidates) {
    log('EQUIP', `${r.name} (${r.effect})`);
    await emitSafe('market:equip', { instanceId: r.instanceId });
    await sleep(800);
    STATS.equips++;
  }
  S.lastEquipAt = Date.now();
}

// ─── v1.1 features: spinner, army armoury, hero equip, traits, tools ─────
//
// All 5 features cost `e.coins` (raid currency), not resources.
// "Conditional" features (3, 4, 5) require coins > RESERVE_COINS before spending.

// 1) Spinner Wheel — free spin every 12h (server-enforced Z7 = 43_200_000 ms).
//    One emit per cycle, then wait for `spinner:result` event (handled below).
async function actionSpin() {
  if (Date.now() - S.lastSpinAt < jitter(CFG.SPIN_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  if (!S.sock || !S.sock.connected) return;

  // Cheap local cooldown check via snap state (server is authoritative)
  const spinnerState = S.snap.spinner || S.snap.empire?.spinner || {};
  const lastSpin = Number(spinnerState.lastSpinAt) || 0;
  if (lastSpin > 0 && Date.now() < lastSpin + CFG.SPINNER_COOLDOWN_MS) {
    // Server says not ready — update timer to avoid re-checking every tick
    S.lastSpinAt = Date.now();
    return;
  }

  await humanThink();
  if (await emitSafe('spinner:spin')) {
    S.lastSpinAt = Date.now();
    STATS.spins++;
    log('SPIN', '→ spinned (awaiting result)');
  }
}

// 2) Army Armoury — upgrade weapon/armour for spearman/archer/knight.
//    Auto, priority (Dimzy 2026-06-22: "Upgrade Army Equipment").
//    Skips villager (defenders — armoury mostly affects attacking units).
async function actionArmoury() {
  if (Date.now() - S.lastArmouryAt < jitter(CFG.ARMOURY_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const a = e.armoury || { weapon: {}, armour: {} };
  const coins = e.coins || 0;
  const units = ['spearman', 'archer', 'knight'];   // skip villager

  // Round-robin: alternate between weapon and armour across units so we
  // don't always pile into the same unit's weapon first.
  const tasks = [];
  for (const unit of units) {
    tasks.push({ unit, kind: 'weapon' });
    tasks.push({ unit, kind: 'armour' });
  }

  for (const { unit, kind } of tasks) {
    const cap = kind === 'weapon' ? CFG.ARMOURY_MAX_WEAPON : CFG.ARMOURY_MAX_ARMOUR;
    const lvl = (a[kind] && a[kind][unit]) || 0;
    if (lvl >= cap) continue;
    const cost = ARMOURY_COST(lvl);
    if (coins < cost) continue;
    await humanThink();
    if (await emitSafe('buyArmoury', { kind, unit })) {
      STATS.armouryUpgrades++;
      log('ARMOURY', `${unit} ${kind} L${lvl}→L${lvl + 1} (cost=${cost} coins)`);
      S.lastArmouryAt = Date.now();
      return;
    }
  }
  // No affordable upgrade — bump timer to avoid re-trying every tick
  S.lastArmouryAt = Date.now();
}

// 3) Hero Equipment — helmet + body armour (Dimzy: "If have more Gold").
//    Conditional: only buy if coins - cost > RESERVE_COINS.
async function actionHeroEquip() {
  if (Date.now() - S.lastHeroEquipAt < jitter(CFG.HERO_EQUIP_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const a = e.armoury || {};
  const spendable = (e.coins || 0) - CFG.RESERVE_COINS;
  if (spendable < 50) { S.lastHeroEquipAt = Date.now(); return; }   // nothing affordable

  for (const kind of ['helmet', 'heroArmour']) {
    const lvl = a[kind] || 0;
    if (lvl >= CFG.HERO_EQUIP_MAX) continue;
    const cost = HERO_EQUIP_COST(lvl);
    if (spendable < cost) continue;
    await humanThink();
    if (await emitSafe('buyArmoury', { kind })) {
      STATS.heroEquips++;
      log('HEROEQ', `${kind} L${lvl}→L${lvl + 1} (cost=${cost}, reserve=${CFG.RESERVE_COINS})`);
      S.lastHeroEquipAt = Date.now();
      return;
    }
  }
  S.lastHeroEquipAt = Date.now();
}

// 4) Learn Traits — buy unlearned traits in CFG.TRAIT_BUY_ORDER.
//    Free traits (hardy/keen/brawler) always grab; paid ones gated by RESERVE_COINS.
async function actionLearnTrait() {
  if (Date.now() - S.lastTraitAt < jitter(CFG.TRAIT_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const have = new Set(e.traits || []);
  const coins = e.coins || 0;

  for (const id of CFG.TRAIT_BUY_ORDER) {
    if (have.has(id)) continue;
    // Server validates cost — we don't have per-trait price in our snapshot.
    // Just try; if it's paid and we lack coins, server will reject (and we
    // log it, then move on). Reserve is enforced by NOT touching coins < RESERVE_COINS.
    if (coins < CFG.RESERVE_COINS && !isFreeTrait(id)) continue;   // skip paid under reserve
    await humanThink();
    if (await emitSafe('buyTrait', { traitId: id })) {
      STATS.traitsLearned++;
      log('TRAIT', `learned ${id}`);
      S.lastTraitAt = Date.now();
      return;
    }
  }
  S.lastTraitAt = Date.now();
}

// Free traits from RE — always safe to grab (cost: 0)
const FREE_TRAITS = new Set(['hardy', 'keen', 'brawler']);
function isFreeTrait(id) { return FREE_TRAITS.has(id); }

// 5) Upgrade Tools — sword/axe/pickaxe for the hero (Dimzy: "If Have Gold").
//    Cost formula not exposed in bundle — best-effort, server validates.
//    Priority: sword (combat damage) > axe (gather food/wood) > pickaxe (gather stone).
async function actionUpgradeTool() {
  if (Date.now() - S.lastToolAt < jitter(CFG.TOOL_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const e = S.snap.empire;
  const hero = e.hero;
  if (!hero) return;
  const tools = hero.tools || {};
  const spendable = (e.coins || 0) - CFG.RESERVE_COINS;
  if (spendable < 100) { S.lastToolAt = Date.now(); return; }

  for (const tool of CFG.HERO_TOOLS) {
    const lvl = tools[tool] || 0;
    // No max known — server caps somewhere. Just try.
    await humanThink();
    if (await emitSafe('upgradeTool', { tool })) {
      STATS.toolUpgrades++;
      log('TOOL', `${tool} L${lvl}→L${lvl + 1} (best-effort, server validates cost)`);
      S.lastToolAt = Date.now();
      return;
    }
  }
  S.lastToolAt = Date.now();
}

async function actionTournament() {
  if (Date.now() - S.lastTournamentAt < jitter(CFG.TOURNAMENT_INTERVAL_MS)) return;
  if (shouldSkip()) return;
  if (!S.snap) return;
  const t = S.snap.tournament;
  const e = S.snap.empire;
  if (!t) return;

  // 1. Detect new tournament result (lastChampion timestamp changed → a tournament just ended)
  if (t.lastChampion && t.lastChampion.at && t.lastChampion.at !== S._lastSeenChampionAt) {
    const isWin = t.lastChampion.name === e.name;
    const result = isWin ? 'win' : 'loss';
    S._tournamentHistory.push(result);
    if (S._tournamentHistory.length > 20) S._tournamentHistory.shift();
    S._tournamentLastResult = result;
    S._tournamentLastResultAt = t.lastChampion.at;
    if (isWin) {
      log('TOURN', `🏆 won tournament! prize=${t.lastChampion.prize}`);
      S._loggedLastWin = true;
    } else {
      log('TOURN', `💀 lost tournament (champion=${t.lastChampion.name} prize=${t.lastChampion.prize}) — cooldown 2h`);
      S._tournamentLossCooldownUntil = Date.now() + 2 * 60 * 60 * 1000;
    }
    saveTournamentStats();
    S._lastSeenChampionAt = t.lastChampion.at;
  }
  // Reset the win-flag whenever a new tournament id appears (so we re-log if win repeats)
  if (S._lastTournamentId && S._lastTournamentId !== t.id) S._loggedLastWin = false;
  S._lastTournamentId = t.id;

  // 2. Try to claim if there's a pending claim indicator.
  //    Server may expose fields like t.canClaim, t.unclaimedPrize, t.claimable.
  //    Probe each (cheap GETs) and only attempt one emit if a flag is set.
  const now = Date.now();
  if (now - S.lastTournamentClaimAt > 60_000) {  // throttle to once per minute
    if (t.canClaim || t.unclaimedPrize || t.claimable) {
      S.lastTournamentClaimAt = now;
      await humanThink();
      if (await emitSafe('tournament:claim', { tournamentId: t.id })) {
        STATS.tournamentClaims++;
        log('TOURN', `claimed prize from ${t.id}`);
      }
    }
  }

  // 3. Standard join logic + proper win/loss-aware skip
  if (t.joined) return;
  if (t.entryFee > CFG.TOURNAMENT_ENTRY_FEE_MAX) return;
  if ((e.coins || 0) < CFG.TOURNAMENT_MIN_COINS) return;

  // Skip if in loss cooldown
  if (S._tournamentLossCooldownUntil && Date.now() < S._tournamentLossCooldownUntil) {
    const remainMin = Math.round((S._tournamentLossCooldownUntil - Date.now()) / 60000);
    log('TOURN', `skip — loss cooldown (${remainMin}m left)`);
    return;
  }
  // Skip if win rate below 30% over last 5 tournaments
  const recent = S._tournamentHistory.slice(-5);
  if (recent.length >= 3) {
    const wins = recent.filter(r => r === 'win').length;
    const winRate = wins / recent.length;
    if (winRate < 0.3) {
      log('TOURN', `skip — low win rate (${wins}/${recent.length} = ${Math.round(winRate*100)}%)`);
      return;
    }
  }
  // Skip if entrants list shows mostly unknown/strong players (no power field though, so use count)
  const entrants = t.entrants || [];
  const unknownEntrants = entrants.filter(x => !x.name || !x.banner).length;
  if (unknownEntrants > entrants.length * 0.5 && entrants.length >= 4) {
    log('TOURN', `skip — many unknown entrants (${unknownEntrants}/${entrants.length})`);
    return;
  }

  await humanThink();
  if (await emitSafe('tournament:join')) {
    S.lastTournamentAt = Date.now();
    STATS.tournamentJoins++;
    log('TOURN', `joined (fee=${t.entryFee}, prize=${t.lastChampion?.prize || '?'})`);
  }
}

// Age advance costs (extracted from /assets/index-*.js)
const AGE_COST = {
  dark:   null,                                    // starting
  feudal: { food: 500, gold: 200 },
  castle: { food: 1200, gold: 800, stone: 600 },
  imperial: { food: 3000, gold: 2500, stone: 1500 },
};
const NEXT_AGE = { dark: 'feudal', feudal: 'castle', castle: 'imperial' };

async function actionAdvanceAge() {
  if (shouldSkip(0.02)) return;  // very rare skip on age-up
  if (!S.snap) return;
  const e = S.snap.empire;
  if (e.ageUpCompletesAt) return;  // already advancing
  const next = NEXT_AGE[e.age];
  if (!next) return;
  const cost = AGE_COST[next];
  if (!cost) return;
  for (const [k, v] of Object.entries(cost)) {
    if ((e.resources[k] || 0) < v + CFG.RESERVE_PER_RESOURCE) return;
  }
  await humanThink();
  if (await emitSafe('advanceAge')) {
    STATS.ageAdvances++;
    log('AGE', `${e.age} → ${next} (cost=${JSON.stringify(cost)})`);
  }
}

// ─── Main loop ─────────────────────────────────────────────────────
async function main() {
  log('INFO', '=== Realm Rumble bot starting ===');

  const wallet = loadWallet();
  log('INFO', `wallet: ${wallet.address} (key format: ${wallet.format})`);

  const auth = await api('POST', '/api/auth/privy', { identity: wallet.address, label: CFG.LABEL });
  if (!auth?.ok) { log('FATAL', `auth failed: ${JSON.stringify(auth)}`); process.exit(1); }
  S.token = auth.token;
  S.empireId = auth.user.empireId;
  S.userId = auth.user.id;
  log('INFO', `auth OK, token ${auth.token.length} chars, empire ${S.empireId}`);

  let reconnecting = false;
  let reconnectAttempts = 0;
  const MAX_RECONNECT_BACKOFF_MS = 60_000;
  function connectSocket() {
    S.sock = createSocket();
    S.sock.on('connect', () => {
      log('INFO', 'ws connected');
      S.sock.emit('hello', S.token);
      reconnectAttempts = 0;  // reset backoff on successful connect
    });
    S.sock.on('snapshot', (s) => { S.snap = s; });
    S.sock.on('toast', (t) => {
      const text = t?.text || JSON.stringify(t);
      log('TOAST', text);
      // cooldown-fail tracking — server's "too recently" toast bumps backoff
      if (/too recently|cooldown|wait.*before|not yet available/i.test(text)) {
        recordCooldownFail();
      }
      // Detect "Already at maximum level" → blacklist buildingId (from toast or last attempt)
      if (/maximum level|already at max|maxed/i.test(text)) {
        const bid = t?.buildingId || t?.id || S.lastUpgradeBuildingId;
        if (bid) {
          S.maxedBuildings.add(bid);
          saveMaxedBuildings();
          log('INFO', `blacklisted maxed building ${bid}`);
        }
      }
      // Detect build failures → blacklist coordinate (from toast or last attempt)
      if (/cannot build|invalid.*tile|occupied|out of range|not buildable|too far|no room|settlement.*full|max buildings|limit reached/i.test(text)) {
        const wx = t?.wx ?? S.lastBuildCoord?.wx;
        const wy = t?.wy ?? S.lastBuildCoord?.wy;
        if (wx != null && wy != null) {
          S.invalidBuildCoords.add(`${wx},${wy}`);
          saveInvalidBuildCoords();
          log('INFO', `blacklisted invalid build coord (${wx},${wy})`);
        }
        // Settlement cap hit — disable builds for this session
        if (/no room|settlement.*full|max buildings|limit reached/i.test(text)) {
          if (CFG.BUILD_ENABLED) {
            log('WARN', 'settlement cap hit — disabling actionBuild for this session');
            CFG.BUILD_ENABLED = false;
          }
        }
      }
    });
    S.sock.on('error', (e) => log('WSERR', JSON.stringify(e)?.slice(0, 200)));
    S.sock.on('unauthorized', () => log('WARN', 'unauthorized'));
    S.sock.on('gated', () => log('WARN', 'gated'));
    S.sock.on('daily:state', (state) => {
      if (!state || !state.quests) return;
      // Daily quests are in beta and permanently rejected. Skip silently.
      // Server sends "Daily Quests are in beta — not live yet." on every claim attempt.
      if (state.locked) return;
      const dq = state.quests.find(d => d.progress >= d.target && !d.claimed);
      if (dq && dq.id && !S.dailyClaimAttempted.has(dq.id)) {
        log('DAILY', `claim ${dq.id} (${dq.progress}/${dq.target}) → ${dq.rewardText}`);
        S.sock.emit('daily:claim', { id: dq.id });
        S.dailyClaimAttempted.add(dq.id);
        STATS.dailyClaims++;
      }
    });
    // v1.1: spinner result handler — log the reward (or cooldown rejection)
    S.sock.on('spinner:result', (r) => {
      if (!r) return;
      if (r.ok) {
        const reward = r.reward || r.prize || r;
        const summary = typeof reward === 'object' ? JSON.stringify(reward).slice(0, 150) : reward;
        log('SPIN', `🎰 result: ${summary}`);
      } else {
        log('SPIN', `cooldown/fail: ${JSON.stringify(r).slice(0, 150)}`);
      }
    });
    S.sock.on('disconnect', async (r) => {
      log('WARN', `ws disconnect: ${r}`);
      if (reconnecting) return;
      reconnecting = true;
      try { S.sock && S.sock.disconnect(); } catch (_) {}
      // Exponential backoff: 2s, 5s, 10s, 20s, 40s, 60s (cap)
      // Never give up — just keep trying. Server may be throttled or restarting.
      while (reconnecting) {
        reconnectAttempts++;
        const backoff = Math.min(MAX_RECONNECT_BACKOFF_MS, 2000 * Math.pow(2, reconnectAttempts - 1));
        const jittered = backoff * (0.7 + Math.random() * 0.6);  // ±30% jitter
        log('INFO', `reconnect attempt ${reconnectAttempts} in ${Math.round(jittered/1000)}s`);
        await sleep(jittered);
        // First try with current token. If it works (snapshot arrives), we're done.
        try {
          S.tokenExpired = true;  // signal main loop to pause actions until snapshot
          S.snap = null;  // force wait for fresh snapshot
          connectSocket();
          // Wait up to 12s for a snapshot with the new connection
          const waitStart = Date.now();
          while (!S.snap && Date.now() - waitStart < 12_000) {
            await sleep(300);
          }
          if (S.snap) {
            log('INFO', 'reconnect OK (token still valid)');
            reconnecting = false;
            S.tokenExpired = false;
            return;
          }
          // No snapshot → token likely expired. Re-auth.
          log('INFO', 'no snapshot after reconnect — re-auth needed');
          try { S.sock && S.sock.disconnect(); } catch (_) {}
          const label = `${CFG.LABEL}-r${reconnectAttempts}-${Date.now() % 100000}`;  // unique label each time
          const a = await api('POST', '/api/auth/privy', { identity: wallet.address, label });
          if (a?.ok) {
            S.token = a.token;
            log('INFO', `re-auth OK (attempt ${reconnectAttempts})`);
            connectSocket();
            // Wait for snapshot from fresh socket
            const w2 = Date.now();
            while (!S.snap && Date.now() - w2 < 15_000) {
              await sleep(300);
            }
            if (S.snap) {
              log('INFO', 'reconnect OK (after re-auth)');
              reconnecting = false;
              S.tokenExpired = false;
              return;
            }
            log('WARN', 're-auth succeeded but no snapshot yet — will retry');
          } else {
            log('ERROR', `re-auth failed: ${JSON.stringify(a).slice(0, 200) || 'null'}`);
          }
        } catch (e) {
          log('ERROR', `reconnect exception: ${e.message}`);
        }
        // Loop continues with backoff
      }
    });
  }
  connectSocket();

  const startWait = Date.now();
  while (!S.snap) {
    if (Date.now() - startWait > 60_000) { log('FATAL', 'no snapshot within 60s'); process.exit(1); }
    await sleep(200);
  }

  const e = S.snap.empire;
  log('INFO', `empire: ${e.name} | age: ${e.age} | power: ${e.power}`);
  log('INFO', `army: ${JSON.stringify(e.army)} | resources: ${JSON.stringify(e.resources)}`);
  log('INFO', `coins: ${e.coins} | raids: ${e.raidsWon}W/${e.raidsLost}L`);
  const inv = S.snap.inventory || [];
  log('INFO', `inventory: ${inv.length} relics, ${inv.filter(i => i.equipped).length} equipped`);

  let lastStatsAt = 0;
  while (true) {
    if (Date.now() - S.startedAt > CFG.MAX_SESSION_HOURS * 3600_000) {
      log('INFO', `${CFG.MAX_SESSION_HOURS}h reached — exiting gracefully`);
      break;
    }
    if (!S.snap) { await sleep(2000); continue; }
    // Humanize: simulate sleep + distraction
    if (isSleepTime()) {
      // Sleep window — pause SLEEP_MIN..SLEEP_MAX (one nap per window, no re-fire).
      markSleepFired();
      const sleepMs = rand(HUMANIZE.SLEEP_MIN, HUMANIZE.SLEEP_MAX);
      log('IDLE', `sleep window — pausing ${Math.round(sleepMs/60_000)}m`);
      await sleep(sleepMs);
      // After sleep, force reconnect in case WS timed out
      if (S.sock && !S.sock.connected) {
        log('INFO', 'post-sleep WS down, will reconnect on next tick');
        try { S.sock.disconnect(); } catch (_) {}
        S.sock = null;
      }
      continue;
    }
    if (await maybeDistracted()) {
      // Same: check WS after distraction
      if (S.sock && !S.sock.connected) {
        try { S.sock.disconnect(); } catch (_) {}
        S.sock = null;
      }
      continue;
    }
    // Recovery: if WS dropped while we were sleeping, re-auth
    if (!S.sock || !S.sock.connected) {
      try {
        const a = await api('POST', '/api/auth/privy', { identity: wallet.address, label: `${CFG.LABEL}-recover` });
        if (a?.ok) { S.token = a.token; log('INFO', 'recovered from WS drop'); connectSocket(); }
        else log('WARN', `recovery auth failed: ${JSON.stringify(a).slice(0, 100)}`);
      } catch (e) { log('WARN', `recovery exception: ${e.message?.slice(0, 100)}`); }
      await sleep(3000);
      continue;
    }
    try {
      // claim sweep first so we probe for unclaimable rewards early in the cycle
      await actionClaimSweep();
      await actionClaimQuest();
      await actionClaimDaily();
      await actionEquipRelics();
      await actionAdvanceAge();
      await actionBuild();
      await actionTrain();
      await actionUpgrade();
      await actionGather();
      await actionAttack();
      await actionBoss();
      await actionBossProbe();   // aligned boss probe
      await actionTournament();
      // v1.1: 5 new features
      await actionSpin();          // spinner wheel — free
      await actionArmoury();       // army eq — auto, priority
      await actionHeroEquip();     // conditional on coins
      await actionLearnTrait();    // conditional on coins
      await actionUpgradeTool();   // conditional on coins
      checkMemory();              // RSS watch
    } catch (err) {
      log('ERROR', err.stack || err.message);
    }
    await sleep(jitter(CFG.TICK_MS));

    if (Date.now() - lastStatsAt > 300_000) {
      lastStatsAt = Date.now();
      const e2 = S.snap.empire;
      log('STATS',
        `army=${totalArmy(e2.army)} train=${STATS.trains} attack=${STATS.attacks} ` +
        `upgrade=${STATS.upgrades} build=${STATS.builds} gather=${STATS.gathers} boss=${STATS.bossAttacks} ` +
        `bossProbe=${STATS.bossProbes}/${STATS.bossProbeRejects} ` +
        `questClaim=${STATS.questClaims} dailyClaim=${STATS.dailyClaims} ` +
        `equip=${STATS.equips} tourn=${STATS.tournamentJoins} tournClaim=${STATS.tournamentClaims} ` +
        `age=${STATS.ageAdvances} ` +
        `cdFails=${STATS.attackCooldownFails} ` +
        `uptime=${Math.floor((Date.now() - S.startedAt) / 60_000)}m ` +
        `cap=${popCap(e2)} free=${popCap(e2) - popUsed(e2)} ` +
        `power=${e2.power} coins=${e2.coins} raids=${e2.raidsWon}W/${e2.raidsLost}L age=${e2.age} ` +
        `spin=${STATS.spins} armoury=${STATS.armouryUpgrades} heroEq=${STATS.heroEquips} ` +
        `trait=${STATS.traitsLearned} tool=${STATS.toolUpgrades} ` +
        `rss=${Math.round(process.memoryUsage().rss/1024/1024)}MB`
      );
    }
  }

  log('INFO', `done — ${JSON.stringify(STATS)}`);
  process.exit(0);
}

main().catch(err => {
  log('FATAL', err.stack || err.message);
  process.exit(1);
});
