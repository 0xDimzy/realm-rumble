// net.js — HTTP client + socket.io transport for Realm Rumble
//
// Browser-grade HTTP headers (sticky UA, sec-ch-ua, etc.) so the VPS
// request doesn't look like a raw Node script. Socket.io connects to
// the game server at the same origin (/).
//
// Per skill: solana-wallet-game-bot / web-api-reverse-engineering

const axios = require('axios');
const { io } = require('socket.io-client');
const { HttpsProxyAgent } = require('https-proxy-agent');

// ─── Residential proxy (optional) ────────────────────────────────
// Per multi.js orchestrator, RESIDENTIAL_PROXY_URL is set per-wallet.
// Format: http://user:pass@host:port  (proxy-seller.com paste format
// `host:PORT@user:pass` must be reformatted before being stored here).
const PROXY_URL = process.env.RESIDENTIAL_PROXY_URL || '';
const proxyAgent = PROXY_URL ? new HttpsProxyAgent(PROXY_URL) : null;
if (PROXY_URL) console.log(`[net] proxy enabled: ${PROXY_URL.replace(/:[^:@/]+@/, ':***@')}`);

const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
];

function pickUA() {
  // 70% same, 30% rotate — looks like a returning user
  if (Math.random() < 0.3) _uaIdx = Math.floor(Math.random() * USER_AGENTS.length);
  return USER_AGENTS[_uaIdx];
}
let _uaIdx = 0;

function browserHeaders(withBody = false) {
  const ua = USER_AGENTS[_uaIdx];
  const h = {
    'User-Agent': ua,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Origin': 'https://www.playrealmrumble.com',
    'Referer': 'https://www.playrealmrumble.com/',
    'sec-ch-ua': '"Not_A Brand";v="8", "Chromium";v="120", "Google Chrome";v="120"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
    'DNT': '1',
  };
  if (withBody) h['Content-Type'] = 'application/json';
  return h;
}

function createHttp() {
  const client = axios.create({
    baseURL: 'https://www.playrealmrumble.com',
    timeout: 15000,
    validateStatus: () => true,
    headers: browserHeaders(false),
    // Proxy: route through residential proxy if set.
    // `proxy: false` disables axios's own proxy handling so our agent is used.
    httpsAgent: proxyAgent,
    proxy: false,
  });

  async function request(method, path, body = null) {
    const headers = browserHeaders(!!body);
    try {
      const r = await client.request({ method, url: path, data: body, headers });
      return { status: r.status, data: r.data };
    } catch (e) {
      return { status: 0, data: null, error: e.message };
    }
  }

  return { request };
}

function createSocket() {
  // Pick a UA before connecting
  const ua = USER_AGENTS[_uaIdx];
  const socketOpts = {
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 5000,
    reconnectionDelayMax: 30000,
    timeout: 20000,
    extraHeaders: {
      'User-Agent': ua,
      'Origin': 'https://www.playrealmrumble.com',
      'Referer': 'https://www.playrealmrumble.com/',
    },
    // Don't upgrade transport forcefully — let socket.io pick based on what works
  };
  if (proxyAgent) {
    // engine.io-client uses transportOptions.polling.agent for XHR,
    // and transportOptions.websocket.agent (or top-level agent) for WS.
    socketOpts.transportOptions = {
      polling: { agent: proxyAgent, extraHeaders: { 'User-Agent': ua } },
    };
    socketOpts.agent = proxyAgent;
  }
  const socket = io('https://www.playrealmrumble.com/', socketOpts);
  return socket;
}

module.exports = {
  createHttp,
  createSocket,
  browserHeaders,
  USER_AGENTS,
  pickUA,
};