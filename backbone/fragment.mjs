// backbone/fragment.mjs — envelope <-> Meshtastic PRIVATE_APP frame codec.
//
// Meshtastic caps Data.payload at 512 bytes (MAX_TO_FROM_RADIO_SIZE), while a
// signed MESHNET envelope is typically 600–1200 bytes of JSON. So every
// envelope crosses LoRa as 1..N frames:
//
//   [0x4D 'M'][0x4E 'N'][ver=1][flags][fragIdx u8][fragCount u8]
//   [packId 8 bytes][envIdHash 8 bytes][chunk ...]
//
// flags bit0 = LAST (this is the final fragment), bit1 = COMPRESSED (zlib).
// packId ties fragments of one transmission together; envIdHash (first 8
// bytes of the envelope id hash) lets the receiver match reassembly to the
// signed envelope and reject mismatches after reassembly (signature check
// at hub ingest is authoritative — this header is only framing).

import { randomBytes, createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';

export const FRAME_MAGIC = Buffer.from([0x4d, 0x4e]); // 'MN'
export const FRAME_VERSION = 1;
export const HEADER_BYTES = 2 + 1 + 1 + 1 + 1 + 8 + 8; // 22
export const MAX_PAYLOAD = 512;                        // Meshtastic Data.payload cap
export const MAX_CHUNK = MAX_PAYLOAD - HEADER_BYTES;   // 490 usable bytes/frame
export const FLAG_LAST = 0x01;
export const FLAG_COMPRESSED = 0x02;
const COMPRESS_MIN = 256; // only compress payloads >= 256 bytes (typical env qualifies)

export function serializeEnvelope(env) {
  return Buffer.from(JSON.stringify(env), 'utf8');
}

export function envIdHash(envId) {
  return createHash('sha256').update(envId).digest().subarray(0, 8);
}

/**
 * Split a signed envelope into Meshtastic-ready frames (Buffers ≤512B).
 * @param {object} env signed envelope (see protocol/SPEC.md §2)
 * @param {object} [opts] { compress=true, packId=random }
 * @returns {Buffer[]}
 */
export function fragmentEnvelope(env, opts = {}) {
  const packId = opts.packId || randomBytes(8);
  let payload = serializeEnvelope(env);
  let flags = 0;
  if (opts.compress !== false && payload.length >= COMPRESS_MIN) {
    const deflated = deflateSync(payload, { level: 9 });
    if (deflated.length < payload.length) { payload = deflated; flags |= FLAG_COMPRESSED; }
  }
  const count = Math.ceil(payload.length / MAX_CHUNK);
  if (count > 255) throw new Error(`envelope too large to fragment: ${count} fragments > 255`);
  const hash = envIdHash(env.id);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const chunk = payload.subarray(i * MAX_CHUNK, (i + 1) * MAX_CHUNK);
    const header = Buffer.alloc(HEADER_BYTES);
    FRAME_MAGIC.copy(header, 0);
    header[2] = FRAME_VERSION;
    header[3] = flags | (i === count - 1 ? FLAG_LAST : 0);
    header[4] = i;
    header[5] = count;
    packId.copy(header, 6);
    hash.copy(header, 14);
    frames.push(Buffer.concat([header, chunk]));
  }
  return frames;
}

export function parseFrame(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < HEADER_BYTES) return null;
  if (!buf.subarray(0, 2).equals(FRAME_MAGIC)) return null;
  return {
    version: buf[2],
    flags: buf[3],
    idx: buf[4],
    count: buf[5],
    packId: buf.subarray(6, 14).toString('hex'),
    envIdHash: buf.subarray(14, 22).toString('hex'),
    chunk: buf.subarray(HEADER_BYTES),
    last: (buf[3] & FLAG_LAST) !== 0,
    compressed: (buf[3] & FLAG_COMPRESSED) !== 0,
  };
}

/**
 * Reassembles frames of one pack. Feed every received frame; returns the
 * parsed envelope object once complete, else null. Signature verification
 * happens at hub ingest — reassembly only proves framing integrity.
 */
export class Reassembler {
  constructor({ ttlMs = 10 * 60_000, maxPacks = 64 } = {}) {
    this.packs = new Map(); // packId -> {frags: Map, count, hash, compressed, expiresAt}
    this.ttlMs = ttlMs;
    this.maxPacks = maxPacks;
  }
  sweep(now = Date.now()) {
    for (const [k, v] of this.packs) if (v.expiresAt < now) this.packs.delete(k);
  }
  feed(buf) {
    const f = parseFrame(buf);
    if (!f || f.version !== FRAME_VERSION) return null;
    this.sweep();
    let pack = this.packs.get(f.packId);
    if (!pack) {
      if (this.packs.size >= this.maxPacks) {
        // evict oldest pack to bound memory under junk/spam frames
        const oldest = this.packs.keys().next().value;
        this.packs.delete(oldest);
      }
      pack = { frags: new Map(), count: f.count, hash: f.envIdHash, compressed: f.compressed, expiresAt: Date.now() + this.ttlMs };
      this.packs.set(f.packId, pack);
    }
    if (pack.hash !== f.envIdHash || pack.count !== f.count) return null; // inconsistent pack, drop frame
    pack.frags.set(f.idx, f.chunk);
    pack.expiresAt = Date.now() + this.ttlMs;
    if (pack.frags.size < pack.count) return null;
    const ordered = Array.from({ length: pack.count }, (_, i) => pack.frags.get(i));
    if (ordered.some(c => !c)) return null;
    this.packs.delete(f.packId);
    let payload = Buffer.concat(ordered);
    if (pack.compressed) payload = inflateSync(payload);
    return JSON.parse(payload.toString('utf8'));
  }
}
