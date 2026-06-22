// scripts/dump-snapshot.js — full snapshot dump (find all fields)
//
// Usage: node scripts/dump-snapshot.js
//
// Connects once, captures the FIRST snapshot event, then prints the full
// JSON tree (top 3 levels deep) so we can map out the snapshot shape.

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'dump' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let captured = false;

  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (snap) => {
    if (captured) return;
    captured = true;
    // Print shape — keys at each level
    function shape(obj, depth = 0, prefix = '') {
      if (depth > 3) return;
      if (Array.isArray(obj)) {
        console.log(`${prefix}[Array(${obj.length})]`);
        if (obj.length && depth < 3) shape(obj[0], depth + 1, prefix + '  [0].');
        return;
      }
      if (obj && typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
          const t = Array.isArray(v) ? `[${v.length}]` : typeof v;
          let extra = '';
          if (t === 'object' && v) extra = `{${Object.keys(v).slice(0, 8).join(', ')}${Object.keys(v).length > 8 ? ', …' : ''}}`;
          if (t === 'string' && v.length > 60) extra = `"${v.slice(0, 60)}…"`;
          else if (t === 'string') extra = `"${v}"`;
          else if (t === 'number' || t === 'boolean') extra = `${v}`;
          console.log(`${prefix}${k}: ${t}${extra}`);
          if (t === 'object' && depth < 3) shape(v, depth + 1, prefix + '  ');
        }
      }
    }
    shape(snap);
    console.log('\n=== FULL JSON (key sections) ===');
    console.log('empire keys:', Object.keys(snap.empire || {}));
    if (snap.empire) console.log('empire.army:', JSON.stringify(snap.empire.army));
    if (snap.empire) console.log('empire.resources:', JSON.stringify(snap.empire.resources));
    if (snap.empire) console.log('empire.buildings count:', snap.empire.buildings?.length);
    if (snap.boss) console.log('boss:', JSON.stringify(snap.boss));
    if (snap.world) console.log('world keys:', Object.keys(snap.world));
    if (snap.daily !== undefined) console.log('daily:', JSON.stringify(snap.daily));
    setTimeout(() => process.exit(0), 500);
  });

  setTimeout(() => { if (!captured) { console.error('no snapshot'); process.exit(1); } }, 12000);
})();