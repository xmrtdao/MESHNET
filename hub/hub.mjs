// hub.mjs — MESHNET Bridge Hub (reference implementation, zero dependencies).
// Local-first mailbox + services over HTTP/WebSocket. Extracted conceptually from
// the mobilemonero fleet hub; implements protocol/ v0.1 over Wi-Fi/LAN.
//
// Run:  node hub/hub.mjs [--port 8787] [--data ./hub-data.json] [--name "My Hub"]
//       [--backbone meshtastic --bridge http://127.0.0.1:8790 --profile US915_LONG_FAST]
// Env:  MESHNET_PORT, MESHNET_DATA, MESHNET_NAME, MESHNET_BACKBONE, MESHNET_BRIDGE, MESHNET_PROFILE

import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  createIdentity, identityFromKeys, createEnvelope, verifyEnvelope, isExpired,
  makeReceipt, canonical, CHANNEL_TTL_MS, randomId,
} from '../protocol/mesh.mjs';
import { AirtimeFirewall } from '../backbone/firewall.mjs';
import { Reassembler } from '../backbone/fragment.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(opt('--port', process.env.MESHNET_PORT || 8787));
const DATA_FILE = opt('--data', process.env.MESHNET_DATA || new URL('./hub-data.json', import.meta.url).pathname);
const HUB_NAME = opt('--name', process.env.MESHNET_NAME || 'Bridge Hub');
const BACKBONE = opt('--backbone', process.env.MESHNET_BACKBONE || ''); // e.g. 'meshtastic'
const BRIDGE_URL = opt('--bridge', process.env.MESHNET_BRIDGE || 'http://127.0.0.1:8790');
const BACKBONE_PROFILE = opt('--profile', process.env.MESHNET_PROFILE || 'US915_LONG_FAST');

// ---------------------------------------------------------------- state
let state = loadState();
function loadState() {
  if (existsSync(DATA_FILE)) {
    try { return JSON.parse(readFileSync(DATA_FILE, 'utf8')); } catch { /* fall through */ }
  }
  const hubIdentity = createIdentity('hub', 'hub');
  const services = {};
  for (const name of ['ask', 'board', 'directory', 'home', 'dispatch']) {
    services[name] = createIdentity('@' + name, 'service');
  }
  return {
    hub: { name: HUB_NAME, identity: hubIdentity, createdAt: Date.now(), geohash: '9q8yy' },
    services,
    identities: {},        // id -> {id,name,kind,pubkey,pubDer}  (no private keys stored for users)
    envelopes: [],         // mailbox store (signed envelopes)
    seen: {},              // envId -> expiresAt
    presence: {},          // id -> {at, expiresAt, meta}
    directory: {},         // id -> {announcement envelope body, expiresAt}
    board: [],             // board.post envelope ids in order
    jobs: {},              // jobId -> job record
    receipts: [],          // receipt envelopes seen
    counters: { received: 0, delivered: 0, droppedExpired: 0, droppedDup: 0, droppedBadSig: 0 },
  };
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { writeFileSync(DATA_FILE, JSON.stringify(state, null, 1)); } catch (e) { console.error('save failed', e); }
  }, 150);
}
const hubId = () => state.hub.identity.id;

// ---------------------------------------------------------------- backbone (LoRa)
const backbone = {
  enabled: BACKBONE === 'meshtastic',
  firewall: BACKBONE === 'meshtastic' ? new AirtimeFirewall(BACKBONE_PROFILE) : null,
  reassembler: new Reassembler(),
  stats: { rxFrames: 0, rxEnvelopes: 0, txEnvelopes: 0, txFrames: 0, bridgeErrors: 0 },
};
async function bridgeSendFrame(frameBuf) {
  try {
    const r = await fetch(BRIDGE_URL + '/send', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ frame_b64: frameBuf.toString('base64') }),
    });
    return r.ok;
  } catch { backbone.stats.bridgeErrors++; return false; }
}
async function backboneDrain() {
  if (!backbone.enabled) return 0;
  const ready = backbone.firewall.drain();
  let sent = 0;
  for (const { env, frames } of ready) {
    for (const f of frames) {
      if (await bridgeSendFrame(f)) { backbone.stats.txFrames++; }
    }
    backbone.stats.txEnvelopes++; sent++;
  }
  return sent;
}
function backboneEnqueue(env) {
  if (!backbone.enabled) return { queued: false, reason: 'backbone-disabled' };
  // Only relay traffic that is meant to leave this hub: broadcasts, geohash,
  // service-addressed, and DMs whose recipient is not local (unknown here).
  const local = state.identities[env.to];
  if (env.to && !env.to.startsWith('@') && env.to !== '*' && !env.to.startsWith('#geo:') && local) {
    return { queued: false, reason: 'local-dm' };
  }
  const r = backbone.firewall.enqueue(env);
  if (r.queued) setImmediate(() => backboneDrain().catch(() => {}));
  return r;
}

