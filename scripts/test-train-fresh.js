// scripts/test-train-fresh.js — fresh auth + clean train attempt

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();

  // Get fresh auth + fresh token
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'fresh' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const token = r.data.token;
  console.log('[1] fresh auth ok — token=' + token.slice(0, 12) + '…');

  // Wait a moment for any prior socket to settle
  await new Promise(r => setTimeout(r, 1000));

  const sock = createSocket();
  let snap = null;
  let allEvents = [];

  sock.on('connect', () => {
    console.log('[sock] connected — emitting hello');
    sock.emit('hello', token);
  });
  sock.onAny((event, ...args) => {
    if (['packet', 'pong', 'ping'].includes(event)) return;
    const summary = args.length === 1 ? (typeof args[0] === 'object' ? JSON.stringify(args[0]).slice(0, 200) : args[0]) : `${args.length} args`;
    console.log(`  [${event}]`, summary);
    allEvents.push({ event, summary });
  });
  sock.on('snapshot', (s) => { snap = s; });

  // wait for initial snapshot
  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  console.log(`\n[2] snapshot received — army=${JSON.stringify(snap.empire.army)}`);
  const idleB = snap.empire.buildings.find(b => b.type === 'barracks' && b.level === 1 && !b.job);
  if (!idleB) { console.error('no idle barracks'); process.exit(1); }
  console.log(`    idle barracks: ${idleB.id}`);

  // Fire ONE clean train
  console.log('\n[3] firing train(spearman) in', idleB.id);
  sock.emit('train', { building: idleB.id, unit: 'spearman', quantity: 1 });

  // Watch for 30s
  console.log('\n[4] watching for 30s…');
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (snap && snap.empire.trainQueue?.length) {
      console.log(`    t+${i}s  TRAIN QUEUE:`, JSON.stringify(snap.empire.trainQueue));
    }
  }

  // Final check
  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log(`\n[final] army: ${JSON.stringify(final.data.empire.army)}`);
    console.log(`        trainQueue: ${JSON.stringify(final.data.empire.trainQueue || [])}`);
    console.log(`        resources: ${JSON.stringify(final.data.empire.resources)}`);
  }
  console.log(`\n[events: ${allEvents.length}]`);
  setTimeout(() => process.exit(0), 500);
})();