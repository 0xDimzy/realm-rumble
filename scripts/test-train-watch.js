// scripts/test-train-watch.js — fire train and dump every snapshot's relevant fields

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'watch' });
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
  console.log('[init] barracks idle:', snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job).length);

  // Fire 3 trains and dump every snapshot that comes in
  console.log('\n[fire] 3 trains…');
  const idle = snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job).slice(0, 3);
  for (const b of idle) {
    sock.emit('train', { building: b.id, unit: 'spearman', quantity: 1 });
    await new Promise(r => setTimeout(r, 100));
  }

  // Now watch snapshots for 35s — print only the fields we care about
  console.log('\n[watch] 35s of snapshots:');
  let lastKey = '';
  for (let i = 0; i < 35; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const armyKey = JSON.stringify(snap.empire.army);
    const trainKey = JSON.stringify(snap.empire.trainQueue || []);
    const woodKey = snap.empire.resources?.wood?.toFixed(0);
    const foodKey = snap.empire.resources?.food?.toFixed(0);
    const jobsKey = snap.empire.buildings.filter(b => b.job).length;
    const key = `${armyKey}|${trainKey}|w${woodKey}|f${foodKey}|j${jobsKey}`;
    if (key !== lastKey) {
      console.log(`  t+${i}s  army=${armyKey} queue=${trainKey} wood=${woodKey} food=${foodKey} jobs=${jobsKey}`);
      lastKey = key;
    }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log(`\n[final] army: ${JSON.stringify(final.data.empire.army)}`);
    console.log(`        trainQueue: ${JSON.stringify(final.data.empire.trainQueue || [])}`);
  }
  setTimeout(() => process.exit(0), 500);
})();