// ---------------------------------------------------------------- envelope intake
function registerIdentity(identityLike) {
  if (!identityLike?.id || !identityLike?.pubkey) return;
  state.identities[identityLike.id] = {
    id: identityLike.id, name: identityLike.name || 'unknown',
    kind: identityLike.kind || 'person', pubkey: identityLike.pubkey, pubDer: identityLike.pubDer || null,
  };
}
function pubkeyFor(id) {
  if (state.identities[id]?.pubkey) return state.identities[id].pubkey;
  for (const s of Object.values(state.services)) if (s.id === id) return s.pubkey;
  if (state.hub.identity.id === id) return state.hub.identity.pubkey;
  return null;
}
function serviceByHandle(handle) {
  const name = handle.replace(/^@/, '');
  return state.services[name] || null;
}

function ingest(env, { fromRelay = false } = {}) {
  if (!env || typeof env !== 'object' || !env.id || !env.from || !env.channel) {
    return { ok: false, reason: 'malformed' };
  }
  if (isExpired(env)) { state.counters.droppedExpired++; return { ok: false, reason: 'expired' }; }
  if (state.seen[env.id]) { state.counters.droppedDup++; return { ok: false, reason: 'duplicate' }; }

  const pub = pubkeyFor(env.from);
  if (pub) {
    const v = verifyEnvelope(env, pub);
    if (!v.ok) { state.counters.droppedBadSig++; return { ok: false, reason: v.reason }; }
  } else if (!fromRelay) {
    // Unknown sender: accept only if body carries their pubkey (first-contact envelope)
    const pk = env.body?.senderPubkey;
    if (pk) {
      registerIdentity({ id: env.from, pubkey: pk, name: env.body?.senderName, kind: env.body?.senderKind });
      const v = verifyEnvelope(env, pk);
      if (!v.ok) { state.counters.droppedBadSig++; return { ok: false, reason: v.reason }; }
    }
    // else: store-and-forward unsigned-by-us envelope; hubs that know the key verify later.
    // (Leaf relays are permitted this; see SPEC §2.)
  }

  state.seen[env.id] = env.expiresAt || Date.now() + 24 * 3600_000;
  state.envelopes.push(env);
  state.counters.received++;
  route(env);
  backboneEnqueue(env); // relay eligible copies over LoRa (firewall decides)
  save();
  return { ok: true, id: env.id };
}

function route(env) {
  const b = env.body || {};
  switch (env.channel) {
    case 'presence.heartbeat':
      state.presence[env.from] = { at: env.createdAt, expiresAt: env.expiresAt, meta: b.meta || {}, name: b.name || state.identities[env.from]?.name };
      break;
    case 'directory.announce':
      state.directory[env.from] = { body: b, expiresAt: env.expiresAt, from: env.from, at: env.createdAt };
      break;
    case 'board.post':
      state.board.push(env.id);
      break;
    case 'job.dispatch': {
      const jobId = b.jobId || randomId('job_');
      state.jobs[jobId] = { jobId, title: b.title || 'Job', detail: b.detail || '', status: 'open', poster: env.from, createdAt: env.createdAt, expiresAt: env.expiresAt, claims: [], pickupCode: b.pickupCode || null };
      break;
    }
    case 'job.claim': {
      const j = state.jobs[b.jobId]; if (j && j.status === 'open') { j.status = 'claimed'; j.claims.push({ by: env.from, at: env.createdAt }); }
      break;
    }
    case 'job.done': {
      const j = state.jobs[b.jobId]; if (j) { j.status = 'done'; j.doneAt = env.createdAt; j.doneBy = env.from; j.proof = b.proof || null; }
      break;
    }
    case 'receipt.delivery':
      state.receipts.push(env);
      break;
    case 'ask.query':
      handleAsk(env);
      break;
    case 'chat.dm':
      deliverDm(env);
      break;
  }
  // Service-addressed envelopes (@ask, @board...) trigger the bot
  if (env.to && env.to.startsWith('@') && env.channel !== 'ask.query') {
    handleServiceAddress(env);
  }
}

