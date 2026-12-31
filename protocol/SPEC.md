# MESHNET Protocol — v0.1

Language-agnostic. This document plus `vectors.json` is the contract every
adapter (BLE leaf, LoRa backbone, libp2p federation, gateway) must satisfy.
Implementations that disagree with the vectors are wrong, not creative.

## 1. Identity

- Every actor (person, hub, sensor, vehicle, service bot) has an **Ed25519 keypair**.
- **ID** = `mesh1` + base32 (lowercase, no padding) of the first 16 bytes of
  `SHA256(publicKey)`. Example: `mesh1k7...` (31 chars: 5-char prefix + 26 base32 chars).
- **Contact card** = signed JSON: `{ id, name, pubkey (base64), kind, createdAt, sig }`.
  Renders as a QR code. Cross-signing (BitChat / Nostr / Meshtastic keys) is an
  optional attestation field, never a requirement.
- **Service identities** are ordinary identities with well-known names:
  `@ask`, `@board`, `@directory`, `@home`, `@dispatch`. Any hub may run them;
  a directory announcement says who currently does.
- Recovery: seed phrase export/import is local-only. There is no server recovery.
  Losing the key = new identity; vouching (see `trust/`) re-establishes reputation.

## 2. Envelope

Every message on any transport is one envelope:

```jsonc
{
  "v": 1,                          // protocol version
  "id": "env_…",                   // SHA256(canonical header+body) hex, first 16 bytes → "env_"+32 hex
  "from": "mesh1…",                // sender identity ID
  "to": "mesh1… | @board | #geo:9q… | *",  // recipient, service, geohash channel, or broadcast
  "channel": "board.post",         // dotted channel name (see §4)
  "prio": 2,                       // priority class 0..3 (see §5)
  "createdAt": 1735689600000,      // ms epoch, sender clock (untrusted)
  "expiresAt": 1736294400000,      // ms epoch; 0 = never. TTL enforced by hubs.
  "hop": 0,                        // increment per relay; 0 = origin
  "body": { /* channel payload, opaque to core */ },
  "sig": "base64…"                 // Ed25519 over canonical bytes of all fields above
}
```

Canonical form: JSON with sorted keys, no whitespace. The signature covers the
canonical bytes of the envelope **without** `sig`. Verification is mandatory at
hubs; leaf-only relays may skip it under battery constraints but must not modify.

## 3. Delivery semantics (delay-tolerant)

- **Store-and-forward.** Hubs hold envelopes until expiry or delivery. No
  end-to-end connection is ever assumed.
- **Dedup.** Hubs keep a seen-set of envelope IDs (with expiry ≥ envelope TTL).
  Duplicates are dropped silently — gossip makes duplicates normal.
- **Receipts.** A recipient (or receiving hub on its behalf, if policy allows)
  returns a `receipt` envelope: `{ ref: envId, to: sender, signed: true }`.
  Receipts are the raw material for econ/ (proof of useful relay) and for
  sender-side retry policy.
- **Courier mode.** Any node that physically meets another may carry envelopes
  (spray-and-wait with a copy budget). Carrying is a first-class transport,
  not a hack.
- **Ordering** is best-effort per sender by `createdAt`; no global order exists.

## 4. Channels

| Channel | Maps from (legacy fleet topics) | Purpose |
| --- | --- | --- |
| `presence.heartbeat` | `agent-heartbeat` | Person/hub/sensor status with expiry. Earns nothing by itself. |
| `directory.announce` | `agent-discovery` | Signed capability + directory entries, dated, expiring. |
| `job.dispatch` / `job.claim` / `job.done` | `agent-tasks` | Work orders, pickup codes, crew dispatch. |
| `board.post` | `fleet-broadcast` | Local board posts (default expiry 7 days). |
| `chat.dm` | — | Direct messages to an identity. |
| `ask.query` / `ask.answer` | — | `@ask` service: local knowledge, hub directory, offline packs. |
| `alert.emergency` | — | Authenticated emergency notices (prio 0, hub-signed). |
| `receipt.delivery` | — | Delivery receipts (see §3). |
| `sensor.report` | — | IoT/sensor translator ingress. |
| `sync.state` | — | Directory/board/knowledge-pack state sync between hubs. |

New channels need: a payload schema, a default TTL, a priority guidance, and a
test vector. Core never interprets bodies beyond routing, TTL, and dedup.

## 5. Priority classes & airtime

| Prio | Class | Examples | LoRa policy |
| --- | --- | --- | --- |
| 0 | Emergency | `alert.emergency` | May preempt queue; still duty-cycle legal |
| 1 | Interactive | `chat.dm`, `job.*`, `ask.*` | Normal budget |
| 2 | Community | `board.post`, `directory.announce` | Batched; hub-originated sync preferred |
| 3 | Bulk | knowledge packs, sensor history | Only when airtime budget remains; courier/USB preferred |

The airtime firewall (`backbone/`) enforces per-region duty-cycle limits
(e.g. EU868 1%) regardless of priority — priority orders the queue, it does not
create airtime.

## 6. Geohash channels

`#geo:<geohash>` addresses everyone who subscribed locally. Offline boards are
one geohash cell (precision 5 ≈ 5 km) per hub default. Subscriptions are local
hub state, never published.

## 7. Trust hooks (not core rules)

- Hubs **may** require University certification to relay prio 0/1 traffic.
- Listings and directory entries **should** be signed and may carry vouch chains.
- Rate limits per identity are hub policy, applied before the radio.
- Core protocol mandates only: valid signature, unexpired, not seen, legal size.

## 8. Size limits

- Envelope (serialized) ≤ 4 KiB on LoRa-class links; ≤ 64 KiB on IP links.
  Hubs fragment bulk payloads into prio-3 envelopes referencing a pack ID.
- Body fields are UTF-8 JSON. Binary goes base64 inside a `blob` body field.

## 9. Versioning

`v` is envelope-level. v1 receivers must accept and forward unknown channels
opaque. Breaking changes bump `v` and ship new vectors before code.
