// scripts/test-train-with-log.js — fire 1 train, capture ALL socket events

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'withlog' });
  if (!r.data?.ok) {
    console.log('AUTH FAILED:', JSON.stringify(r.data));
    process.exit(1);
  }
  console.log('[auth] token len', r.data.token?.length);

  const sock = createSocket();
  let snap = null;
  let trainCount = 0;
  let allEvents = [];

  sock.on('connect', () => {
    console.log('[ws] connect');
    sock.emit('hello', r.data.token);
  });
  sock.onAny((event, ...args) => {
    allEvents.push({ t: Date.now(), event, payload: args[0] });
    if (event === 'snapshot') snap = args[0];
    if (event === 'toast') console.log('[ws] TOAST:', JSON.stringify(args[0]));
    if (event === 'error') console.log('[ws] ERROR:', JSON.stringify(args[0]));
    if (event === 'unauthorized') console.log('[ws] UNAUTHORIZED:', JSON.stringify(args[0]));
    if (event === 'gated') console.log('[ws] GATED:', JSON.stringify(args[0]));
  });

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => { console.log('[ws] timeout waiting for snapshot'); process.exit(1); }, 12000);
  });

  console.log('[init] army:', JSON.stringify(snap.empire.army));
  const bId = snap.empire.buildings.find(b => b.type === 'barracks' && !b.job).id;
  console.log(`[fire] train spearman in ${bId}`);

  // Try ONE train
  sock.emit('train', { building: bId, unit: 'spearman', quantity: 1 });
  trainCount++;
  console.log(`[train] fired ${trainCount} (waiting 25s)`);

  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (snap?.empire?.trainQueue?.length > 0) {
      console.log(`[t+${i}s] TRAIN QUEUE:`, JSON.stringify(snap.empire.trainQueue));
    }
    if (snap?.empire?.army?.spearman > 1) {
      console.log(`[t+${i}s] SPEARMAN INCREASED:`, JSON.stringify(snap.empire.army));
    }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final-REST] army:', JSON.stringify(final.data.empire.army));
    console.log('[final-REST] trainQueue:', JSON.stringify(final.data.empire.trainQueue));
    console.log('[final-REST] last 5 log:');
    final.data.empire.log.slice(0,5).forEach(l => {
      const ts = new Date(l.at).toISOString().slice(11,19);
      console.log(`  ${ts}  ${l.kind}: ${l.text}`);
    });
  }

  // Print all non-snapshot events
  console.log('\n[events-summary] non-snapshot events:');
  allEvents.filter(e => e.event !== 'snapshot').forEach(e => {
    const ts = new Date(e.t).toISOString().slice(11,19);
    console.log(`  ${ts}  ${e.event}: ${JSON.stringify(e.payload).slice(0,200)}`);
  });

  setTimeout(() => process.exit(0), 500);
})();