function deliverDm(env) {
  // Hub keeps DM in mailbox; recipient polls /api/inbox?for=<id>. Receipt on read.
  state.counters.delivered++;
}

// ---------------------------------------------------------------- services
function reply(toId, channel, body, identity) {
  const env = createEnvelope(identity, { to: toId, channel, body });
  ingest(env);
  return env;
}

function handleAsk(env) {
  const q = String(env.body?.q || env.body?.text || '').trim();
  const ask = serviceByHandle('@ask');
  if (!ask) return;
  const answer = answerQuestion(q, env);
  reply(env.from, 'ask.answer', { ref: env.id, q, answer, source: hubId(), at: Date.now() }, ask);
}

function handleServiceAddress(env) {
  const svc = serviceByHandle(env.to);
  if (!svc) return;
  if (env.to === '@board' && env.channel === 'chat.dm') {
    const post = createEnvelope(svc, { to: '*', channel: 'board.post', body: { text: env.body.text || '', author: env.from, via: env.id } });
    ingest(post);
  }
  if (env.to === '@directory' && env.channel === 'chat.dm') {
    reply(env.from, 'chat.dm', { text: directoryText(), fromService: '@directory' }, svc);
  }
  if (env.to === '@home' && env.channel === 'sensor.report') {
    // sensor translator: normalize into a board-visible home log entry
    const post = createEnvelope(svc, { to: '*', channel: 'board.post', body: { text: `🏠 ${env.body.device || 'sensor'}: ${env.body.reading || env.body.text || ''}`, author: env.from, via: env.id, kind: 'home' } });
    ingest(post);
  }
}

function directoryText() {
  const entries = Object.values(state.directory).filter(d => !isExpired({ expiresAt: d.expiresAt }));
  const people = Object.values(state.identities).map(i => `${i.name} (${i.kind}) ${i.id}`);
  const svcs = Object.keys(state.services).map(s => '@' + s);
  return [
    `📇 Directory — ${state.hub.name} (${hubId()})`,
    `Services: ${svcs.join(', ')}`,
    `Announcements: ${entries.length}`,
    ...entries.map(e => `• ${e.body.name || e.from}: ${(e.body.offers || []).join(', ') || e.body.note || ''}`),
    `Known identities: ${people.length}`,
    ...people.slice(0, 20),
  ].join('\n');
}

function answerQuestion(q, env) {
  const low = q.toLowerCase();
  if (!q) return 'Ask me anything — try "who is here", "board", "jobs", or "help".';
  if (low.includes('help') || low.includes('what can you')) {
    return 'I am @ask on this hub. I can list who is here (presence), show the board, list open jobs, show the directory, or echo a message. Everything works offline — answers come from this hub\'s local store.';
  }
  if (low.includes('who') && (low.includes('here') || low.includes('online') || low.includes('present'))) {
    const now = Date.now();
    const live = Object.entries(state.presence).filter(([, p]) => !p.expiresAt || p.expiresAt > now);
    if (!live.length) return 'Nobody has sent a heartbeat recently. Send presence from your client and you will show up here.';
    return 'Present now:\n' + live.map(([id, p]) => `• ${p.name || state.identities[id]?.name || id} — last seen ${new Date(p.at).toLocaleTimeString()}`).join('\n');
  }
  if (low.includes('board')) {
    const posts = recentBoard(5);
    return posts.length ? 'Latest board posts:\n' + posts.map(p => `• [${new Date(p.createdAt).toLocaleString()}] ${p.body.text || ''} — ${p.body.authorName || shortId(p.from)}`).join('\n') : 'The board is empty. Post something!';
  }
  if (low.includes('job')) {
    const open = Object.values(state.jobs).filter(j => j.status === 'open');
    return open.length ? 'Open jobs:\n' + open.map(j => `• ${j.title} (${j.jobId})`).join('\n') : 'No open jobs right now.';
  }
  if (low.includes('director') || low.includes('who offers') || low.includes('services')) return directoryText();
  if (low.startsWith('echo')) return q.slice(4).trim() || '(nothing to echo)';
  if (low.includes('time')) return `Hub time: ${new Date().toISOString()} (your message was created ${new Date(env.createdAt).toISOString()})`;
  return `I don't have an offline answer for "${q}" yet. Try "help", "who is here", "board", or "jobs". Hub knowledge packs plug in here (see docs/).`;
}

