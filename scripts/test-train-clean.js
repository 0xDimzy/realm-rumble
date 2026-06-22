// scripts/test-train-clean.js — single clean train attempt with full logging

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'clean' });
  if (!r.data?.ok) process.exit(1);

  // BEFORE
  const before = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  console.log('[BEFORE] army:', JSON.stringify(before.data.empire.army));
  console.log('[BEFORE] trainQueue:', JSON.stringify(before.data.empire.trainQueue || []));
  console.log('[BEFORE] resources:', JSON.stringify(before.data.empire.resources));
  console.log('[BEFORE] daily:', JSON.stringify(before.data.empire.daily));

  const sock = createSocket();
  let snap = null;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { snap = s; });
  sock.on('toast', (t) => console.log('  TOAST:', JSON.stringify(t)));

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  const idle = snap.empire.buildings.find(b => b.type === 'barracks' && !b.job);
  console.log(`\n[FIRE] train spearman in ${idle.id}`);
  sock.emit('train', { building: idle.id, unit: 'spearman', quantity: 1 });

  // Wait 5s and check via REST (since socket snapshots might be slow)
  await new Promise(r => setTimeout(r, 5000));
  const mid = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  console.log('\n[+5s] army:', JSON.stringify(mid.data.empire.army));
  console.log('[+5s] trainQueue:', JSON.stringify(mid.data.empire.trainQueue || []));
  console.log('[+5s] resources:', JSON.stringify(mid.data.empire.resources));

  await new Promise(r => setTimeout(r, 15000));
  const after = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  console.log('\n[+20s] army:', JSON.stringify(after.data.empire.army));
  console.log('[+20s] trainQueue:', JSON.stringify(after.data.empire.trainQueue || []));
  console.log('[+20s] resources:', JSON.stringify(after.data.empire.resources));

  // Log tail (last 5 entries)
  console.log('\n[LOG last 5]');
  after.data.empire.log.slice(-5).forEach(l => console.log(`  ${new Date(l.at).toISOString()}  ${l.kind}: ${l.text}`));

  setTimeout(() => process.exit(0), 500);
})();