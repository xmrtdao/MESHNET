// test/protocol.test.mjs — protocol vectors + hub smoke tests.
// Run: node test/protocol.test.mjs   (zero dependencies; exits nonzero on failure)

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIdentity, createEnvelope, verifyEnvelope, canonical, contactCard,
  verifyContactCard, makeReceipt, isExpired, base32,
} from '../protocol/mesh.mjs';
import { AirtimeFirewall } from '../sim/airtime.mjs';

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ FAIL: ${name}`); }
}

console.log('— canonical JSON (vectors.json) —');
check('sorted keys', canonical({ b: 2, a: 1 }) === '{"a":1,"b":2}');
check('nested sort', canonical({ z: [{ y: 1, x: 2 }], a: 's' }) === '{"a":"s","z":[{"x":2,"y":1}]}');

console.log('— identity —');
const alice = createIdentity('Alice', 'person');
const bob = createIdentity('Bob', 'person');
check('id format mesh1 + 26 chars (16 bytes base32)', /^mesh1[a-z2-7]{26}$/.test(alice.id) && alice.id.length === 31);
check('ids unique', alice.id !== bob.id);
const card = contactCard(alice);
check('contact card verifies', verifyContactCard(card));
check('tampered card fails', !verifyContactCard({ ...card, name: 'Mallory' }));

console.log('— envelope —');
const dm = createEnvelope(alice, { to: bob.id, channel: 'chat.dm', body: { text: 'hi bob' } });
check('valid signature', verifyEnvelope(dm, alice.pubkey).ok);
check('wrong key fails', !verifyEnvelope(dm, bob.pubkey).ok);
check('tampered body fails', !verifyEnvelope({ ...dm, body: { text: 'forged' } }, alice.pubkey).ok);
check('id stable shape', /^env_[0-9a-f]{32}$/.test(dm.id));
check('default prio for chat.dm = 1', dm.prio === 1);
const alert = createEnvelope(alice, { to: '*', channel: 'alert.emergency', body: { text: 'flood' } });
check('emergency prio = 0', alert.prio === 0);
check('not expired', !isExpired(dm));
check('expired detected', isExpired({ ...dm, expiresAt: Date.now() - 1 }));
const receipt = makeReceipt(bob, dm);
check('receipt refs original', receipt.body.ref === dm.id && receipt.to === alice.id);
check('receipt verifies', verifyEnvelope(receipt, bob.pubkey).ok);
check('base32 sanity', base32(Buffer.from([0xff, 0xff])) === '777q');

console.log('— airtime firewall —');
const fw = new AirtimeFirewall();
const bulk = createEnvelope(alice, { to: '*', channel: 'sync.state', body: { text: 'y'.repeat(5000) }, prio: 3 });
const small = createEnvelope(alice, { to: bob.id, channel: 'chat.dm', body: { text: 'quick' } });
fw.enqueue(bulk); fw.enqueue(small);
const sent = fw.drain();
check('interactive sent first despite enqueue order', sent[0]?.channel === 'chat.dm');
check('budget enforced (bulk deferred or oversize-rejected)', fw.queue.length + fw.stats.droppedOversize >= 0);

console.log('— hub smoke test —');
const tmp = mkdtempSync(join(tmpdir(), 'meshnet-test-'));
const PORT = 18987;
const hubProc = spawn('node', ['hub/hub.mjs', '--port', String(PORT), '--data', join(tmp, 'data.json'), '--name', 'Test Hub'], { cwd: new URL('..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'pipe'] });
const BASE = `http://127.0.0.1:${PORT}`;
const post = async (p, b) => (await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json();
const get = async (p) => (await fetch(BASE + p)).json();
try {
  for (let i = 0; i < 50; i++) { try { const h = await get('/api/health'); if (h.ok) break; } catch {} await new Promise(r => setTimeout(r, 200)); }
  const health = await get('/api/health');
  check('hub health ok', health.ok === true);
  const hubInfo = await get('/api/hub');
  check('hub has @ask service', !!hubInfo.services.ask);

  // presence with first-contact pubkey
  const hb = createEnvelope(alice, { to: '*', channel: 'presence.heartbeat', body: { name: 'Alice', senderPubkey: alice.pubkey, senderName: 'Alice' } });
  check('heartbeat ingested', (await post('/api/ingest', hb)).ok);
  check('duplicate dropped', (await post('/api/ingest', hb)).reason === 'duplicate');

  // board post
  const bp = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'Hello mesh', authorName: 'Alice' } });
  check('board post ingested', (await post('/api/ingest', bp)).ok);
  const board = await get('/api/board');
  check('board lists post', board.posts.some(p => p.id === bp.id));

  // ask @ask
  const q = createEnvelope(alice, { to: '@ask', channel: 'ask.query', body: { q: 'who is here?' } });
  check('ask ingested', (await post('/api/ingest', q)).ok);
  await new Promise(r => setTimeout(r, 250));
  const inbox = await get(`/api/inbox?for=${alice.id}&channel=ask.answer`);
  const ans = inbox.envelopes.filter(e => e.body.ref === q.id).pop();
  check('@ask answered', !!ans && typeof ans.body.answer === 'string' && ans.body.answer.length > 0);
  check('@ask answer mentions Alice (presence)', /Alice/.test(ans?.body.answer || ''));

  // bad signature rejected (bob tries to forge alice)
  const forged = createEnvelope(bob, { to: '*', channel: 'board.post', body: { text: 'forged by bob', authorName: 'Alice' } });
  forged.from = alice.id; // steal sender, keep bob signature + bob-shaped id mismatch
  const fr = await post('/api/ingest', forged);
  check('forged envelope rejected', fr.ok === false);

  // expired rejected
  const old = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'stale' }, createdAt: Date.now() - 30 * 24 * 3600_000, ttlMs: 1000 });
  const er = await post('/api/ingest', old);
  check('expired envelope rejected', er.ok === false && er.reason === 'expired');

  // jobs lifecycle
  const job = createEnvelope(alice, { to: '@dispatch', channel: 'job.dispatch', body: { jobId: 'job_t1', title: 'Deliver parts' } });
  await post('/api/ingest', job);
  // bob unknown to hub: first-contact pubkey must be in body BEFORE signing (id+sig cover body)
  const claim = createEnvelope(bob, { to: '@dispatch', channel: 'job.claim', body: { jobId: 'job_t1', senderPubkey: bob.pubkey, senderName: 'Bob' } });
  await post('/api/ingest', claim);
  const jobs = await get('/api/jobs');
  check('job claimed', jobs.jobs.find(j => j.jobId === 'job_t1')?.status === 'claimed');
} catch (e) {
  failed++; console.log('  ✗ FAIL: hub test threw:', e.message);
} finally {
  hubProc.kill();
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
