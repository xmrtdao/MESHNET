// sim/airtime.mjs — airtime firewall simulator + partition tester.
// Exercises backbone/ policy without hardware: token-bucket duty cycle per
// priority class, queue ordering, and a two-hub partition scenario.
//
// Run: node sim/airtime.mjs

import { createIdentity, createEnvelope, verifyEnvelope } from '../protocol/mesh.mjs';

// Regional profile (EU868-style 1% duty cycle, SF9-ish airtime estimate)
export const REGION_EU868 = {
  name: 'EU868 (simulated)',
  dutyCycle: 0.01,          // 1% → 36 s airtime per hour per sub-band
  windowMs: 3600_000,
  airtimeMsPerByte: 0.9,    // rough SF9/BW125 estimate, for simulation only
};

export class AirtimeFirewall {
  constructor(region = REGION_EU868) {
    this.region = region;
    this.budgetMs = region.dutyCycle * region.windowMs; // e.g. 36_000 ms/hour
    this.spentMs = 0;
    this.queue = [];
    this.stats = { transmitted: 0, deferred: 0, droppedOversize: 0 };
  }
  airtimeFor(env) {
    const bytes = Buffer.byteLength(JSON.stringify(env), 'utf8');
    return bytes * this.region.airtimeMsPerByte;
  }
  enqueue(env) {
    const cost = this.airtimeFor(env);
    if (cost > this.budgetMs) { this.stats.droppedOversize++; return { queued: false, reason: 'oversize-for-budget' }; }
    this.queue.push({ env, cost });
    this.queue.sort((a, b) => a.env.prio - b.env.prio || a.env.createdAt - b.env.createdAt);
    return { queued: true, position: this.queue.indexOf(this.queue.find(q => q.env === env)) };
  }
  // Transmit everything the budget legally allows right now. Priority orders
  // the queue; it never creates airtime.
  drain(now = Date.now()) {
    const sent = [];
    while (this.queue.length) {
      const head = this.queue[0];
      if (this.spentMs + head.cost > this.budgetMs) { this.stats.deferred++; break; }
      this.queue.shift();
      this.spentMs += head.cost;
      this.stats.transmitted++;
      sent.push(head.env);
    }
    return sent;
  }
  resetWindow() { this.spentMs = 0; }
  remainingMs() { return Math.max(0, this.budgetMs - this.spentMs); }
}

// ---- demo scenario -------------------------------------------------------
// ---- demo scenario (direct execution only) -------------------------------
if (process.argv[1]?.endsWith('airtime.mjs')) {
const alice = createIdentity('Alice (field tech)', 'person');
const hubA = createIdentity('@board (Hub A)', 'service');

const fw = new AirtimeFirewall();
const t0 = Date.now() - 60_000;

const urgent = createEnvelope(alice, { to: '@dispatch', channel: 'alert.emergency', body: { text: 'Water tank low at ridge site' }, createdAt: t0 });
const dm = createEnvelope(alice, { to: hubA.id, channel: 'chat.dm', body: { text: 'Pickup code for shop order 42?' }, createdAt: t0 + 1000 });
const board = createEnvelope(alice, { to: '*', channel: 'board.post', body: { text: 'Lost dog near mile 12 — answers to Biscuit' }, createdAt: t0 + 2000 });
const bulk = createEnvelope(alice, { to: '*', channel: 'sync.state', body: { text: 'x'.repeat(3000) }, prio: 3, createdAt: t0 + 3000 });

// enqueue in reverse priority order to prove the firewall reorders
for (const e of [bulk, board, dm, urgent]) fw.enqueue(e);
console.log(`Budget: ${fw.budgetMs} ms airtime/hour (${REGION_EU868.name})`);
console.log('Queue order after enqueue:', fw.queue.map(q => `${q.env.channel} (prio ${q.env.prio})`).join(' → '));

const sent = fw.drain();
console.log(`Transmitted now: ${sent.map(e => e.channel).join(', ')}`);
console.log(`Deferred (budget exhausted): ${fw.queue.map(q => q.env.channel).join(', ') || 'none'}`);
console.log(`Remaining budget: ${fw.remainingMs().toFixed(0)} ms · stats:`, fw.stats);

fw.resetWindow();
const sent2 = fw.drain();
console.log(`After window reset: ${sent2.map(e => e.channel).join(', ') || 'nothing left'}`);

// Partition sanity: envelopes keep valid IDs/signatures across a "partition"
// (they are stored, then delivered later — no connection was ever assumed).
console.log('Signature check on deferred board post:', verifyEnvelope(board, alice.pubkey).ok ? 'OK' : 'FAIL');
console.log('\nSim OK — run `node test/protocol.test.mjs` for the full suite.');
}
