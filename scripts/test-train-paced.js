// scripts/test-train-paced.js — fire 1 train at a time, 5s apart

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'paced' });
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

  // Fire 1 train per 3s
  for (let i = 0; i < 10; i++) {
    const idle = snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job);
    if (idle.length === 0) {
      console.log(`[${i}] no idle barracks, waiting…`);
      await new Promise(r => setTimeout(r, 3000));
      continue;
    }
    const b = idle[0];
    console.log(`[${i}] train spearman in ${b.id}`);
    sock.emit('train', { building: b.id, unit: 'spearman', quantity: 1 });
    await new Promise(r => setTimeout(r, 3000));
  }

  // Watch final 25s
  console.log('\n[watch] 25s:');
  let last = '';
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const k = JSON.stringify({ a: snap.empire.army, q: (snap.empire.trainQueue || []).length, food: Math.floor(snap.empire.resources.food), wood: Math.floor(snap.empire.resources.wood) });
    if (k !== last) { console.log(`  t+${i}s: ${k}`); last = k; }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final] army:', JSON.stringify(final.data.empire.army));
    console.log('[final] trainQueue:', JSON.stringify(final.data.empire.trainQueue || []));
  }
  setTimeout(() => process.exit(0), 500);
})();