require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

// Hardcoded from /tmp/rr_bundle.js
const POP = { town_center: 8, house: 6, keep: 10, temple: 4, wonder: 30 };
const popAt = (type, level) => POP[type] ? Math.round(POP[type] * (1 + (level-1)*0.5)) : 0;

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'cap' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let done = false;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => {
    if (done) return;
    done = true;
    const e = s.empire;
    let totalCap = 0;
    const popByType = {};
    for (const b of e.buildings) {
      const p = popAt(b.type, b.level);
      if (p > 0) {
        popByType[b.type] = (popByType[b.type] || 0) + p;
        totalCap += p;
      }
    }
    let used = 0;
    for (const [u, c] of Object.entries(e.army)) used += c;
    used += (e.army.knight || 0);
    for (const tq of e.trainQueue || []) used += tq.quantity;
    console.log('=== POP CALC ===');
    Object.entries(popByType).forEach(([k,v]) => console.log(`  ${k}: +${v}`));
    console.log(`  TOTAL CAP: ${totalCap}`);
    console.log(`  USED: ${used}`);
    console.log(`  FREE: ${totalCap - used}`);
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
})();
