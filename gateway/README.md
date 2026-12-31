# Gateway — policy-governed internet egress

Status: **design**.

The gateway is the only place MESHNET traffic may leave the mesh — and it does
so only under explicit owner policy. The old Supabase gossip hub is demoted
from core fallback to *one mailbox among several* behind this policy engine.

## Policy model (per hub, owner-set)

```jsonc
{
  "allowEgress": ["board.post", "directory.announce"],   // channels allowed out
  "denyEgress": ["chat.dm", "job.dispatch"],             // never leaves, even if allowed above
  "nostr": { "enabled": true, "relays": ["wss://…"], "publishBoard": true },
  "cloudMailbox": { "enabled": false },
  "maxEnvelopeBytes": 65536
}
```

Defaults are deny-most: presence and DMs never egress unless the owner says so.

## Gateways

- **Nostr mailbox sync** — board/directory mirrored to relays; inbound signed
  events re-enter as envelopes after verification.
- **Cloud mailbox** (legacy Supabase gossip hub) — store-and-forward when a
  link appears; authenticated by hub identity, not University JWT alone.
- **Store-and-forward scheduler** — when any uplink appears (fiber, LTE,
  Starlink, a visiting laptop), drain the outbox by priority within budget.

## Rule

The mesh must be fully useful with every gateway disabled. Gateways extend
reach; they never gate function.
