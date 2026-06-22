// scripts/claim-all2.js — claim 5 quest + 1 daily + equip 3 relics (hardcoded IDs)
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

const QUESTS_TO_CLAIM = ['q_army_10','q_first_raid','q_army_40','q_raids_3','q_army_25'];
const DAILY_TO_CLAIM = ['dq_raids'];  // 2/2 complete
const RELICS_TO_EQUIP_INSTANCE_IDS = []; // populated from snapshot

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'claim2' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let dailyQuests = [];
  let snap = null;
  let step = 0;  // 0=wait-snapshot, 1=claim-quests, 2=claim-daily, 3=equip, 4=done

  const relicScores = (effect) => {
    let s = 0;
    if (effect.includes('+50 power')) s += 100;
    if (effect.includes('+10% gather')) s += 30;
    if (effect.includes('+8% speed')) s += 20;
    if (effect.includes('+6% gather')) s += 10;
    return s;
  };

  sock.on('connect', () => sock.emit('hello', r.data.token));

  let lastActionAt = 0;
  function act() {
    const now = Date.now();
    if (now - lastActionAt < 2500) return setTimeout(act, now - lastActionAt + 100);
    if (step === 1) {
      if (QUESTS_TO_CLAIM.length === 0) { step = 2; return setTimeout(act, 2000); }
      const qid = QUESTS_TO_CLAIM.shift();
      console.log(`[${step}] claimQuest ${qid}`);
      sock.emit('claimQuest', { questId: qid });
      lastActionAt = Date.now();
      return setTimeout(act, 2500);
    }
    if (step === 2) {
      if (DAILY_TO_CLAIM.length === 0) { step = 3; return setTimeout(act, 2000); }
      const did = DAILY_TO_CLAIM.shift();
      console.log(`[${step}] daily:claim ${did}`);
      sock.emit('daily:claim', { id: did });
      lastActionAt = Date.now();
      return setTimeout(act, 2500);
    }
    if (step === 3) {
      // pick top 3 equipable relics
      const equipable = (snap?.inventory || []).filter(i => i.canEquip && !i.equipped && !i.listed);
      if (equipable.length === 0) { step = 4; return setTimeout(() => process.exit(0), 1000); }
      const top = equipable.sort((a, b) => relicScores(b.effect) - relicScores(a.effect)).slice(0, 3);
      if (top.length === 0) { step = 4; return setTimeout(() => process.exit(0), 1000); }
      const it = top[0];
      console.log(`[${step}] equipItem ${it.name} (${it.effect})`);
      sock.emit('equipItem', { instanceId: it.instanceId });
      lastActionAt = Date.now();
      // mark as equipped in our local copy so we don't re-pick
      it.equipped = true;
      if (top.every(i => i.equipped || i === it)) { step = 4; return setTimeout(() => process.exit(0), 2000); }
      return setTimeout(act, 2500);
    }
  }

  sock.on('snapshot', (s) => {
    if (step !== 0) return;
    snap = s;
    console.log(`[snapshot] empire=${s.empire.id} power=${s.empire.power} army=${JSON.stringify(s.empire.army)} coins=${s.empire.coins} daily.claimed=${JSON.stringify(s.empire.daily.claimed)} quests.claimable=${s.empire.quests.filter(q => q.completed && !q.claimed).length}`);
    step = 1;
    setTimeout(act, 1500);
  });

  sock.on('daily:state', (state) => {
    dailyQuests = state.quests || [];
    console.log(`[daily:state] ${dailyQuests.length} dailies; claimable=${dailyQuests.filter(d => d.progress >= d.target && !d.claimed).map(d => d.id + ' ('+d.progress+'/'+d.target+')').join(', ')}`);
  });

  sock.on('toast', (t) => console.log('  TOAST:', t.kind || '', t.text || ''));

  setTimeout(() => { console.log('timeout'); process.exit(0); }, 60000);
})();
