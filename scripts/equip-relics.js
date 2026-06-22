// scripts/equip-relics.js — equip best 3 relics (correct event: market:equip)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'equip' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let captured = false;
  let snapshot = null;

  const score = (effect) => {
    let s = 0;
    if (effect.includes('+50 power')) s += 100;
    if (effect.includes('+10% gather')) s += 30;
    if (effect.includes('+8% speed')) s += 20;
    if (effect.includes('+6% gather')) s += 10;
    if (effect.includes('+4% speed')) s += 8;
    return s;
  };

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => {
    if (captured) return;
    captured = true;
    snapshot = s;
    const equipable = s.inventory.filter(i => i.canEquip && !i.equipped && !i.listed);
    const top = equipable.sort((a, b) => score(b.effect) - score(a.effect)).slice(0, 3);
    console.log(`[snapshot] ${s.inventory.length} relics, ${equipable.length} equipable, top 3:`);
    top.forEach((i, idx) => console.log(`  [${idx}] ${i.name} (${i.effect}) score=${score(i.effect)}`));
    let n = 0;
    function equipNext() {
      if (n >= top.length) { console.log('done'); return setTimeout(() => process.exit(0), 2000); }
      const it = top[n++];
      console.log(`[${n-1}] equip ${it.name} → market:equip ${it.instanceId}`);
      sock.emit('market:equip', { instanceId: it.instanceId });
      setTimeout(equipNext, 2000);
    }
    setTimeout(equipNext, 1500);
  });
  sock.on('toast', (t) => console.log('  TOAST:', t.kind || '', t.text || ''));
  setTimeout(() => process.exit(0), 20000);
})();
