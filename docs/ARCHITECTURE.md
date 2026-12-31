# Architecture

## The clean model

```
┌─────────────┐   BLE leaf    ┌──────────────────┐   LoRa backbone   ┌──────────────────┐
│  Phone      │◄─────────────►│  Bridge Hub      │◄─────────────────►│  Bridge Hub      │
│  (BitChat)  │   courier     │  @ask @board     │                   │  @directory      │
└─────────────┘◄─────────────►│  @home @dispatch │◄── libp2p ──►     │  @home …         │
                              │  local-first DB  │   federation      └──────────────────┘
                              └────────┬─────────┘   (IP only)
                                       │ gateway (owner policy)
                                       ▼
                              Nostr / cloud mailbox / internet
```

**Core has no token, no DAO, no AI dependency. Agents are services. Economics
is a plugin. Radio layers are adapters.**

## Layers

| Layer | Repo path | Transport | Trust assumption |
| --- | --- | --- | --- |
| Protocol | `protocol/` | — (spec + reference impl) | Signatures verify everywhere |
| Leaf | `leaf/` | BLE (BitChat), courier | Untrusted until hub ingest |
| Hub services | `hub/` | Wi-Fi/LAN HTTP+WS | Local-first store; offline-capable |
| Backbone | `backbone/` | LoRa (Meshtastic / RNode) | Airtime firewall enforces legality |
| Federation | `federation/` | libp2p over IP | Accelerator only; partitions cleanly |
| Gateway | `gateway/` | Internet/Nostr/cloud | Deny-most default egress policy |
| Trust | `trust/` | — | Certifies hubs/operators; scores relays |
| Econ | `econ/` | — | Optional plugin; receipts-based |

## Legacy topic → channel mapping

The fleet's four gossip topics were the right instincts, renamed:

| Legacy (mobilemonero) | MESHNET channel | Meaning |
| --- | --- | --- |
| `agent-heartbeat` | `presence.heartbeat` | Person/hub/sensor status with expiry |
| `agent-discovery` | `directory.announce` | Signed capabilities, dated |
| `agent-tasks` | `job.dispatch` / `claim` / `done` | Work orders, pickup codes |
| `fleet-broadcast` | `board.post` | Local board + alerts |

## Actors → services

Eliza et al. stop being the product. They become service identities anyone
can run: `@ask` (offline answers), `@board`, `@directory`, `@home` (sensor
translator), `@dispatch`. Suite becomes the operator console (`hub/public/`).
TrustGraph scores relays/listings. University certifies hubs/operators.
Mining/token become one application riding the network.

## Failure philosophy

Every link is assumed intermittent. Envelopes carry their own TTL, signature,
and ID; hubs dedup, store, forward, and receipt. A hub with no uplink, no
peers, and no radios still answers `@ask` from local state — degraded, never
dead.
