// scripts/test-train-variants.js — try different train emit formats

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'variants' });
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

  const idleB = snap.empire.buildings.filter(b => b.type === 'barracks' && !b.job);
  const idle = idleB[0];
  console.log(`[init] army=${JSON.stringify(snap.empire.army)} food=${snap.empire.resources.food} wood=${snap.empire.resources.wood}`);
  console.log(`[init] idle barracks=${idleB.length}, sample id=${idle.id}`);

  // VARIANT A: building = id (what bundle shows)
  console.log('\n[A] train {building: id, unit: spearman, quantity: 1}');
  sock.emit('train', { building: idle.id, unit: 'spearman', quantity: 1 });
  await new Promise(r => setTimeout(r, 1500));

  // VARIANT B: building = type
  console.log('[B] train {building: "barracks", unit: spearman, quantity: 1}');
  sock.emit('train', { building: 'barracks', unit: 'spearman', quantity: 1 });
  await new Promise(r => setTimeout(r, 1500));

  // VARIANT C: maybe needs unit ID or full config
  console.log('[C] train {buildingId: id, unit: "spearman", quantity: 1}');
  sock.emit('train', { buildingId: idle.id, unit: 'spearman', quantity: 1 });
  await new Promise(r => setTimeout(r, 1500));

  // VARIANT D: snake_case 'unit_type'
  console.log('[D] train {building: id, unit_type: "spearman", quantity: 1}');
  sock.emit('train', { building: idle.id, unit_type: 'spearman', quantity: 1 });
  await new Promise(r => setTimeout(r, 1500));

  // VARIANT E: maybe units is an object
  console.log('[E] train {building: id, units: {spearman: 1}}');
  sock.emit('train', { building: idle.id, units: { spearman: 1 } });
  await new Promise(r => setTimeout(r, 1500));

  // VARIANT F: just kind
  console.log('[F] train {kind: "spearman", building: id, qty: 1}');
  sock.emit('train', { kind: 'spearman', building: idle.id, qty: 1 });
  await new Promise(r => setTimeout(r, 1500));

  // VARIANT G: quantity = 5
  console.log('[G] train {building: id, unit: spearman, quantity: 5}');
  sock.emit('train', { building: idle.id, unit: 'spearman', quantity: 5 });
  await new Promise(r => setTimeout(r, 2000));

  // Watch
  console.log('\n[watch] 15s:');
  let last = '';
  for (let i = 0; i < 15; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const k = JSON.stringify({ a: snap.empire.army, q: snap.empire.trainQueue || [] });
    if (k !== last) { console.log(`  t+${i}s: ${k}`); last = k; }
  }
  setTimeout(() => process.exit(0), 500);
})();