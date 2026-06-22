// multi.js — Realm Rumble multi-wallet orchestrator
//
// Spawns one worker.js process per wallet in wallets.json. Each worker gets
// a sticky residential proxy, a generated session label (no "bot" keyword),
// and per-wallet log/state files. Master process supervises: auto-restart
// crashed workers with backoff, forward SIGINT/SIGTERM, expose
// status/logs subcommands.
//
// USAGE:
//   node multi.js              # start in foreground (default)
//   node multi.js start        # same as above
//   node multi.js stop         # stop running master (SIGTERM children)
//   node multi.js status       # list active workers + PIDs
//   node multi.js logs <id>    # tail -f logs/multi/<id>.log
//   node multi.js once         # one-shot start (don't auto-restart)

const fs = require('fs');
const path = require('path');
const { fork, spawn } = require('child_process');

const ROOT = __dirname;
const CONFIG_FILE = path.join(ROOT, 'wallets.json');
const PID_FILE = path.join(ROOT, 'multi.pid');
const LOG_ROOT = path.join(ROOT, 'logs', 'multi');
const STATE_ROOT = path.join(ROOT, 'state', 'multi');

// ─── Username generator ─────────────────────────────────────────
// Per Dimzy rule 2026-06-20: NO "bot/auto/script/AI/machine/crawler" in
// the label. Random adjective+noun+2-3 digit suffix gives 50×50×900 ≈ 2.25M
// combinations — vanishingly unlikely to collide across 5 wallets.
const ADJECTIVES = [
  'iron', 'dark', 'crimson', 'mystic', 'shadow', 'silver', 'gold', 'crystal',
  'jade', 'ember', 'frost', 'thunder', 'storm', 'swift', 'brave', 'noble',
  'fierce', 'calm', 'wise', 'ancient', 'eternal', 'hidden', 'silent',
  'wandering', 'lonely', 'restless', 'fallen', 'rising', 'broken', 'forgotten',
  'wild', 'savage', 'gentle', 'humble', 'proud', 'ruthless', 'kindred', 'frozen',
  'burning', 'hollow', 'radiant', 'gloomy', 'shimmering', 'rugged', 'soaring',
  'dread', 'bramble', 'cinder', 'howling', 'velvet',
];
const NOUNS = [
  'wolf', 'falcon', 'dragon', 'tiger', 'lion', 'raven', 'hawk', 'eagle',
  'shark', 'viper', 'panther', 'bear', 'fox', 'cobra', 'mantis', 'oracle',
  'sage', 'knight', 'paladin', 'ranger', 'hunter', 'mage', 'scholar',
  'druid', 'monk', 'bard', 'wraith', 'phantom', 'templar', 'warden', 'reaper',
  'warden', 'herald', 'seeker', 'nomad', 'pilgrim', 'outrider', 'sentinel',
  'striker', 'scout', 'vagabond', 'shade', 'specter', 'gambit', 'ronin',
  'strix', 'argus', 'manticore', 'wyrm', 'kestrel', 'rook',
];

const FORBIDDEN_RE = /\b(bot|auto|automation|script|machine|crawler|ai)\b/i;

function pickWord(list) { return list[Math.floor(Math.random() * list.length)]; }

function generateLabel(prefix = 'rr') {
  for (let attempt = 0; attempt < 20; attempt++) {
    const adj = pickWord(ADJECTIVES);
    const noun = pickWord(NOUNS);
    const suffix = String(Math.floor(Math.random() * 900) + 100);  // 100-999
    const candidate = `${prefix}-${adj}${noun}${suffix}`;
    if (!FORBIDDEN_RE.test(candidate)) return candidate;
  }
  throw new Error('could not generate a clean label after 20 attempts');
}

