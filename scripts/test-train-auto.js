// scripts/test-train-auto.js — try without building field, server auto-picks barracks

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'auto' });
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

  // Try without building field
  console.log('\n[A] emit {unit: spearman, quantity: 1}');
  sock.emit('train', { unit: 'spearman', quantity: 1 });
  await new Promise(r => setTimeout(r, 3000));

  // Try without quantity
  console.log('[B] emit {building: id, unit: spearman}');
  sock.emit('train', { building: 'bld_dbf3947ef4814506', unit: 'spearman' });
  await new Promise(r => setTimeout(r, 3000));

  // Try army object as quantity
  console.log('[C] emit {building: id, unit: spearman, quantity: {spearman: 1}}');
  sock.emit('train', { building: 'bld_dbf3947ef4814506', unit: 'spearman', quantity: { spearman: 1 } });
  await new Promise(r => setTimeout(r, 3000));

  // Try 'qty' field
  console.log('[D] emit {building: id, unit: spearman, qty: 1}');
  sock.emit('train', { building: 'bld_dbf3947ef4814506', unit: 'spearman', qty: 1 });
  await new Promise(r => setTimeout(r, 3000));

  // Try without unit (just building)
  console.log('[E] emit {building: id, type: spearman, amount: 1}');
  sock.emit('train', { building: 'bld_dbf3947ef4814506', type: 'spearman', amount: 1 });
  await new Promise(r => setTimeout(r, 3000));

  // Watch
  console.log('\n[watch] 20s:');
  let last = '';
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const k = JSON.stringify({ a: snap.empire.army, q: (snap.empire.trainQueue || []).length });
    if (k !== last) { console.log(`  t+${i}s: ${k}`); last = k; }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final] army:', JSON.stringify(final.data.empire.army));
    console.log('[final] last 3 log:');
    final.data.empire.log.slice(0,3).forEach(l => {
      const ts = new Date(l.at).toISOString().slice(11,19);
      console.log(`  ${ts}  ${l.kind}: ${l.text}`);
    });
  }
  setTimeout(() => process.exit(0), 500);
})();