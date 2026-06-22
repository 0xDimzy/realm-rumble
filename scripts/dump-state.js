// scripts/dump-state.js — quick state dump
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'state' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let captured = false;

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (snap) => {
    if (captured) return;
    captured = true;
    const e = snap.empire;
    console.log('=== STATE ===');
    console.log(`power:        ${e.power}`);
    console.log(`coins:        ${e.coins}`);
    console.log(`raidsWon:     ${e.raidsWon} | lost: ${e.raidsLost}`);
    console.log(`army:         ${JSON.stringify(e.army)}`);
    console.log(`trainQueue:   ${e.trainQueue.length}`);
    console.log(`resources:    ${JSON.stringify(e.resources)}`);
    console.log(`buildings:    ${e.buildings.length} total`);
    console.log(`achievements: ${e.achievements.length} → ${e.achievements.join(', ')}`);

    const claimable = e.quests.filter(q => q.completed && !q.claimed);
    const inProgress = e.quests.filter(q => !q.completed && q.progress > 0);
    const done = e.quests.filter(q => q.completed && q.claimed);
    console.log(`\nquests: ${e.quests.length} total | ${done.length} done+claimed | ${claimable.length} claimable NOW | ${inProgress.length} in progress`);
    if (claimable.length) console.log(`  claimable: ${claimable.map(q => q.questId).join(', ')}`);

    const equipped = snap.inventory.filter(i => i.equipped);
    console.log(`\ninventory: ${snap.inventory.length} relics | equipped: ${equipped.length}`);
    equipped.forEach(i => console.log(`  + ${i.name} (${i.effect})`));

    const b = snap.boss;
    if (b && b.alive) console.log(`\nboss: ${b.name} HP=${b.hp}/${b.maxHp} (${(b.hp/b.maxHp*100).toFixed(0)}%) | yourDamage=${b.yourDamage} | cooldown=${(b.yourCooldownMs/1000).toFixed(0)}s`);

    const t = snap.tournament;
    if (t && !t.joined) console.log(`\ntournament: entryFee=${t.entryFee} count=${t.count}/${t.size} lastPrize=${t.lastChampion?.prize || '?'}`);

    process.exit(0);
  });
  setTimeout(() => process.exit(1), 12000);
})();