// ─── Config ─────────────────────────────────────────────────────
function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    console.error(`FATAL: ${CONFIG_FILE} not found. Copy the example and fill in your wallets + proxies.`);
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (!Array.isArray(raw.wallets) || raw.wallets.length === 0) {
    console.error('FATAL: wallets[] is empty in wallets.json');
    process.exit(1);
  }
  if (!Array.isArray(raw.proxies) || raw.proxies.length === 0) {
    console.error('FATAL: proxies[] is empty in wallets.json — multi-wallet mode needs at least 1 proxy');
    process.exit(1);
  }
  const logRoot = raw.global?.logRoot || LOG_ROOT;
  const stateRoot = raw.global?.stateRoot || STATE_ROOT;
  const labelPrefix = raw.global?.labelPrefix || 'rr';
  return { ...raw, global: { logRoot, stateRoot, labelPrefix } };
}

function reformatProxy(rawUrl, idx) {
  // proxy-seller paste format: "host:PORT@user:pass" (host+port FIRST).
  // We need: "http://user:pass@host:PORT".
  const m = rawUrl.match(/^(?:https?:\/\/)?([^:/@]+):(\d+)@([^:/@]+):(.+)$/);
  if (m) {
    return `http://${m[3]}:${m[4]}@${m[1]}:${m[2]}`;
  }
  // Already in http://user:pass@host:port form? Pass through.
  if (/^https?:\/\/[^@]+@[^:]+:\d+$/.test(rawUrl)) return rawUrl;
  throw new Error(`cannot parse proxy[${idx}]: "${rawUrl}" — expected "host:PORT@user:pass" or "http://user:pass@host:port"`);
}

// ─── Subcommands ────────────────────────────────────────────────
function cmdStatus() {
  if (!fs.existsSync(PID_FILE)) {
    console.log('master: not running (no multi.pid)');
    return;
  }
  const masterPid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
  const masterAlive = isAlive(masterPid);
  console.log(`master: pid=${masterPid} ${masterAlive ? '🟢 alive' : '🔴 dead'}`);
  // Workers don't write their own PIDs to a file (they're transient).
  // Read ps for the wallet-IDs we know about.
  const config = loadConfig();
  for (const w of config.wallets) {
    const found = findWorkerByWallet(w.id);
    console.log(`  ${w.id}: ${found ? `🟢 pid=${found}` : '⚪ no process'}`);
  }
}

function cmdLogs(walletId) {
  if (!walletId) {
    console.error('usage: node multi.js logs <wallet-id>');
    process.exit(1);
  }
  const config = loadConfig();
  const w = config.wallets.find(x => x.id === walletId);
  if (!w) {
    console.error(`unknown wallet id: ${walletId}`);
    console.error(`known: ${config.wallets.map(x => x.id).join(', ')}`);
    process.exit(1);
  }
  const logFile = path.join(config.global.logRoot, `${w.id}.log`);
  if (!fs.existsSync(logFile)) {
    console.error(`no log file: ${logFile}`);
    process.exit(1);
  }
  const tail = spawn('tail', ['-f', logFile], { stdio: 'inherit' });
  process.on('SIGINT', () => tail.kill('SIGINT'));
  process.on('SIGTERM', () => tail.kill('SIGTERM'));
}

function cmdStop() {
  if (!fs.existsSync(PID_FILE)) {
    console.log('master: not running');
    return;
  }
  const masterPid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
  if (!isAlive(masterPid)) {
    console.log(`master pid=${masterPid} is already dead; cleaning pidfile`);
    fs.unlinkSync(PID_FILE);
    return;
  }
  console.log(`stopping master pid=${masterPid}...`);
  try { process.kill(masterPid, 'SIGTERM'); } catch (e) { /* ignore */ }
}

function isAlive(pid) {
  if (!pid || isNaN(pid)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return false; }
}

