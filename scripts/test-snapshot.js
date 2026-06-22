// scripts/test-snapshot.js — open socket, emit hello, capture snapshot
//
// Usage: node scripts/test-snapshot.js
//
// One-shot script: connect → hello → wait for 'snapshot' event → dump fields → exit.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', {
    identity: w.address,
    label: 'test-snapshot',
  });
  if (!r.data?.ok) {
    console.error('auth failed:', r.status, r.data);
    process.exit(1);
  }
  const token = r.data.token;
  const empireId = r.data.user.empireId;
  console.log(`[1] auth ok — empire=${empireId} token=${token.slice(0, 12)}…`);

  const sock = createSocket();
  let snapshotSeen = false;

  sock.on('connect', async () => {
    console.log('[2] socket connected → emitting hello');
    sock.emit('hello', token);
  });

  sock.on('snapshot', (snap) => {
    if (snapshotSeen) return;
    snapshotSeen = true;
    console.log('[3] snapshot received — top-level keys:');
    console.log('    ', Object.keys(snap).join(', '));
    console.log();
    if (snap.empire) {
      console.log(`    empire.name:        ${snap.empire.name}`);
      console.log(`    empire.age:         ${snap.empire.age}`);
      console.log(`    empire.tile:        (${snap.empire.tileX}, ${snap.empire.tileY})`);
      console.log(`    empire.power:       ${snap.empire.power ?? 'N/A'}`);
      console.log(`    empire.allianceId:  ${snap.empire.allianceId ?? 'none'}`);
    }
    if (snap.resources) {
      console.log(`    resources:          wood=${snap.resources.wood?.toFixed(0)} food=${snap.resources.food?.toFixed(0)} gold=${snap.resources.gold?.toFixed(0)} stone=${snap.resources.stone?.toFixed(0)}`);
    }
    if (snap.army) {
      console.log(`    army:               ${JSON.stringify(snap.army)}`);
    }
    if (snap.buildings) {
      console.log(`    buildings (${snap.buildings.length}):`);
      const byType = {};
      for (const b of snap.buildings) byType[b.type] = (byType[b.type] || 0) + 1;
      console.log('       by type:', byType);
    }
    if (snap.coins !== undefined) {
      console.log(`    coins:              ${snap.coins}`);
    }
    console.log();
    console.log('[4] PASS — snapshot flow working');
    setTimeout(() => process.exit(0), 1000);
  });

  sock.on('toast', (t) => console.log('[toast]', t?.text || JSON.stringify(t)));
  sock.on('error', (e) => console.log('[err]', e?.message || e));
  sock.on('gated', (m) => console.log('[GATED]', JSON.stringify(m)));

  setTimeout(() => {
    if (!snapshotSeen) {
      console.error('[FAIL] no snapshot after 15s');
      process.exit(1);
    }
  }, 15000);
})();