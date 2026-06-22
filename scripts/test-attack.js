// scripts/test-attack.js — probe attack emit format

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'attack' });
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

  // Find a weak AI target
  const empires = await http.request('GET', '/api/empires');
  if (empires.data?.ok) {
    const targets = empires.data.rows
      .filter(e => e.isBot && e.age !== 'bot')
      .sort((a, b) => a.power - b.power)
      .slice(0, 5);
    console.log('[targets] weakest bots:');
    targets.forEach(t => console.log(`  ${t.id}  ${t.name}  power=${t.power}  age=${t.age}`));

    if (targets.length > 0) {
      const target = targets[0];
      console.log(`\n[fire] attack ${target.name} (${target.id}) with villager`);
      sock.emit('attack', { targetEmpireId: target.id, units: { villager: 1 } });

      // Watch
      for (let i = 0; i < 25; i++) {
        await new Promise(r => setTimeout(r, 1000));
        if (snap?.empire?.outgoingMarches?.length > 0) {
          console.log(`[t+${i}s] outgoingMarches:`, JSON.stringify(snap.empire.outgoingMarches));
          break;
        }
      }

      const final = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
      if (final.data?.ok) {
        console.log('\n[final] outgoing:', final.data.empire.outgoingMarches.length);
        console.log('[final] last 3 log:');
        final.data.empire.log.slice(0,3).forEach(l => {
          const ts = new Date(l.at).toISOString().slice(11,19);
          console.log(`  ${ts}  ${l.kind}: ${l.text}`);
        });
      }
    }
  }
  setTimeout(() => process.exit(0), 500);
})();