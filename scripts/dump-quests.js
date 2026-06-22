require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'dump-q' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let captured = false;

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (snap) => {
    if (captured) return;
    captured = true;

    const e = snap.empire;
    console.log('=== QUESTS ===');
    if (e.quests) {
      e.quests.forEach((q, i) => console.log(`  [${i}]`, JSON.stringify(q)));
    } else console.log('  no quests field');

    console.log('\n=== DAILY ===');
    console.log(JSON.stringify(e.daily, null, 2));

    console.log('\n=== ACHIEVEMENTS ===');
    if (e.achievements) e.achievements.forEach((a, i) => console.log(`  [${i}]`, JSON.stringify(a)));

    console.log('\n=== BATTLES (last 3) ===');
    if (e.battles) e.battles.slice(0, 3).forEach((b, i) => console.log(`  [${i}]`, JSON.stringify(b)));

    console.log('\n=== TRAITS ===');
    if (e.traits) e.traits.forEach((t, i) => console.log(`  [${i}]`, JSON.stringify(t)));

    console.log('\n=== BUILDING TYPES ===');
    const types = {};
    e.buildings.forEach(b => { types[b.type] = (types[b.type]||0) + 1; });
    console.log('  ', JSON.stringify(types));

    console.log('\n=== INVENTORY ===');
    if (snap.inventory) snap.inventory.forEach((it, i) => console.log(`  [${i}]`, JSON.stringify(it)));

    process.exit(0);
  });
  sock.on('toast', (t) => console.log('TOAST:', JSON.stringify(t)));
  setTimeout(() => process.exit(1), 12000);
})();
