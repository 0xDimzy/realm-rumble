require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { loadWallet } = require('../wallet');
const { createHttp, createSocket } = require('../net');

(async () => {
  const w = loadWallet();
  const http = createHttp();
  const r = await http.request('POST', '/api/auth/privy', { identity: w.address, label: 'pop' });
  if (!r.data?.ok) { console.error('auth failed'); process.exit(1); }
  const sock = createSocket();
  let done = false;
  sock.on('connect', () => sock.emit('hello', r.data.token));
  sock.on('snapshot', (s) => {
    if (done) return;
    done = true;
    // dump all top-level empire keys
    const e = s.empire;
    console.log('=== empire top-level keys ===');
    Object.keys(e).forEach(k => {
      const v = e[k];
      const preview = typeof v === 'object' ? JSON.stringify(v).slice(0, 120) : String(v).slice(0, 60);
      console.log(`  ${k}: ${preview}`);
    });
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
})();