function findWorkerByWallet(walletId) {
  // Worker banners include "[wallet_id] worker pid=<PID>". We don't store
  // PID to a file (transient), so scan ps. Simple and good enough for 5 wallets.
  const { execSync } = require('child_process');
  try {
    const out = execSync(`ps -ef | grep -E '[w]orker\\.js' || true`).toString();
    const lines = out.split('\n').filter(Boolean);
    for (const line of lines) {
      // We can't easily see WALLET_ID from ps args (env doesn't show),
      // but the worker process tree is identifiable as our child.
      // Just list all worker.js PIDs here; orchestrator will correlate.
      const m = line.match(/^\S+\s+(\d+)\s+.*worker\.js/);
      if (m) return parseInt(m[1], 10);
    }
  } catch (_) {}
  return null;
}

// ─── Master loop ────────────────────────────────────────────────
class Worker {
  constructor(wallet, proxyUrl, cfg) {
    this.wallet = wallet;
    this.proxyUrl = proxyUrl;
    this.cfg = cfg;
    this.label = generateLabel(cfg.global.labelPrefix);
    this.proc = null;
    this.restarts = 0;
    this.lastStartAt = 0;
    this.lastExitAt = 0;
    this.lastExitCode = null;
    this.shuttingDown = false;
  }
  get logFile() { return path.join(this.cfg.global.logRoot, `${this.wallet.id}.log`); }
  get stateDir() { return path.join(this.cfg.global.stateRoot, this.wallet.id); }

  start() {
    const env = {
      ...process.env,
      WALLET_ID: this.wallet.id,
      WALLET_ADDRESS: this.wallet.address,
      WALLET_PRIVATE_KEY: this.wallet.privateKey,
      LABEL: this.label,
      RESIDENTIAL_PROXY_URL: this.proxyUrl,
      LOG_FILE: this.logFile,
      STATE_DIR: this.stateDir,
      QUIET: '0',  // workers log to file; master prints orchestrator events
    };
    this.proc = fork(path.join(ROOT, 'worker.js'), [], {
      env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      cwd: ROOT,
    });
    this.lastStartAt = Date.now();
    console.log(`[${this.wallet.id}] started pid=${this.proc.pid} label=${this.label} proxy=${redactProxy(this.proxyUrl)}`);
    // Tee child stdout → master stdout + per-wallet log file
    const logStream = fs.createWriteStream(this.logFile, { flags: 'a' });
    this.proc.stdout.on('data', (chunk) => {
      const lines = chunk.toString();
      process.stdout.write(`[${this.wallet.id}] ${lines}`);
      logStream.write(`[${new Date().toISOString()}] ${lines}`);
    });
    this.proc.stderr.on('data', (chunk) => {
      const lines = chunk.toString();
      process.stderr.write(`[${this.wallet.id}] ${lines}`);
      logStream.write(`[${new Date().toISOString()}] ERR ${lines}`);
    });
    this.proc.on('exit', (code, signal) => this.onExit(code, signal));
  }
  onExit(code, signal) {
    this.lastExitAt = Date.now();
    this.lastExitCode = code;
    const uptimeSec = Math.round((this.lastExitAt - this.lastStartAt) / 1000);
    console.log(`[${this.wallet.id}] exited code=${code} signal=${signal} uptime=${uptimeSec}s`);
    if (this.shuttingDown) return;
    // Auto-restart with exponential backoff capped at 60s.
    this.restarts++;
    const backoff = Math.min(60_000, 5_000 * Math.pow(2, Math.min(this.restarts - 1, 4)));
    console.log(`[${this.wallet.id}] restarting in ${Math.round(backoff/1000)}s (restart #${this.restarts})...`);
    setTimeout(() => { if (!this.shuttingDown) this.start(); }, backoff);
  }
  stop() {
    this.shuttingDown = true;
    if (this.proc) {
      try { this.proc.kill('SIGTERM'); } catch (_) {}
      // Escalate to SIGKILL after 10s.
      setTimeout(() => {
        if (this.proc && !this.proc.killed) {
          try { this.proc.kill('SIGKILL'); } catch (_) {}
        }
      }, 10_000).unref();
    }
  }
}

