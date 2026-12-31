// backbone/firewall.mjs — production airtime firewall.
// Promoted from sim/airtime.mjs: same token-budget logic, now driven by
// backbone/regions.json profiles and aware of fragmented frame costs.
// Priority orders the queue; it never creates airtime.

import { readFileSync } from 'node:fs';
import { fragmentEnvelope } from './fragment.mjs';

const PROFILES = JSON.parse(
  readFileSync(new URL('./regions.json', import.meta.url), 'utf8')
).profiles;

export function getProfile(name) {
  const p = PROFILES[name] || PROFILES.US915_LONG_FAST;
  return {
    ...p,
    budgetMs: p.policyBudgetMsPerHour ?? (p.dutyCycle * 3600_000),
    windowMs: 3600_000,
  };
}

export class AirtimeFirewall {
  constructor(profileName = 'US915_LONG_FAST') {
    this.profile = getProfile(profileName);
    this.profileName = PROFILES[profileName] ? profileName : 'US915_LONG_FAST';
    this.spentMs = 0;
    this.windowStartedAt = Date.now();
    this.queue = []; // {env, frames, costMs, bytes}
    this.stats = { transmitted: 0, deferred: 0, droppedOversize: 0, enqueued: 0 };
  }

  maybeResetWindow(now = Date.now()) {
    if (now - this.windowStartedAt >= this.profile.windowMs) {
      this.spentMs = 0;
      this.windowStartedAt = now;
    }
  }

  // Cost of sending one envelope = sum of its frames' on-air time.
  // Frame airtime estimate: bytes * airtimeMsPerByte (refined per profile).
  plan(env) {
    const frames = fragmentEnvelope(env);
    const bytes = frames.reduce((n, f) => n + f.length, 0);
    const costMs = bytes * this.profile.airtimeMsPerByte;
    return { frames, bytes, costMs };
  }

  enqueue(env) {
    const plan = this.plan(env);
    if (plan.costMs > this.profile.budgetMs) {
      this.stats.droppedOversize++;
      return { queued: false, reason: 'oversize-for-hourly-budget', ...plan };
    }
    this.queue.push({ env, ...plan });
    this.queue.sort((a, b) => a.env.prio - b.env.prio || a.env.createdAt - b.env.createdAt);
    this.stats.enqueued++;
    return { queued: true, position: this.queue.findIndex(q => q.env === env), ...plan };
  }

  remainingMs(now = Date.now()) {
    this.maybeResetWindow(now);
    return Math.max(0, this.profile.budgetMs - this.spentMs);
  }

  /**
   * Drain all frames the budget legally allows right now.
   * @returns {{env: object, frames: Buffer[]}[]} envelopes ready to transmit, in order
   */
  drain(now = Date.now()) {
    this.maybeResetWindow(now);
    const ready = [];
    while (this.queue.length) {
      const head = this.queue[0];
      if (this.spentMs + head.costMs > this.profile.budgetMs) {
        this.stats.deferred++;
        break; // head-of-line: priority order is preserved, budget is law
      }
      this.queue.shift();
      this.spentMs += head.costMs;
      this.stats.transmitted++;
      ready.push({ env: head.env, frames: head.frames });
    }
    return ready;
  }

  statsSnapshot(now = Date.now()) {
    return {
      profile: this.profileName,
      budgetMsPerHour: this.profile.budgetMs,
      spentMs: Math.round(this.spentMs),
      remainingMs: Math.round(this.remainingMs(now)),
      queued: this.queue.length,
      ...this.stats,
    };
  }
}
