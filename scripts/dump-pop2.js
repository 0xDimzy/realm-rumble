require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'pop2' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let done = false;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => {
    if (done) return;
    done = true;
    const e = s.empire;
    // Sum populationProvided by building type
    const popByType = {};
    let totalPop = 0;
    for (const b of e.buildings) {
      const pp = b.populationProvided ?? 0;
      popByType[b.type] = (popByType[b.type] || 0) + pp;
      totalPop += pp;
    }
    console.log('=== POPULATION BY BUILDING ===');
    Object.entries(popByType).forEach(([k, v]) => console.log(`  ${k}: ${v}`));
    console.log(`  TOTAL POP PROVIDED: ${totalPop}`);
    const armyTotal = Object.values(e.army).reduce((a, b) => a + b, 0);
    console.log(`  ARMY SIZE: ${armyTotal}`);
    console.log(`  FREE: ${totalPop - armyTotal}`);
    // dump one building of each type for reference
    console.log('\n=== sample buildings ===');
    const seen = new Set();
    for (const b of e.buildings) {
      if (seen.has(b.type)) continue;
      seen.add(b.type);
      console.log(`  ${b.type}: id=${b.id.slice(0,16)} level=${b.level} pop=${b.populationProvided}`);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
})();
