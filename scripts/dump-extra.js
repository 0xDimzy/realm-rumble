require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'dump-extra' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let captured = false;

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (snap) => {
    if (captured) return;
    captured = true;
    const e = snap.empire;
    // Look for population-related fields
    const popKeys = Object.keys(e).filter(k => /pop|cap|army|house|limit|max|provided|storage|capacity/i.test(k));
    console.log('POP/CAP related keys:', popKeys);
    popKeys.forEach(k => console.log(`  ${k}:`, JSON.stringify(e[k]).slice(0, 200)));

    // Buildings count by level
    const lvlByType = {};
    e.buildings.forEach(b => { lvlByType[b.type] = lvlByType[b.type] || {}; lvlByType[b.type][b.level] = (lvlByType[b.type][b.level]||0)+1; });
    console.log('\nBUILDING LEVELS:');
    Object.entries(lvlByType).forEach(([t, lvls]) => console.log(`  ${t}: ${JSON.stringify(lvls)}`));

    // Train queue
    console.log('\nTRAIN QUEUE:', JSON.stringify(e.trainQueue));

    // Check for daily after emitting daily:get
    sock.emit('daily:get');
  });

  sock.on('daily:state', (state) => {
    console.log('\n=== DAILY STATE (after daily:get) ===');
    console.log(JSON.stringify(state, null, 2).slice(0, 2000));
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 12000);
})();
