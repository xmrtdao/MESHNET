// test/backbone-loopback.test.mjs — hardware-free backbone loopback test.
//
// Topology (all in-process except the two real hub processes):
//
//   Hub A ──► firewall/fragment ──► fakeBridgeAB ──► Hub B ingest
//   Hub B ──► firewall/fragment ──► fakeBridgeBA ──► Hub A ingest
//
// Verifies: frame codec (fragment/reassemble, compression, out-of-order,
// junk rejection), 512B cap enforcement, firewall budgeting, and full
// two-hub routing (board post + DM + ask across the "LoRa" link).
//
// Run: node test/backbone-loopback.test.mjs   (exits nonzero on failure)

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIdentity, createEnvelope, verifyEnvelope, canonical,
} from '../protocol/mesh.mjs';
import {
  fragmentEnvelope, parseFrame, Reassembler, MAX_PAYLOAD, MAX_CHUNK,
} from '../backbone/fragment.mjs';
import { AirtimeFirewall } from '../backbone/firewall.mjs';
import { startFakeBridge } from '../backbone/fake-bridge.mjs';

let passed = 0, failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ FAIL: ${name} ${extra}`); }
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const alice = createIdentity('Loopback Alice', 'person');
const bob = createIdentity('Loopback Bob', 'person');

// ---------------------------------------------------------------- codec unit checks
console.log('— frame codec —');
{
  const small = createEnvelope(alice, { to: bob.id, channel: 'chat.dm', body: { text: 'hi' } });
  const frames = fragmentEnvelope(small);
  check('small envelope -> frames within 512B cap', frames.every(f => f.length <= MAX_PAYLOAD), `sizes=${frames.map(f => f.length)}`);
  check('small envelope is 1 compressed frame', frames.length === 1);
  const reassembler = new Reassembler();
  const back = reassembler.feed(frames[0]);
  check('single-frame roundtrip restores envelope', back?.id === small.id && back?.body.text === 'hi');

  // Force multi-frame: large body, compression off
  const big = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'x'.repeat(4000), authorName: 'Alice' } });
  const bigFrames = fragmentEnvelope(big, { compress: false });
  check('large envelope fragments to multiple frames', bigFrames.length >= 8, `count=${bigFrames.length}`);
  check('every fragment <= 512B', bigFrames.every(f => f.length <= MAX_PAYLOAD));
  check('chunk payload = 490B max', bigFrames.slice(0, -1).every(f => parseFrame(f).chunk.length === MAX_CHUNK));

  const r2 = new Reassembler();
  let restored = null;
  // feed out of order (reverse) — LoRa mesh can reorder
  for (const f of [...bigFrames].reverse()) {
    const out = r2.feed(f);
    if (out) restored = out;
  }
  check('out-of-order reassembly restores envelope', restored?.id === big.id);
  check('restored envelope signature still valid', restored && verifyEnvelope(restored, alice.pubkey).ok);
  check('restored body intact (4000 chars)', restored?.body.text.length === 4000);

  // junk frames rejected quietly
  const r3 = new Reassembler();
  check('non-MN magic ignored', r3.feed(Buffer.from('hello world junk junk junk')) === null);
  check('truncated frame ignored', r3.feed(Buffer.from([0x4d, 0x4e, 1])) === null);
  // tampered chunk -> JSON parse fails at feed completion (throws) OR signature fails downstream;
  // reassembler must not silently produce a wrong envelope
  const tampered = Buffer.from(frames[0]);
  tampered[tampered.length - 1] ^= 0xff;
  let tamperOutcome = 'null';
  try { const t = new Reassembler().feed(tampered); tamperOutcome = t ? 'envelope' : 'null'; }
  catch { tamperOutcome = 'threw'; }
  check('tampered frame does not yield valid envelope', tamperOutcome !== 'envelope');
}

// ---------------------------------------------------------------- firewall checks
console.log('— airtime firewall (loopback profile) —');
{
  const fw = new AirtimeFirewall('EU868_LONG_FAST'); // 1% = 36s/hr, tight budget
  const urgent = createEnvelope(alice, { to: '@dispatch', channel: 'alert.emergency', body: { text: 'bridge out' } });
  const post = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'hello ridge' } });
  const bulk = createEnvelope(alice, { to: '*', channel: 'sync.state', body: { text: 'z'.repeat(2500) }, prio: 3 });
  fw.enqueue(bulk); fw.enqueue(post); fw.enqueue(urgent);
  const ready = fw.drain();
  check('drain transmits in priority order', ready[0]?.env.channel === 'alert.emergency');
  check('budget respected (spent <= 36000ms)', fw.statsSnapshot().spentMs <= 36000, `spent=${fw.statsSnapshot().spentMs}`);
  check('all frames <= 512B', ready.every(({ frames }) => frames.every(f => f.length <= MAX_PAYLOAD)));
}

// ---------------------------------------------------------------- two-hub loopback
console.log('— two-hub routing via fake bridges —');
const ROOT = new URL('..', import.meta.url).pathname;
const tmp = mkdtempSync(join(tmpdir(), 'meshnet-loopback-'));
const PORT_A = 17871, PORT_B = 17872, BR_A = 17971, BR_B = 17972;
const hubAUrl = `http://127.0.0.1:${PORT_A}`;
const hubBUrl = `http://127.0.0.1:${PORT_B}`;

