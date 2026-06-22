// worker.js — Realm Rumble multi-wallet per-instance worker
//
// Spawned by multi.js orchestrator as a separate Node process per wallet.
// Reads WALLET_* env vars (set by parent), validates them, ensures per-wallet
// log/state dirs exist, then hands off to the existing bot.js loop.
//
// Bot.js sees env vars (LABEL / LOG_FILE / STATE_DIR / WALLET_ADDRESS /
// WALLET_PRIVATE_KEY / RESIDENTIAL_PROXY_URL / QUIET) and runs unchanged.
// dotenv.config() in bot.js does NOT override existing process.env values,
// so env set here is preserved through bot.js startup.

const fs = require('fs');
const path = require('path');

const WALLET_ID       = process.env.WALLET_ID       || 'unknown';
const WALLET_ADDRESS  = process.env.WALLET_ADDRESS  || '';
const WALLET_KEY      = process.env.WALLET_PRIVATE_KEY || '';
const LABEL           = process.env.LABEL           || '';
const PROXY_URL       = process.env.RESIDENTIAL_PROXY_URL || '';
const LOG_FILE        = process.env.LOG_FILE        || '';
const STATE_DIR       = process.env.STATE_DIR       || '';

function die(msg, code = 1) {
  console.error(`[${WALLET_ID}] FATAL: ${msg}`);
  process.exit(code);
}

if (!WALLET_ADDRESS || !WALLET_KEY) {
  die('WALLET_ADDRESS and WALLET_PRIVATE_KEY env vars required (set by multi.js)');
}
if (!LABEL) die('LABEL env var required');
if (!LOG_FILE) die('LOG_FILE env var required');
if (!STATE_DIR) die('STATE_DIR env var required');

// Ensure per-wallet dirs exist (bot.js creates log dir itself, but state dir
// needs to exist before any *.json read).
try {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  fs.mkdirSync(STATE_DIR, { recursive: true });
} catch (e) {
  die(`cannot create dirs: ${e.message}`);
}

// Banner so log file is immediately self-describing if read in isolation.
const banner = [
  '─'.repeat(70),
  `wallet_id:  ${WALLET_ID}`,
  `address:    ${WALLET_ADDRESS}`,
  `label:      ${LABEL}`,
  `proxy:      ${PROXY_URL ? PROXY_URL.replace(/:[^:@/]+@/, ':***@') : '(direct)'}`,
  `log_file:   ${LOG_FILE}`,
  `state_dir:  ${STATE_DIR}`,
  `started:    ${new Date().toISOString()}`,
  '─'.repeat(70),
].join('\n');
console.log(banner);
try { fs.appendFileSync(LOG_FILE, banner + '\n'); } catch (_) {}

// Sanity-check label does NOT contain bot/auto/script/AI keywords (Dimzy rule).
// If somehow a bad label slipped through multi.js, refuse to start.
const FORBIDDEN = /\b(bot|auto[_-]?mation?|script|machine|crawler|AI)\b/i;
if (FORBIDDEN.test(LABEL)) {
  die(`LABEL "${LABEL}" contains forbidden keyword (bot/auto/script/machine/crawler/AI)`);
}

// Spawn banner PID for orchestrator to identify us.
console.log(`[${WALLET_ID}] worker pid=${process.pid}, handing off to bot.js`);

// Now require bot.js. It will:
//   - dotenv.config() → no-op since we set env first
//   - loadWallet() → reads WALLET_ADDRESS + WALLET_PRIVATE_KEY from env
//   - use CFG.LABEL (env) for auth label
//   - use CFG.LOG_FILE / CFG.STATE_DIR (env) for per-wallet paths
//   - net.js will read RESIDENTIAL_PROXY_URL and route via HttpsProxyAgent
require('./bot.js');
