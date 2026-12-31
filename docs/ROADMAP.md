# Roadmap — build order

Each step is useful on its own; later steps never break earlier ones.

## ✅ Step 1 — Protocol spec + identity (done in v0.1)
- `protocol/SPEC.md`, `vectors.json`, reference impl `mesh.mjs`
- Ed25519 identity, `mesh1…` IDs, contact cards, envelope lifecycle

## ✅ Step 2 — One Bridge Hub over Wi-Fi/LAN (done, MVP)
- `hub/hub.mjs`: mailbox, dedup, TTL, presence, directory, board, jobs, receipts
- Services: `@ask`, `@board`, `@directory`, `@home`, `@dispatch`
- Operator console at `/` (extracted Suite mesh view)

## Step 3 — LoRa backbone (next)
- Airtime firewall from `sim/` into `backbone/` (region profiles, fragmentation)
- Meshtastic private-app adapter; two nodes; board+DM across LoRa, IP unplugged
- RNode KISS adapter for fixed links

## Step 4 — BitChat leaf interop
- Envelope-over-BitChat payload mapping; cross-signed contact cards
- Courier outbox (spray-and-wait) on phones

## Step 5 — Hub federation
- Port Rust libp2p node; gossip `sync.state`; anti-entropy on reconnect
- File-level audit of legacy mesh code decides extraction depth

## Step 6 — Gateway policy engine
- Owner-policy egress; Nostr mailbox sync; cloud mailbox as one gateway

## Step 7 — Economics plugin (last, deliberately)
- Proof of Useful Relay: signed receipts, uptime challenges, capped rewards
- Mining/token plugins consume proofs; core stays token-free

## Parallel tracks
- **Trust**: University hub/operator certification wiring; relay reputation
- **Field ops**: antenna/power kit, coverage coach, region radio profiles
- **Sim**: partition tests + field harness feeding real profiles
