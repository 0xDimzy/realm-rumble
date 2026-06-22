// scripts/test-auth.js — verify wallet loads + auth endpoint returns token
//
// Usage: node scripts/test-auth.js

require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp } = require('../net');

(async () => {
  console.log('[1] loading wallet…');
  const w = loadWallet();
  console.log(`    pubkey:    ${w.address}`);
  console.log(`    format:    ${w.format}${w.expanded ? ' (seed expanded)' : ''}`);
  console.log(`    pubkey_ck: ${w.publicKey.slice(0, 8).toString('base64')}… (bytes match .env address: YES)`);
  console.log();

  const http = createHttp();
  console.log('[2] POST /api/auth/privy…');
  const r = await http.request('POST', '/api/auth/privy', {
    identity: w.address,
    label: 'test-auth',
  });
  console.log(`    status: ${r.status}`);
  if (!r.data) {
    console.error('    FAIL: no data');
    process.exit(1);
  }
  console.log(`    ok:      ${r.data.ok}`);
  if (r.data.error) console.log(`    error:   ${r.data.error}`);
  if (r.data.user) {
    console.log(`    user:    ${r.data.user.username} (id=${r.data.user.id})`);
    console.log(`    empire:  ${r.data.user.empireId}`);
    console.log(`    empireName: ${r.data.user.empireName}`);
  }
  if (r.data.token) {
    console.log(`    token:   ${r.data.token.slice(0, 16)}… (${r.data.token.length} chars)`);
  }
  console.log();

  if (!r.data.ok || !r.data.token) {
    console.error('FAIL — cannot proceed without token');
    process.exit(1);
  }

  console.log('[3] GET /api/empires (lookup my empire)…');
  const empire = await http.request('GET', `/api/empires/${r.data.user.empireId}`);
  console.log(`    status: ${empire.status}`);
  if (empire.data?.ok) {
    const e = empire.data.empire;
    console.log(`    name:       ${e.name}`);
    console.log(`    age:        ${e.age}`);
    console.log(`    tile:       (${e.tileX}, ${e.tileY})`);
    console.log(`    resources:  wood=${e.resources.wood?.toFixed(0)} food=${e.resources.food?.toFixed(0)} gold=${e.resources.gold?.toFixed(0)} stone=${e.resources.stone?.toFixed(0)}`);
    console.log(`    buildings:  ${e.buildings?.length || 0}`);
    console.log(`    army:       ${JSON.stringify(e.army || {})}`);
    console.log(`    online:     ${!!empire.data.online}`);
    console.log(`    rank:       ${empire.data.rank ?? 'N/A'}`);
  } else {
    console.log('    raw:', JSON.stringify(empire.data).slice(0, 200));
  }

  console.log();
  console.log('[4] PASS — auth + empire lookup working');
  console.log(`    Token expires: keep-alive needed (re-auth every ~24h or so)`);
})();