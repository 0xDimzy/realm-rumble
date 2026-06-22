// scripts/test-train.js — probe training + upgrade flows
//
// Usage: node scripts/test-train.js

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'train' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();

  let snap = null;
  let toasts = [];
  let errors = [];

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { snap = s; });
  sock.on('toast', (t) => { toasts.push(t?.text || JSON.stringify(t)); });
  sock.on('error', (e) => { errors.push(JSON.stringify(e)); });
  sock.on('daily:state', (s) => console.log('[daily:state]', JSON.stringify(s)));

  await new Promise(res => {
    const iv = setInterval(() => { if (snap) { clearInterval(iv); res(); } }, 500);
    setTimeout(() => { clearInterval(iv); process.exit(1); }, 12000);
  });

  console.log('[1] snapshot ok');
  const empire = snap.empire;
  console.log(`    army before: ${JSON.stringify(empire.army)}`);
  console.log(`    buildings: ${empire.buildings.length} (barracks=${empire.buildings.filter(b => b.type === 'barracks').length})`);

  // PROBE A: train spearman in first idle barracks
  const idleBarracks = empire.buildings.find(b => b.type === 'barracks' && b.level === 1 && !b.job);
  if (idleBarracks) {
    console.log(`\n[A] training spearman in ${idleBarracks.id} (lvl=${idleBarracks.level})…`);
    sock.emit('train', { building: idleBarracks.id, unit: 'spearman', quantity: 1 });
  } else {
    console.log('\n[A] no idle barracks found');
  }

  await new Promise(r => setTimeout(r, 3000));
  console.log('    toasts so far:', toasts);

  // PROBE B: upgrade first lumber_camp
  const idleLC = empire.buildings.find(b => b.type === 'lumber_camp' && b.level === 1 && !b.job);
  if (idleLC) {
    console.log(`\n[B] upgrading ${idleLC.id} (lumber_camp lvl 1)…`);
    sock.emit('upgrade', { buildingId: idleLC.id });
  } else {
    console.log('\n[B] no idle lumber_camp found');
  }

  await new Promise(r => setTimeout(r, 3000));
  console.log('    toasts so far:', toasts);
  console.log('    errors so far:', errors);

  // PROBE C: try to attack a weak enemy (if any army)
  console.log(`\n[C] looking for attack target (army=${JSON.stringify(empire.army)})…`);
  const others = snap.others || [];
  const weakest = others
    .filter(o => !o.isBot && (o.armySize || 0) > 0 && (o.power || 0) < (empire.power * 1.5))
    .sort((a, b) => (a.power || 0) - (b.power || 0))
    .slice(0, 3);
  console.log(`    candidates: ${weakest.length}`);
  if (weakest.length && (empire.army.spearman + empire.army.archer + empire.army.knight) > 5) {
    const target = weakest[0];
    console.log(`    attacking ${target.name} (power=${target.power}, army=${target.armySize})…`);
    sock.emit('attack', { targetEmpireId: target.id, units: Math.floor((empire.army.spearman || 0) * 0.5) });
  } else {
    console.log('    no attack (insufficient army or no targets)');
  }

  await new Promise(r => setTimeout(r, 3000));
  console.log('    toasts:', toasts);
  console.log('    errors:', errors);

  // Final state check
  console.log('\n[D] re-fetching empire state…');
  await new Promise(r => setTimeout(r, 4000));
  const fresh = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (fresh.data?.ok) {
    const e = fresh.data.empire;
    console.log(`    army now:   ${JSON.stringify(e.army)}`);
    console.log(`    resources:  ${JSON.stringify(e.resources)}`);
    console.log(`    jobs in progress: ${e.buildings.filter(b => b.job).length}`);
    e.buildings.filter(b => b.job).forEach(b => console.log(`      ${b.type}@${b.id.slice(-8)}: ${JSON.stringify(b.job)}`));
  }

  // boss
  console.log(`\n[E] boss: ${snap.boss?.name} status=${snap.boss?.status} hp=${snap.boss?.hp}/${snap.boss?.maxHp}`);
  console.log('    emitting attackBoss with current army…');
  const totalUnits = Object.values(empire.army).reduce((a, b) => a + b, 0);
  if (totalUnits > 0) {
    sock.emit('attackBoss', { units: { spearman: empire.army.spearman || 0 } });
    await new Promise(r => setTimeout(r, 3000));
    console.log('    toasts:', toasts);
  }

  console.log('\n[done] probe complete');
  setTimeout(() => process.exit(0), 1000);
})();