// scripts/test-train-villager.js — try training villager from town_center

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'villager' });
  if (!r.data?.ok) {
    console.log('AUTH FAILED:', JSON.stringify(r.data));
    process.exit(1);
  }

  const sock = createSocket();
  let snap = null;
  let events = [];
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.onAny((ev, p) => {
    events.push({ t: Date.now(), ev, p });
    if (ev === 'snapshot') snap = p;
    if (ev === 'toast') console.log('  TOAST:', p?.text || JSON.stringify(p));
    if (ev === 'error') console.log('  ERROR:', JSON.stringify(p));
  });

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  console.log('[init] army:', JSON.stringify(snap.empire.army));
  console.log('[init] villager count:', snap.empire.army.villager);

  const tc = snap.empire.buildings.find(b => b.type === 'town_center');
  console.log(`[fire] train villager in town_center ${tc.id}`);

  sock.emit('train', { building: tc.id, unit: 'villager', quantity: 1 });

  // Watch 25s
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (snap?.empire?.army?.villager > 1) {
      console.log(`[t+${i}s] VILLAGER INCREASED:`, JSON.stringify(snap.empire.army));
      break;
    }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final] army:', JSON.stringify(final.data.empire.army));
    console.log('[final] trainQueue:', JSON.stringify(final.data.empire.trainQueue));
    console.log('[final] last 3 log:');
    final.data.empire.log.slice(0,3).forEach(l => {
      const ts = new Date(l.at).toISOString().slice(11,19);
      console.log(`  ${ts}  ${l.kind}: ${l.text}`);
    });
  }

  console.log('\n[all-events]');
  events.filter(e => e.ev !== 'snapshot').forEach(e => {
    const ts = new Date(e.t).toISOString().slice(11,19);
    console.log(`  ${ts}  ${e.ev}: ${JSON.stringify(e.p).slice(0,200)}`);
  });

  setTimeout(() => process.exit(0), 500);
})();