function redactProxy(url) {
  return url.replace(/\/\/[^@]+@/, '//***@');
}

async function cmdStart() {
  // Guard against double-start: if multi.pid points to a DIFFERENT live process,
  // bail. We overwrite the file unconditionally below so a stale pid (from a
  // crashed master, or written by bash before our exec) doesn't block us.
  const myPid = process.pid;
  if (fs.existsSync(PID_FILE)) {
    const existing = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    if (existing && existing !== myPid && isAlive(existing)) {
      console.error(`master already running (pid=${existing}). Run "node multi.js stop" first.`);
      process.exit(1);
    }
  }
  fs.writeFileSync(PID_FILE, String(myPid));
  // Cleanup on exit.
  const cleanup = () => {
    try { fs.unlinkSync(PID_FILE); } catch (_) {}
  };
  process.on('exit', cleanup);
  process.on('SIGINT',  () => { console.log('\n[m] SIGINT  — stopping workers...'); workers.forEach(w => w.stop()); setTimeout(() => process.exit(130), 12000); });
  process.on('SIGTERM', () => { console.log('\n[m] SIGTERM — stopping workers...'); workers.forEach(w => w.stop()); setTimeout(() => process.exit(143), 12000); });

  const config = loadConfig();
  fs.mkdirSync(config.global.logRoot, { recursive: true });
  fs.mkdirSync(config.global.stateRoot, { recursive: true });

  console.log('═'.repeat(70));
  console.log(` Realm Rumble Multi-Wallet Orchestrator`);
  console.log(` master pid=${process.pid}   wallets=${config.wallets.length}   proxies=${config.proxies.length}`);
  console.log(` logRoot=${config.global.logRoot}`);
  console.log(` stateRoot=${config.global.stateRoot}`);
  console.log('═'.repeat(70));

  const workers = config.wallets.map((w, i) => {
    const proxyUrl = reformatProxy(config.proxies[i % config.proxies.length], i);
    return new Worker(w, proxyUrl, config);
  });

  // Show pairing summary BEFORE starting so user can sanity-check.
  console.log('\nPairing (sequential sticky — wallet N → proxy N mod M):');
  workers.forEach(w => {
    console.log(`  ${w.wallet.id}  ${w.wallet.address}  →  ${redactProxy(w.proxyUrl)}`);
    console.log(`           label=${w.label}  log=${w.logFile}`);
  });
  console.log('');

  // Validate every wallet key matches its address before we spawn anything.
  // Cheap check via wallet.js loadWallet — but it caches, so do it inline.
  const { loadWallet, reset } = require('./wallet');
  for (const w of workers) {
    reset();
    try {
      const kw = loadWallet({ address: w.wallet.address, privateKey: w.wallet.privateKey });
      console.log(`[${w.wallet.id}] ✓ wallet pubkey verified: ${kw.address} (format: ${kw.format})`);
    } catch (e) {
      console.error(`[${w.wallet.id}] ✗ wallet validation FAILED: ${e.message}`);
      process.exit(1);
    }
  }
  reset();

  // Stagger start by 2s per wallet — avoid burst of simultaneous auths.
  workers.forEach((w, i) => {
    setTimeout(() => w.start(), i * 2000);
  });
}

const cmd = process.argv[2] || 'start';
switch (cmd) {
  case 'start': cmdStart(); break;
  case 'stop':  cmdStop(); break;
  case 'status': cmdStatus(); break;
  case 'logs':  cmdLogs(process.argv[3]); break;
  case 'once':  // alias for foreground one-shot (no auto-restart)
    console.log('"once" mode not yet implemented — use "start" (auto-restart enabled by default)');
    process.exit(1);
  default:
    console.error(`unknown command: ${cmd}`);
    console.error('usage: node multi.js [start|stop|status|logs <wallet-id>]');
    process.exit(1);
}