function shortId(id) { return id ? id.slice(0, 12) + '…' : '?'; }
function recentBoard(n = 20) {
  return state.board.slice(-n).map(id => state.envelopes.find(e => e.id === id)).filter(Boolean).filter(e => !isExpired(e)).reverse();
}

// ---------------------------------------------------------------- HTTP API
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
function sendJson(res, code, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(data);
}
function readBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', c => { buf += c; if (buf.length > 2_000_000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(buf || '{}')); } catch { resolve({}); } });
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST' }); return res.end(); }

  // static console
  if (req.method === 'GET' && (path === '/' || path.startsWith('/public/'))) {
    const file = path === '/' ? '/index.html' : path.slice('/public'.length);
    try {
      const content = readFileSync(new URL('./public' + file, import.meta.url));
      const ext = file.slice(file.lastIndexOf('.'));
      res.writeHead(200, { 'content-type': MIME[ext] || 'text/plain' });
      return res.end(content);
    } catch { res.writeHead(404); return res.end('not found'); }
  }

  if (path === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, hub: state.hub.name, id: hubId(), counters: state.counters, uptimeMs: Date.now() - state.hub.createdAt });
  }
  if (path === '/api/hub' && req.method === 'GET') {
    return sendJson(res, 200, {
      name: state.hub.name, id: hubId(), geohash: state.hub.geohash,
      services: Object.fromEntries(Object.entries(state.services).map(([k, v]) => [k, { id: v.id, name: v.name }])),
      createdAt: state.hub.createdAt,
    });
  }
  if (path === '/api/identity' && req.method === 'POST') {
    const b = await readBody(req);
    const ident = createIdentity(b.name || 'traveler', b.kind || 'person');
    registerIdentity(ident);
    save();
    // return full identity incl. private key ONCE — client must store it locally
    return sendJson(res, 200, ident);
  }
  if (path === '/api/ingest' && req.method === 'POST') {
    const env = await readBody(req);
    const r = ingest(env);
    return sendJson(res, r.ok ? 200 : 400, r);
  }
  if (path === '/api/send' && req.method === 'POST') {
    // Convenience: hub creates+signed envelope from a registered identity's stored pubkey is NOT
    // possible (no private keys server-side). Clients sign locally and POST to /api/ingest.
    // This endpoint accepts an unsigned draft + sender pubkey for demos/tests only.
    const b = await readBody(req);
    return sendJson(res, 400, { ok: false, reason: 'sign-client-side', hint: 'Use /api/identity, sign with protocol/mesh.mjs, POST to /api/ingest. See examples/demo.mjs' });
  }
  if (path === '/api/inbox' && req.method === 'GET') {
    const forId = url.searchParams.get('for');
    const channel = url.searchParams.get('channel');
    let list = state.envelopes.filter(e => !isExpired(e));
    if (forId) list = list.filter(e => e.to === forId || e.to === '*' || e.to.startsWith('#geo:'));
    if (channel) list = list.filter(e => e.channel === channel);
    return sendJson(res, 200, { envelopes: list.slice(-200) });
  }
  if (path === '/api/board' && req.method === 'GET') {
    return sendJson(res, 200, { posts: recentBoard(100) });
  }
  if (path === '/api/presence' && req.method === 'GET') {
    const now = Date.now();
    const live = Object.fromEntries(Object.entries(state.presence).filter(([, p]) => !p.expiresAt || p.expiresAt > now));
    return sendJson(res, 200, { presence: live });
  }
  if (path === '/api/directory' && req.method === 'GET') {
    const now = Date.now();
    return sendJson(res, 200, { directory: Object.values(state.directory).filter(d => !d.expiresAt || d.expiresAt > now) });
  }
  if (path === '/api/jobs' && req.method === 'GET') {
    return sendJson(res, 200, { jobs: Object.values(state.jobs) });
  }
  if (path === '/api/receipts' && req.method === 'GET') {
    return sendJson(res, 200, { receipts: state.receipts.slice(-100) });
  }
  if (path === '/api/ask' && req.method === 'POST') {
    const b = await readBody(req);
    // b: {fromId, fromPubkey?, name?, q} — hub builds a signed ask.query on behalf for console demos.
    // Production clients sign their own envelopes; this is the operator-console convenience path.
    let ident = state.identities[b.fromId] ? identityFromKeys({ name: b.name || 'console', kind: 'person', pubDer: state.identities[b.fromId].pubDer, privDer: state.identities[b.fromId].privDer || '' }) : null;
    if (!ident || !ident.privDer) {
      // ephemeral console identity per request is useless for replies; create+persist a console identity
      ident = createIdentity(b.name || 'console', 'person');
      registerIdentity(ident);
      state.identities[ident.id] = { ...state.identities[ident.id], pubDer: ident.pubDer, privDer: ident.privDer };
    }
    const env = createEnvelope(ident, { to: '@ask', channel: 'ask.query', body: { q: b.q || '', senderPubkey: ident.pubkey, senderName: ident.name } });
    const r = ingest(env);
    const answerEnv = state.envelopes.filter(e => e.channel === 'ask.answer' && e.to === ident.id).pop();
    save();
    return sendJson(res, 200, { ok: r.ok, fromId: ident.id, answer: answerEnv?.body?.answer || null, answerEnvelope: answerEnv || null });
  }
  // ---- backbone (Meshtastic bridge) ----
  if (path === '/api/backbone/status' && req.method === 'GET') {
    return sendJson(res, 200, {
      enabled: backbone.enabled, profile: backbone.firewall?.profileName || null,
      bridge: BRIDGE_URL, stats: backbone.stats,
      firewall: backbone.firewall?.statsSnapshot() || null,
    });
  }
  if (path === '/api/backbone/rx' && req.method === 'POST') {
    // Called by backbone/meshtastic_bridge.py for every PRIVATE_APP frame received.
    const b = await readBody(req);
    backbone.stats.rxFrames++;
    let env = null;
    try { env = backbone.reassembler.feed(Buffer.from(b.frame_b64 || '', 'base64')); } catch { env = null; }
    if (!env) return sendJson(res, 200, { ok: true, complete: false });
    backbone.stats.rxEnvelopes++;
    const r = ingest(env, { fromRelay: true });
    return sendJson(res, 200, { ok: r.ok, complete: true, id: env.id, reason: r.reason || null });
  }
  if (path === '/api/backbone/tx' && req.method === 'POST') {
    // Queue a locally-originated envelope for LoRa relay (firewall-gated).
    const env = await readBody(req);
    const r = backboneEnqueue(env);
    return sendJson(res, r.queued ? 200 : 400, { ok: !!r.queued, reason: r.reason || null });
  }
  if (path === '/api/backbone/drain' && req.method === 'POST') {
    const n = await backboneDrain();
    return sendJson(res, 200, { ok: true, transmitted: n });
  }
  if (path === '/api/cleanup' && req.method === 'POST') {
    const before = state.envelopes.length;
    state.envelopes = state.envelopes.filter(e => !isExpired(e));
    for (const [k, v] of Object.entries(state.seen)) if (v && v < Date.now()) delete state.seen[k];
    save();
    return sendJson(res, 200, { removed: before - state.envelopes.length });
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found', path }));
});

server.listen(PORT, () => {
  console.log(`\n  MESHNET Bridge Hub — "${state.hub.name}"`);
  console.log(`  Hub ID: ${hubId()}`);
  console.log(`  Console: http://127.0.0.1:${PORT}/`);
  console.log(`  Data:    ${DATA_FILE}`);
  console.log(`  Backbone: ${backbone.enabled ? `meshtastic via ${BRIDGE_URL} (profile ${BACKBONE_PROFILE})` : 'disabled (Wi-Fi/LAN only)'}\n`);
});
