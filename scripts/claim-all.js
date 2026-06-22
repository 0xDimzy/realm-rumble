// scripts/claim-all.js — claim completed quests, daily rewards, equip relics
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'claim' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  const dailyQuests = [];  // captured from daily:state
  let quests = [];          // captured from snapshot
  let inventory = [];
  let phase = 'snapshot';

  sock.on('connect', () => sock.emit('hello', r.data.token));

  function act() {
    if (phase === 'snapshot') return;  // wait for snapshot first
    if (phase === 'claim-quests') {
      const ready = quests.filter(q => q.completed && !q.claimed);
      if (ready.length === 0) {
        console.log('No quests to claim.');
        phase = 'claim-daily';
        return setTimeout(act, 500);
      }
      const q = ready[0];
      console.log(`Claiming quest: ${q.questId}`);
      sock.emit('claimQuest', { questId: q.questId });
      // wait for toast/ack
      return setTimeout(act, 2000);
    }
    if (phase === 'claim-daily') {
      if (dailyQuests.length === 0) {
        sock.emit('daily:get');
        return setTimeout(act, 2000);
      }
      const dq = dailyQuests.find(d => d.progress >= d.target && !d.claimed);
      if (!dq) {
        console.log('No daily to claim.');
        phase = 'equip';
        return setTimeout(act, 500);
      }
      console.log(`Claiming daily: ${dq.id} (${dq.label}) → ${dq.rewardText}`);
      sock.emit('daily:claim', { id: dq.id });
      return setTimeout(act, 2000);
    }
    if (phase === 'equip') {
      // Pick top 3 canEquip relics (sort by power effect)
      const equipable = inventory.filter(i => i.canEquip && !i.equipped && !i.listed);
      if (equipable.length === 0) {
        console.log('No equipable relics.');
        return process.exit(0);
      }
      // Simple priority: +50 power > +gather+speed > +speed > +gather
      const score = (i) => {
        let s = 0;
        if (i.effect.includes('+50 power')) s += 100;
        if (i.effect.includes('+10% gather')) s += 30;
        if (i.effect.includes('+8% speed')) s += 20;
        if (i.effect.includes('+6% gather')) s += 10;
        return s;
      };
      const top = equipable.sort((a, b) => score(b) - score(a)).slice(0, 3);
      const it = top[0];
      console.log(`Equipping: ${it.name} (${it.effect})`);
      sock.emit('equipItem', { instanceId: it.instanceId });
      if (top.length === 1) {
        setTimeout(() => process.exit(0), 2000);
        return;
      }
      return setTimeout(act, 2000);
    }
  }

  sock.on('snapshot', (snap) => {
    if (phase !== 'snapshot') return;
    phase = 'claim-quests';
    quests = snap.empire.quests || [];
    inventory = snap.inventory || [];
    console.log(`[snapshot] ${quests.length} quests, ${inventory.length} relics, ${quests.filter(q => q.completed && !q.claimed).length} to claim`);
    setTimeout(act, 1000);
  });

  sock.on('daily:state', (state) => {
    dailyQuests.length = 0;
    dailyQuests.push(...(state.quests || []));
    console.log(`[daily:state] ${dailyQuests.length} daily quests, ${dailyQuests.filter(d => d.progress >= d.target && !d.claimed).length} claimable`);
  });

  sock.on('toast', (t) => console.log('TOAST:', t.kind || '', t.text || ''));

  setTimeout(() => { console.log('timeout'); process.exit(0); }, 60000);
})();
