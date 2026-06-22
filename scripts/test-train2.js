// scripts/test-train2.js — patient probe with all events captured + ACK

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'train2' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();

  let snap = null;
  const allEvents = [];

  sock.on('connect', () => {
    console.log('[sock] connected (id=' + sock.id + ')');
    sock.emit('hello', r.data.token, (ack) => {
      console.log('[hello-ack]', JSON.stringify(ack));
    });
  });
  sock.onAny((event, ...args) => {
    if (event.startsWith('packet')) return;
    if (event === 'pong') return;
    if (event === 'ping') return;
    if (event === 'connect') return;
    console.log('[on]', event, args.length === 1 ? JSON.stringify(args[0]).slice(0, 200) : `(${args.length} args)`);
  });
  sock.on('snapshot', (s) => { snap = s; });

  // Wait for snapshot
  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 500);
    setTimeout(() => process.exit(1), 12000);
  });

  console.log(`\n[1] snapshot received — empire power=${snap.empire.power} army=${JSON.stringify(snap.empire.army)}\n`);

  // Try train with ack
  const idleBarracks = snap.empire.buildings.find(b => b.type === 'barracks' && b.level === 1 && !b.job);
  console.log('[A] training spearman in', idleBarracks.id, 'with ACK callback…');
  sock.emit('train', { building: idleBarracks.id, unit: 'spearman', quantity: 1 }, (ack) => {
    console.log('[train-ack]', JSON.stringify(ack));
  });
  await new Promise(r => setTimeout(r, 8000));
  console.log();

  // Wait for snapshot update
  await new Promise(r => setTimeout(r, 12000));

  // Check fresh state
  const fresh = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (fresh.data?.ok) {
    const e = fresh.data.empire;
    console.log(`\n[final] army: ${JSON.stringify(e.army)}`);
    console.log(`        resources: ${JSON.stringify(e.resources)}`);
    console.log(`        jobs: ${e.buildings.filter(b => b.job).length}`);
    e.buildings.filter(b => b.job).forEach(b => console.log(`          ${b.type}: ${JSON.stringify(b.job)}`));
  }
  console.log(`\n[events captured: ${allEvents.length}]`);
  setTimeout(() => process.exit(0), 1000);
})();