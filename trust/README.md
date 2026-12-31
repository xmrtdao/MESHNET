# Trust & safety

Status: **design**. Two legacy assets, re-scoped honestly:

- **University certification** (14-module JWT fleet access) → vouches for
  **hubs and operators**, never required of consumers. A consumer needs a
  keypair and a QR code, full stop.
- **TrustGraph scoring** → rates **relays and listings** (did this hub deliver?
  did this directory entry hold up?), never scores people as humans.

## Mechanisms

- **Signed listings** — directory/board entries are signed envelopes; unsigned
  content renders with a visible "unverified" mark.
- **Vouching** — a certified hub operator can co-sign a contact card. Vouch
  chains are local hub policy input, displayed, never auto-trusted globally.
- **Rate limits** — per-identity envelope budgets at the hub, applied *before*
  the radio (spam control is cheapest before airtime).
- **Authenticated emergency alerts** — `alert.emergency` (prio 0) relays only
  from hub/operator identities the local hub trusts; consumer-sent alerts are
  downgraded to board posts with attribution.
- **Relay reputation** — signed delivery receipts (see `econ/`) feed a simple,
  explainable score: delivered / promised, median latency, uptime challenges.

## Anti-goals

No global person-score, no identity registry, no certification requirement to
receive messages. Trust here protects the *network's* scarce resources
(airtime, hub storage, attention), not gatekeeps participation.
