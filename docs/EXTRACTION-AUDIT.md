# Extraction audit — what existed, where it lands

Inventory from public repo surfaces (READMEs, issues, architecture index).
Honest label for the pre-MESHNET stack: **an IP mesh for agents** — resilient
coordination for machines that already have internet or LAN. Not yet a
phone-radio/LoRa network. MESHNET keeps the former, adds the latter.

| Existing asset | What it is | Lands in | Verdict |
| --- | --- | --- | --- |
| mobilemonero hub | Fleet coordination: agent messaging, two mesh layers, cloud workers, dashboard | `hub/` | Core seed — extract |
| mobilemonero mesh code | Gossipsub router, HTTP P2P node, Rust node, mesh→cloud bridge | `hub/` + `federation/` | Split: hub stays, Rust → federation |
| Rust mesh node | libp2p, mDNS, Gossipsub announcements, req/resp, Noise+Yamux | `federation/` | Keep as-is; hub-to-hub only |
| Gossip hub (Supabase) | Edge-function mailbox, University-JWT authed | `gateway/` | Demote: one mailbox among many |
| Fleet site + University | libp2p TCP, 4 topics, 14-module JWT certification | `trust/` | Keep for hub/operator certification |
| Suite | Operator cockpit, Eliza chat+tools, TrustGraph, mining/DAO views | `hub/` services + `console/` | Extract console + `@ask`; drop DAO/mining from core |
| XMRT-Ecosystem | Older DAO platform (ElizaOS, governance, contracts) | archive reference | Token/governance history only |
| Meshnet / PoP concept | Offline mining, ping-as-proof, IoT/old Androids | `econ/` | Keep concept, redesign proof (see below) |

## Gaps this repo fills

| Missing layer | Now |
| --- | --- |
| Consumer identity (keypair + QR card) | `protocol/` — Ed25519, `mesh1…` IDs, contact cards |
| BLE phone leaf | `leaf/` design (BitChat interop, don't rebuild) |
| LoRa backbone + airtime firewall | `backbone/` design + `sim/airtime.mjs` |
| Delay-tolerant routing spec | `protocol/SPEC.md` §3 (envelope, TTL, dedup, receipts, courier) |
| Packaged Bridge Hub services | `hub/` working MVP (`@ask/@board/@directory/@home/@dispatch`) |
| Gateway egress policy | `gateway/` design |
| Trust for hubs/listings | `trust/` design |
| Honest economics | `econ/` — Proof of Useful Relay |

## Proof of Participation warning (carried into econ/)

Ping-as-proof is farmable by emulators/Sybil devices within a week. The clean
version pays for *proof of useful relay*: signed delivery receipts, uptime
challenges answered by fixed nodes, sync actually carried. Presence alone
earns nothing. That one change is the difference between an incentive system
and a faucet.

## Next audit pass (file-level)

Grade production vs prototype vs documented-only in: `mesh-router.mjs`,
`mesh-node.py`, Rust `main.rs`, fleet bridge, offline sync worker. That audit
decides how much of `hub/` becomes extraction vs fresh build. Tracked in
`ROADMAP.md`.
