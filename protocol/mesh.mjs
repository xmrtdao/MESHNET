// mesh.mjs — MESHNET protocol v0.1 reference implementation (zero dependencies).
// Envelope creation/signing/verification, identity, canonical JSON, IDs.
// This file is the executable form of protocol/SPEC.md. Keep them in sync.

import { createHash, generateKeyPairSync, sign, verify, randomBytes } from 'node:crypto';

export const PROTOCOL_VERSION = 1;
export const MAX_LORA_BYTES = 4096;
export const MAX_IP_BYTES = 65536;

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

// ---------- canonical JSON (sorted keys, no whitespace) ----------
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const keys = Object.keys(v).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

export const sha256hex = (data) =>
  createHash('sha256').update(typeof data === 'string' ? data : canonical(data)).digest('hex');

// ---------- identity ----------
export function createIdentity(name = 'node', kind = 'person') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  const id = 'mesh1' + base32(createHash('sha256').update(pub).digest().subarray(0, 16));
  return {
    id, name, kind,
    pubkey: Buffer.from(pub).toString('base64'),
    pubDer: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privDer: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}

export function identityFromKeys({ name, kind, pubDer, privDer }) {
  const pub = Buffer.from(pubDer, 'base64').subarray(-32);
  const id = 'mesh1' + base32(createHash('sha256').update(pub).digest().subarray(0, 16));
  return { id, name, kind, pubkey: Buffer.from(pub).toString('base64'), pubDer, privDer };
}

export function contactCard(identity) {
  const card = {
    id: identity.id, name: identity.name, kind: identity.kind,
    pubkey: identity.pubkey, createdAt: Date.now(),
  };
  card.sig = signDetached(identity.privDer, canonical(card));
  return card;
}

export function verifyContactCard(card) {
  const { sig, ...rest } = card;
  return verifyDetached(card.pubkey, canonical(rest), sig);
}

// ---------- detached Ed25519 helpers (raw 32-byte pubkey) ----------
function edPublicObject(pubkeyB64) {
  const raw = Buffer.from(pubkeyB64, 'base64');
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
  return spki;
}
import { createPublicKey, createPrivateKey } from 'node:crypto';

export function signDetached(privDerB64, dataStr) {
  const key = createPrivateKey({ key: Buffer.from(privDerB64, 'base64'), format: 'der', type: 'pkcs8' });
  return sign(null, Buffer.from(dataStr, 'utf8'), key).toString('base64');
}
export function verifyDetached(pubkeyB64, dataStr, sigB64) {
  try {
    const key = createPublicKey({ key: edPublicObject(pubkeyB64), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(dataStr, 'utf8'), key, Buffer.from(sigB64, 'base64'));
  } catch { return false; }
}

// ---------- envelope ----------
export const PRIORITY = { EMERGENCY: 0, INTERACTIVE: 1, COMMUNITY: 2, BULK: 3 };
export const CHANNEL_TTL_MS = {
  'presence.heartbeat': 5 * 60_000,
  'directory.announce': 24 * 3600_000,
  'job.dispatch': 24 * 3600_000, 'job.claim': 24 * 3600_000, 'job.done': 7 * 24 * 3600_000,
  'board.post': 7 * 24 * 3600_000,
  'chat.dm': 7 * 24 * 3600_000,
  'ask.query': 3600_000, 'ask.answer': 7 * 24 * 3600_000,
  'alert.emergency': 24 * 3600_000,
  'receipt.delivery': 7 * 24 * 3600_000,
  'sensor.report': 24 * 3600_000,
  'sync.state': 24 * 3600_000,
};
export const CHANNEL_PRIO = {
  'alert.emergency': 0, 'chat.dm': 1, 'job.dispatch': 1, 'job.claim': 1, 'job.done': 1,
  'ask.query': 1, 'ask.answer': 1, 'receipt.delivery': 1,
  'board.post': 2, 'directory.announce': 2, 'presence.heartbeat': 2,
  'sensor.report': 3, 'sync.state': 3,
};

export function createEnvelope(identity, { to, channel, body = {}, prio, ttlMs, createdAt } = {}) {
  const now = createdAt ?? Date.now();
  const ttl = ttlMs ?? CHANNEL_TTL_MS[channel] ?? 24 * 3600_000;
  const env = {
    v: PROTOCOL_VERSION, id: '', from: identity.id, to, channel,
    prio: prio ?? CHANNEL_PRIO[channel] ?? 2,
    createdAt: now, expiresAt: ttl === 0 ? 0 : now + ttl, hop: 0, body,
  };
  env.id = envelopeId(env);
  env.sig = signDetached(identity.privDer, canonical(env));
  return env;
}

export function envelopeId(envWithoutIdAndSig) {
  const { id, sig, ...rest } = envWithoutIdAndSig;
  return 'env_' + sha256hex(canonical(rest)).slice(0, 32);
}

export function signEnvelope(identity, env) {
  const { sig, ...rest } = env;
  env.sig = signDetached(identity.privDer, canonical(rest));
  return env;
}

export function verifyEnvelope(env, pubkeyB64) {
  if (!env || env.v !== PROTOCOL_VERSION) return { ok: false, reason: 'bad-version' };
  const { sig, ...rest } = env;
  if (env.id !== envelopeId(rest)) return { ok: false, reason: 'id-mismatch' };
  if (!verifyDetached(pubkeyB64, canonical(rest), sig)) return { ok: false, reason: 'bad-signature' };
  return { ok: true };
}

export function isExpired(env, now = Date.now()) {
  return env.expiresAt !== 0 && env.expiresAt < now;
}

export function relayEnvelope(env) {
  const next = { ...env, hop: (env.hop ?? 0) + 1 };
  delete next.sig;
  // id stays stable across relays (it identifies content, not custody)
  return next;
}

export function makeReceipt(fromIdentity, originalEnv) {
  return createEnvelope(fromIdentity, {
    to: originalEnv.from, channel: 'receipt.delivery',
    body: { ref: originalEnv.id, refChannel: originalEnv.channel, deliveredAt: Date.now() },
    ttlMs: CHANNEL_TTL_MS['receipt.delivery'],
  });
}

export function randomId(prefix = 'id_') {
  return prefix + randomBytes(8).toString('hex');
}
