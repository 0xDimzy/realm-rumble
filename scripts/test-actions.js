// scripts/test-actions.js — probe the actual emit costs/responses
//
// Usage: node scripts/test-actions.js
//
// Connects, gets snapshot, then tries cheap actions and prints what the
// server says back (toasts, errors). Used to map out costs empirically.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'probe' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let snap = null;

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => { if (!snap) snap = s; });
  sock.on('toast', (t) => console.log('[toast]', t?.text || JSON.stringify(t)));
  sock.on('error', (e) => console.log('[err]', JSON.stringify(e)));

  // Wait for initial snapshot
  await new Promise(res => {
    const iv = setInterval(() => {
      if (snap) { clearInterval(iv); res(); }
    }, 500);
    setTimeout(() => { clearInterval(iv); if (!snap) process.exit(1); }, 12000);
  });

  console.log('[1] snapshot received. empire power=', snap.empire.power);
  console.log('    resources:', JSON.stringify(snap.empire.resources));
  console.log('    army:', JSON.stringify(snap.empire.army));
  console.log('    buildings:', snap.empire.buildings.length, 'types:', [...new Set(snap.empire.buildings.map(b => b.type))].join(','));
  console.log();

  // PROBE 1: try to build a lumber_camp
  console.log('[2] probing BUILD lumber_camp at wx=20 wy=20…');
  sock.emit('build', { type: 'lumber_camp', wx: 20, wy: 20 });
  await new Promise(r => setTimeout(r, 2500));
  console.log();

  // PROBE 2: try to train spearman in barracks
  const barracks = snap.empire.buildings.find(b => b.type === 'barracks');
  if (barracks) {
    console.log(`[3] probing TRAIN spearman in ${barracks.id}…`);
    sock.emit('train', { building: barracks.id, unit: 'spearman', quantity: 1 });
    await new Promise(r => setTimeout(r, 2500));
  } else {
    console.log('[3] no barracks — skipping train probe');
  }
  console.log();

  // PROBE 3: get fresh snapshot to see what happened
  console.log('[4] re-fetching empire state…');
  await new Promise(r => setTimeout(r, 4000));
  const fresh = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  if (fresh.data?.ok) {
    console.log('    buildings now:', fresh.data.empire.buildings.length);
    const newOnes = fresh.data.empire.buildings.filter(b => !snap.empire.buildings.some(o => o.id === b.id));
    console.log('    new buildings:', newOnes.map(b => `${b.type}@(${b.wx},${b.wy})`).join(', ') || 'none');
    console.log('    army now:', JSON.stringify(fresh.data.empire.army));
    console.log('    resources now:', JSON.stringify(fresh.data.empire.resources));
  }
  console.log();

  // PROBE 4: daily state
  console.log('[5] emitting daily:get…');
  sock.emit('daily:get');
  await new Promise(r => setTimeout(r, 1500));
  console.log();

  // PROBE 5: read quests
  if (fresh.data?.empire?.quests?.length) {
    const unclaimed = fresh.data.empire.quests.filter(q => q.completed && !q.claimed);
    console.log(`[6] ${fresh.data.empire.quests.length} quests, ${unclaimed.length} ready to claim:`);
    unclaimed.slice(0, 5).forEach(q => console.log(`    ${q.id}: ${q.title || q.type} reward=${JSON.stringify(q.reward)}`));
  }
  console.log();

  // PROBE 6: boss state
  if (snap.boss) {
    console.log(`[7] boss "${snap.boss.name}" tier=${snap.boss.tier} hp=${snap.boss.hp}/${snap.boss.maxHp} status=${snap.boss.status}`);
    console.log(`    yourCooldownMs=${snap.boss.yourCooldownMs}`);
    console.log(`    topDamage:`, snap.boss.topDamage?.slice(0, 3));
  }
  console.log();

  console.log('[done] probe complete');
  setTimeout(() => process.exit(0), 1000);
})();