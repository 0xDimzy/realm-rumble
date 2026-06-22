// scripts/test-upgrade.js — probe upgrade action

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'upgrade' });
  if (!r.data?.ok) process.exit(1);

  const sock = createSocket();
  let snap = null;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { snap = s; });
  sock.on('toast', (t) => console.log('  TOAST:', t?.text || JSON.stringify(t)));
  sock.on('error', (e) => console.log('  ERR:', JSON.stringify(e)));
  sock.onAny((event, ...args) => {
    if (['packet','pong','ping','snapshot','hub:history','hub:online'].includes(event)) return;
    console.log(`  [${event}]`, args.length === 1 ? JSON.stringify(args[0]).slice(0, 150) : '');
  });

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  console.log('[init] army:', JSON.stringify(snap.empire.army));
  console.log('[init] resources:', JSON.stringify(snap.empire.resources));
  const lc = snap.empire.buildings.find(b => b.type === 'lumber_camp' && b.level === 1 && !b.job);
  console.log('[init] lumber_camp lvl 1:', lc?.id);

  if (lc) {
    console.log(`\n[fire] upgrade ${lc.id}`);
    sock.emit('upgrade', { buildingId: lc.id });
  }

  await new Promise(r => setTimeout(r, 2000));

  // Now try train again after a small wait
  const idleB = snap.empire.buildings.find(b => b.type === 'barracks' && b.level === 1 && !b.job);
  if (idleB) {
    console.log(`\n[fire] train spearman in ${idleB.id}`);
    sock.emit('train', { building: idleB.id, unit: 'spearman', quantity: 1 });
  }

  // Watch
  console.log('\n[watch] 20s:');
  let last = '';
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (!snap) continue;
    const k = JSON.stringify({ a: snap.empire.army, q: snap.empire.trainQueue || [], j: snap.empire.buildings.filter(b => b.job).map(b => `${b.type}@${b.id.slice(-8)}`).sort(), w: snap.empire.resources.wood.toFixed(0) });
    if (k !== last) { console.log(`  t+${i}s: ${k}`); last = k; }
  }

  setTimeout(() => process.exit(0), 500);
})();