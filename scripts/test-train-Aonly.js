// scripts/test-train-Aonly.js — isolate variant A and watch trainQueue carefully

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'Aonly' });
  if (!r.data?.ok) process.exit(1);

  const sock = createSocket();
  let snap = null;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { snap = s; });
  sock.on('toast', (t) => console.log('  TOAST:', t?.text || JSON.stringify(t)));
  sock.on('error', (e) => console.log('  ERR:', JSON.stringify(e)));

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  const idle = snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job)[0];
  console.log(`[init] army=${JSON.stringify(snap.empire.army)}`);
  console.log(`[init] food=${snap.empire.resources.food} wood=${snap.empire.resources.wood}`);
  console.log(`[init] idle barracks id=${idle.id}, queue=${JSON.stringify(snap.empire.trainQueue || [])}`);

  // Variant A ONLY
  console.log('\n[A] firing train {building:id, unit:spearman, quantity:1}');
  sock.emit('train', { building: idle.id, unit: 'spearman', quantity: 1 });

  // Watch 25s and log every change
  console.log('\n[watch] 25s:');
  let last = '';
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const key = JSON.stringify({
      a: snap.empire.army,
      q: snap.empire.trainQueue || [],
      food: Math.floor(snap.empire.resources.food),
      wood: Math.floor(snap.empire.resources.wood),
    });
    if (key !== last) {
      console.log(`  t+${i}s: ${key}`);
      last = key;
    }
  }

  // Final REST
  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final-REST] army:', JSON.stringify(final.data.empire.army));
    console.log('[final-REST] trainQueue:', JSON.stringify(final.data.empire.trainQueue || []));
  }
  setTimeout(() => process.exit(0), 500);
})();