// wallet.js — multi-format Solana private-key loader
//
// User pastes their wallet in .env (WALLET_ADDRESS + WALLET_PRIVATE_KEY).
// This module auto-detects the private-key format and verifies the pubkey
// matches WALLET_ADDRESS before the bot starts. Fails CLOSED on mismatch.
//
// Supported formats:
//   - base58 (Phantom/Solflare export, 64-byte secret or 32-byte seed)
//   - hex (128 chars, full keypair — Dimzy's wallet uses this)
//   - 0x-prefixed hex
//   - JSON numeric array  [12,34,56,...]
//   - JSON hex-string array ["0x12","0x34",...]
//   - base64 (88 chars)
//   - 32-byte seed variants of any above (auto-expanded via fromSeed)
//
// Per Dimzy's hard rule 2026-06-19: NEVER generate a new wallet.
// This module never calls nacl.sign.keyPair() or Keypair.generate().

const fs = require('node:fs');
const nacl = require('tweetnacl');
const bs58mod = require('bs58');
const bs58 = bs58mod.default || bs58mod;

function detectFormat(s) {
  const trimmed = (s || '').trim();
  if (!trimmed) return null;
  // JSON array
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr) && arr.length > 0) {
        if (typeof arr[0] === 'number') return 'json-numeric';
        if (typeof arr[0] === 'string' && /^0x[0-9a-fA-F]+$/.test(arr[0])) return 'json-hex';
        if (typeof arr[0] === 'string') return 'json-base58';
      }
    } catch (_) {}
    return null;
  }
  // 0x-prefixed hex
  if (/^0x[0-9a-fA-F]+$/.test(trimmed)) return 'hex-0x';
  // pure hex (must be even-length, no other base58 chars like 0/O/I/l)
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length % 2 === 0 && /^[0-9a-f]+$/i.test(trimmed)) {
    return 'hex';
  }
  // base64 (length 44, 88, or 132 typical; ends with = or == or no padding)
  if (/^[A-Za-z0-9+/]+=*$/.test(trimmed)) return 'base64';
  // base58 (Phantom/Solflare default — 88 chars for 64 bytes, 44 for 32)
  if (/^[1-9A-HJ-NP-Za-km-z]+$/.test(trimmed)) return 'base58';
  return null;
}

function decodeKey(input, format) {
  const trimmed = (input || '').trim();
  switch (format) {
    case 'base58':
      return bs58.decode(trimmed);
    case 'hex':
      return Uint8Array.from(Buffer.from(trimmed, 'hex'));
    case 'hex-0x':
      return Uint8Array.from(Buffer.from(trimmed.slice(2), 'hex'));
    case 'base64':
      return Uint8Array.from(Buffer.from(trimmed, 'base64'));
    case 'json-numeric':
    case 'json-hex':
    case 'json-base58': {
      const arr = JSON.parse(trimmed);
      if (format === 'json-numeric') return Uint8Array.from(arr);
      if (format === 'json-hex') return Uint8Array.from(arr.map(s => s.replace(/^0x/, '')).join('').match(/.{2}/g).map(b => parseInt(b, 16)));
      if (format === 'json-base58') return bs58.decode(arr.join(''));
    }
  }
  throw new Error(`Unsupported private-key format: ${format}`);
}

function pubkeyFromSecret(secret64) {
  // Solana-style: derive pubkey from the 32-byte seed (first half)
  const seed = secret64.slice(0, 32);
  const kp = nacl.sign.keyPair.fromSeed(seed);
  return bs58.encode(kp.publicKey);
}

let cached = null;

function loadWallet(opts = {}) {
  if (cached) return cached;

  const envAddr = (opts.address || process.env.WALLET_ADDRESS || '').trim();
  const envKey = (opts.privateKey || process.env.WALLET_PRIVATE_KEY || '').trim();

  if (!envAddr || !envKey) {
    throw new Error('No wallet configured: set WALLET_ADDRESS + WALLET_PRIVATE_KEY in .env');
  }

  const fmt = detectFormat(envKey);
  if (!fmt) {
    throw new Error(`Cannot detect private-key format. Input length=${envKey.length}, first chars="${envKey.slice(0, 16)}"`);
  }

  let bytes;
  try {
    bytes = decodeKey(envKey, fmt);
  } catch (e) {
    throw new Error(`Failed to decode private-key as ${fmt}: ${e.message}`);
  }

  let keypair;
  let expanded = false;

  if (bytes.length === 32) {
    keypair = nacl.sign.keyPair.fromSeed(bytes);
    expanded = true;
  } else if (bytes.length === 64) {
    // Some wallets export 64-byte secrets where bytes[32:64] != derived pubkey.
    // Try fromSecretKey first; if mismatch, fall back to seed-only.
    const pubInSecret = bs58.encode(bytes.slice(32, 64));
    const derived = pubkeyFromSecret(bytes);
    if (pubInSecret === derived) {
      keypair = nacl.sign.keyPair.fromSecretKey(bytes);
    } else {
      // Fallback: take first 32 bytes as seed, re-derive
      keypair = nacl.sign.keyPair.fromSeed(bytes.slice(0, 32));
      expanded = true;
    }
  } else {
    throw new Error(`Decoded private-key is ${bytes.length} bytes — expected 32 (seed) or 64 (full keypair)`);
  }

  const derivedAddr = bs58.encode(keypair.publicKey);
  if (derivedAddr !== envAddr) {
    throw new Error(
      `WALLET_ADDRESS mismatch!\n` +
      `  .env says: ${envAddr}\n` +
      `  derived from private key: ${derivedAddr}\n` +
      `Check that WALLET_PRIVATE_KEY belongs to WALLET_ADDRESS.`
    );
  }

  cached = {
    address: envAddr,
    publicKey: keypair.publicKey,
    secretKey: keypair.secretKey,
    format: fmt,
    expanded,
    source: 'env',
  };
  return cached;
}

function reset() {
  cached = null;
}

module.exports = {
  loadWallet,
  reset,
  detectFormat,
  decodeKey,
  pubkeyFromSecret,
};