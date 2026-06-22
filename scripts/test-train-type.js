// scripts/test-train-type.js — fire train with building TYPE (not id)

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'type' });
  if (!r.data?.ok) {
    console.log('AUTH FAILED');
    process.exit(1);
  }

  const sock = createSocket();
  let snap = null;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', s => snap = s);
  sock.on('toast', t => console.log('  TOAST:', t?.text || JSON.stringify(t)));
  sock.on('error', e => console.log('  ERROR:', JSON.stringify(e)));

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 200);
    setTimeout(() => process.exit(1), 12000);
  });

  console.log('[init] army:', JSON.stringify(snap.empire.army));

  // Try with TYPE
  console.log('[fire] emit {building: "barracks", unit: "spearman", quantity: 1}');
  sock.emit('train', { building: 'barracks', unit: 'spearman', quantity: 1 });

  for (let i = 0; i < 25; i++) {
    await new Promise(r => setTimeout(r, 1000));
    if (snap?.empire?.trainQueue?.length > 0) {
      console.log(`[t+${i}s] trainQueue:`, JSON.stringify(snap.empire.trainQueue));
      break;
    }
    if (snap?.empire?.army?.spearman > 1) {
      console.log(`[t+${i}s] spearman increased:`, JSON.stringify(snap.empire.army));
      break;
    }
  }

  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final] army:', JSON.stringify(final.data.empire.army));
    console.log('[final] trainQueue:', JSON.stringify(final.data.empire.trainQueue));
    console.log('[final] last 3 log:');
    final.data.empire.log.slice(0,3).forEach(l => {
      const ts = new Date(l.at).toISOString().slice(11,19);
      console.log(`  ${ts}  ${l.kind}: ${l.text}`);
    });
  }
  setTimeout(() => process.exit(0), 500);
})();