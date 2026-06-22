// scripts/test-train-fresh-barracks.js — try a different barracks (avoid cooldown)

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'freshbarracks' });
  if (!r.data?.ok) process.exit(1);

  const sock = createSocket();
  let snap = null;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { snap = s; });
  sock.on('toast', (t) => console.log('  TOAST:', t?.text || JSON.stringify(t)));

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  console.log('[init] army:', JSON.stringify(snap.empire.army));

  // Pick a DIFFERENT barracks
  const idle = snap.empire.buildings.find(b => b.type === 'barracks' && !b.job && b.id !== 'bld_14691c93236c4895');
  console.log(`[fire] train spearman in DIFFERENT barracks ${idle.id}`);
  sock.emit('train', { building: idle.id, unit: 'spearman', quantity: 1 });

  // Watch 30s
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const k = JSON.stringify({ a: snap.empire.army, q: (snap.empire.trainQueue || []).length });
    if (i % 5 === 0) console.log(`  t+${i}s: ${k}`);
  }

  // Final REST
  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final-REST] army:', JSON.stringify(final.data.empire.army));
    console.log('[final-REST] trainQueue:', JSON.stringify(final.data.empire.trainQueue || []));
    console.log('[final-REST] last 5 log:');
    final.data.empire.log.slice(0,5).forEach(l => {
      const ts = new Date(l.at).toISOString().slice(11,19);
      console.log(`  ${ts}  ${l.kind}: ${l.text}`);
    });
  }
  setTimeout(() => process.exit(0), 500);
})();