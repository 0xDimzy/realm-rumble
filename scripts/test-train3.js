// scripts/test-train3.js — patient probe: fire 5 trains, watch state evolve

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'train3' });
  if (!r.data?.ok) process.exit(1);
  const sock = createSocket();

  let snap = null;
  let snapCount = 0;
  let lastArmy = null;

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { snap = s; snapCount++; });
  sock.on('toast', (t) => console.log('  >> TOAST:', t?.text || JSON.stringify(t)));
  sock.on('error', (e) => console.log('  >> ERROR:', JSON.stringify(e)));

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 10000);
  });

  console.log('[1] initial snapshot');
  console.log(`    army: ${JSON.stringify(snap.empire.army)}`);
  console.log(`    resources: ${JSON.stringify(snap.empire.resources)}`);
  console.log(`    barracks (idle): ${snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job).length}`);

  // Fire 5 train requests spread across different barracks
  console.log('\n[2] firing 5 train requests over 5 different barracks…');
  const idleBarracks = snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job).slice(0, 5);
  for (const b of idleBarracks) {
    console.log(`    → train spearman in ${b.id}`);
    sock.emit('train', { building: b.id, unit: 'spearman', quantity: 1 });
    await new Promise(r => setTimeout(r, 200));
  }

  // Watch for changes
  console.log('\n[3] watching state for 25s…');
  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (snap && JSON.stringify(snap.empire.army) !== lastArmy) {
      console.log(`    t+${i}s  army: ${JSON.stringify(snap.empire.army)} | jobs: ${snap.empire.buildings.filter(b => b.job).length} | snapCount: ${snapCount}`);
      lastArmy = JSON.stringify(snap.empire.army);
    }
  }

  // Final state check via REST
  console.log('\n[4] final REST check…');
  await new Promise(r => setTimeout(r, 3000));
  const fresh = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (fresh.data?.ok) {
    console.log(`    army: ${JSON.stringify(fresh.data.empire.army)}`);
    console.log(`    resources: ${JSON.stringify(fresh.data.empire.resources)}`);
    console.log(`    buildings (jobs): ${fresh.data.empire.buildings.filter(b => b.job).length}`);
  }

  setTimeout(() => process.exit(0), 1000);
})();