function startHub(port, dataFile, name, bridgePort) {
  return spawn('node', ['hub/hub.mjs', '--port', String(port), '--data', dataFile,
    '--name', name, '--backbone', 'meshtastic', '--bridge', `http://127.0.0.1:${bridgePort}`,
    '--profile', 'US915_LONG_FAST'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
}
const procA = startHub(PORT_A, join(tmp, 'a.json'), 'Hub A', BR_A);
const procB = startHub(PORT_B, join(tmp, 'b.json'), 'Hub B', BR_B);
// Crossed bridges: A->B and B->A
const bridgeAB = await startFakeBridge({ listen: BR_A, targetHub: hubBUrl, label: 'AB' });
const bridgeBA = await startFakeBridge({ listen: BR_B, targetHub: hubAUrl, label: 'BA' });

const post = async (base, p, b) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
const get = async (base, p) => (await fetch(base + p)).json();
async function waitHub(base) {
  for (let i = 0; i < 60; i++) {
    try { const h = await get(base, '/api/health'); if (h.ok) return true; } catch {}
    await sleep(200);
  }
  return false;
}

try {
  check('Hub A up', await waitHub(hubAUrl));
  check('Hub B up', await waitHub(hubBUrl));
  const stA0 = await get(hubAUrl, '/api/backbone/status');
  const stB0 = await get(hubBUrl, '/api/backbone/status');
  check('both hubs backbone-enabled', stA0.enabled && stB0.enabled);
  check('firewall profile US915_LONG_FAST', stA0.profile === 'US915_LONG_FAST');

  // Register bob on Hub B first (his pubkey known there), alice on Hub A.
  const regA = createEnvelope(alice, { to: '*', channel: 'presence.heartbeat', body: { name: 'Alice', senderPubkey: alice.pubkey, senderName: 'Alice' } });
  check('alice heartbeat -> Hub A', (await post(hubAUrl, '/api/ingest', regA)).ok === true);
  const regB = createEnvelope(bob, { to: '*', channel: 'presence.heartbeat', body: { name: 'Bob', senderPubkey: bob.pubkey, senderName: 'Bob' } });
  check('bob heartbeat -> Hub B', (await post(hubBUrl, '/api/ingest', regB)).ok === true);
  await sleep(600); // allow auto-drain A->B / B->A presence relays to land

  // 1) Board post originated on A must appear on B via LoRa frames
  const boardPost = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'Loopback board post from A', authorName: 'Alice' } });
  check('board post -> Hub A ingest', (await post(hubAUrl, '/api/ingest', boardPost)).ok === true);
  await sleep(800);
  const boardB = await get(hubBUrl, '/api/board');
  check('board post relayed A->B over backbone', boardB.posts.some(p => p.id === boardPost.id));
  check('fake bridge AB forwarded frames', bridgeAB.stats.framesForwarded >= 1, JSON.stringify(bridgeAB.stats));
  check('fake bridge enforced 512B cap (0 oversize)', bridgeAB.stats.oversizeRejected === 0);

  // 2) DM Alice->Bob crosses to Hub B (bob is not local to A... he IS known to A
  //    after presence relay; use a fresh recipient carol known only to B)
  const carol = createIdentity('Loopback Carol', 'person');
  const regC = createEnvelope(carol, { to: '*', channel: 'presence.heartbeat', body: { name: 'Carol', senderPubkey: carol.pubkey, senderName: 'Carol' } });
  await post(hubBUrl, '/api/ingest', regC);
  await sleep(400);
  const dm = createEnvelope(alice, { to: carol.id, channel: 'chat.dm', body: { text: 'Carol, gate code is 4417', senderPubkey: alice.pubkey } });
  check('DM -> Hub A ingest', (await post(hubAUrl, '/api/ingest', dm)).ok === true);
  await sleep(800);
  const inboxB = await get(hubBUrl, `/api/inbox?for=${carol.id}&channel=chat.dm`);
  check('DM relayed A->B into Carol inbox', inboxB.envelopes.some(e => e.id === dm.id));

  // 3) Large board post (multi-frame, compressed) A->B
  const bigPost = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'Weekly ridge report: '.repeat(60) + 'END', authorName: 'Alice' } });
  await post(hubAUrl, '/api/ingest', bigPost);
  await sleep(1200);
  const boardB2 = await get(hubBUrl, '/api/board');
  const bigSeen = boardB2.posts.find(p => p.id === bigPost.id);
  check('large post relayed A->B (codec intact)', !!bigSeen && bigSeen.body.text.endsWith('END'));

  // 4) Reverse direction: Bob posts on B, must appear on A
  const bobPost = createEnvelope(bob, { to: '*', channel: 'board.post', body: { text: 'Reply from B across the loopback', authorName: 'Bob' } });
  check('board post -> Hub B ingest', (await post(hubBUrl, '/api/ingest', bobPost)).ok === true);
  await sleep(800);
  const boardA = await get(hubAUrl, '/api/board');
  check('board post relayed B->A over backbone', boardA.posts.some(p => p.id === bobPost.id));

  // 5) Junk injection at Hub B backbone RX: hub must stay healthy, ignore junk
  const junk = Buffer.from('this is not a MESHNET frame at all........');
  const junkRes = await post(hubBUrl, '/api/backbone/rx', { frame_b64: junk.toString('base64') });
  check('junk frame acknowledged-but-incomplete', junkRes.ok === true && junkRes.complete === false);
  const healthB = await get(hubBUrl, '/api/health');
  check('Hub B healthy after junk', healthB.ok === true);

  // 6) Oversize frame rejected by fake bridge (512B cap is real)
  const oversize = Buffer.alloc(600, 0x4d);
  const overRes = await fetch(bridgeAB.url + '/send', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ frame_b64: oversize.toString('base64') }),
  });
  check('fake bridge rejects >512B frame', overRes.status === 400);

  // 7) Counters sane on both hubs
  const stA = await get(hubAUrl, '/api/backbone/status');
  const stB = await get(hubBUrl, '/api/backbone/status');
  check('Hub A TX > 0', stA.stats.txEnvelopes > 0, JSON.stringify(stA.stats));
  check('Hub B RX envelopes > 0', stB.stats.rxEnvelopes > 0, JSON.stringify(stB.stats));
  check('Hub B TX > 0 (reverse path used)', stB.stats.txEnvelopes > 0);
  check('Hub A RX envelopes > 0 (reverse path used)', stA.stats.rxEnvelopes > 0);
} catch (e) {
  failed++;
  console.log('  ✗ FAIL: loopback threw:', e.message);
} finally {
  procA.kill(); procB.kill();
  await bridgeAB.close(); await bridgeBA.close();
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
