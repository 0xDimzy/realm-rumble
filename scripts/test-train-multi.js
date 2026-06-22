// scripts/test-train-multi.js — fire 10 trains, watch spearman count grow

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'multi' });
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

  console.log(`[init] army=${JSON.stringify(snap.empire.army)}`);

  // Fire 10 trains spread across 10 barracks
  const idle = snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job).slice(0, 10);
  console.log(`[fire] ${idle.length} trains across ${idle.length} barracks`);
  for (const b of idle) {
    sock.emit('train', { building: b.id, unit: 'spearman', quantity: 1 });
    await new Promise(r => setTimeout(r, 50));
  }

  // Watch for 60s
  console.log('\n[watch] 60s:');
  let last = '';
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const key = JSON.stringify({
      a: snap.empire.army,
      q: (snap.empire.trainQueue || []).length,
      food: Math.floor(snap.empire.resources.food),
      wood: Math.floor(snap.empire.resources.wood),
    });
    if (key !== last) { console.log(`  t+${i}s: ${key}`); last = key; }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final-REST] army:', JSON.stringify(final.data.empire.army));
    console.log('[final-REST] trainQueue:', JSON.stringify(final.data.empire.trainQueue || []));
  }
  setTimeout(() => process.exit(0), 500);
})();