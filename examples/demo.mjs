// examples/demo.mjs — end-to-end demo against a running Bridge Hub.
// Prereq: node hub/hub.mjs   (then, in another terminal:)  node examples/demo.mjs
// Shows the production client path: create identity locally, sign envelopes
// locally, POST to /api/ingest. The hub never sees private keys.

import {
  createIdentity, createEnvelope, contactCard, verifyContactCard, makeReceipt, verifyEnvelope,
} from '../protocol/mesh.mjs';

const BASE = process.env.MESHNET_HUB || 'http://127.0.0.1:8787';
const post = async (path, body) => {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
};
const get = async (path) => (await fetch(BASE + path)).json();

const me = createIdentity('Demo Sam', 'person');
console.log('My identity:', me.id);

const card = contactCard(me);
console.log('Contact card verifies:', verifyContactCard(card));

const hub = await get('/api/hub');
console.log('Hub:', hub.name, hub.id);

// 1) Presence heartbeat (with pubkey for first contact)
const hb = createEnvelope(me, {
  to: '*', channel: 'presence.heartbeat',
  body: { name: me.name, senderPubkey: me.pubkey, senderName: me.name, meta: { battery: 82 } },
});
console.log('Heartbeat ingest:', await post('/api/ingest', hb));

// 2) Board post
const post1 = createEnvelope(me, { to: '*', channel: 'board.post', body: { text: 'Demo: hub is up, coffee is on ☕', authorName: me.name } });
console.log('Board post ingest:', await post('/api/ingest', post1));

// 3) Directory announcement
const ann = createEnvelope(me, { to: '@directory', channel: 'directory.announce', body: { name: me.name, offers: ['rideshare to town', 'phone charging'], note: 'Near the ridge gate' } });
console.log('Directory ingest:', await post('/api/ingest', ann));

// 4) Ask @ask (signed envelope; answer arrives in inbox)
const askId = hub.services.ask.id;
const q = createEnvelope(me, { to: '@ask', channel: 'ask.query', body: { q: 'who is here?' } });
console.log('Ask ingest:', await post('/api/ingest', q));
await new Promise(r => setTimeout(r, 300));
const inbox = await get(`/api/inbox?for=${me.id}&channel=ask.answer`);
const answer = inbox.envelopes.filter(e => e.body.ref === q.id).pop();
console.log('\n@ask answered:\n' + (answer?.body.answer || '(no answer found)'));

// 5) Receipt: sign a delivery receipt for the answer (proof-of-useful-relay raw material)
if (answer) {
  const receipt = makeReceipt(me, answer);
  console.log('\nReceipt ingest:', await post('/api/ingest', receipt));
  console.log('Receipt signature valid:', verifyEnvelope(receipt, me.pubkey).ok);
}

// 6) Job lifecycle: dispatch → claim (second identity)
const job = createEnvelope(me, { to: '@dispatch', channel: 'job.dispatch', body: { jobId: 'job_demo1', title: 'Pick up water filters', detail: 'Shop on 5th, code 4417', pickupCode: '4417' } });
console.log('\nJob dispatch:', await post('/api/ingest', job));
const worker = createIdentity('Demo Jo', 'person');
const claim = createEnvelope(worker, { to: '@dispatch', channel: 'job.claim', body: { jobId: 'job_demo1', senderPubkey: worker.pubkey, senderName: worker.name } });
console.log('Job claim:', await post('/api/ingest', claim));
const jobs = await get('/api/jobs');
console.log('Jobs now:', JSON.stringify(jobs.jobs, null, 1).slice(0, 600));

console.log('\nDemo done. Open the console at', BASE + '/');
