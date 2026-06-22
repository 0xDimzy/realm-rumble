// scripts/test-train-spaced.js — fire 1 train every 30s, log each attempt

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'spaced' });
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

  // Try one train every 30s — up to 5 attempts
  for (let i = 0; i < 5; i++) {
    const idle = snap.empire.buildings.find(b => b.type === 'barracks' && !b.job);
    if (!idle) { console.log(`[${i}] no idle barracks`); break; }
    console.log(`[${i}] train spearman in ${idle.id} — army=${JSON.stringify(snap.empire.army)}`);
    sock.emit('train', { building: idle.id, unit: 'spearman', quantity: 1 });
    await new Promise(r => setTimeout(r, 30000));
  }

  // Final check
  const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (final.data?.ok) {
    console.log('\n[final] army:', JSON.stringify(final.data.empire.army));
    console.log('[final] last 6 log:');
    final.data.empire.log.slice(-6).forEach(l => {
      const ts = new Date(l.at).toISOString().slice(11, 19);
      console.log(`  ${ts}  ${l.kind}: ${l.text}`);
    });
  }
  setTimeout(() => process.exit(0), 500);
})();