# MESHNET

**A delay-tolerant mesh network for people and machines that lose the internet.**

MESHNET is a clean-room extraction and rebuild of the XMRT DAO fleet stack into one
simple model:

> **Core has no token, no DAO, and no AI dependency. Agents are services.
> Economics is a plugin. The radio layers are adapters.**

The existing fleet (mobilemonero hub, Rust libp2p node, gossip hub, Suite console,
University certification) proved an *IP mesh for agents*. MESHNET keeps that DNA and
adds what was missing: a phone radio leaf, a LoRa backbone, a packaged consumer
services layer, and a language-agnostic wire protocol that everything else adapts to.

```
  phone (BLE leaf) ──► Bridge Hub (Wi-Fi / LAN) ──► LoRa backbone ──► Bridge Hub
        ▲                      │  @ask @board @directory @home            │
        └──────────────────────┘                                          │
                          hub ◄── libp2p federation (when IP exists) ──► hub
                                        │
                                 gateway (owner policy)
                                        │
                              Nostr / internet / cloud mailbox
```

## Design rules

1. **Protocol first.** The envelope, identity, channels, and priority classes in
   [`protocol/`](protocol/) are the real asset. Language-agnostic, versioned, with
   test vectors. Everything else is an adapter that must conform to it.
2. **Local-first, offline-first.** A hub works with no internet, no cloud, no account.
   The internet is an opportunistic uplink, never a dependency.
3. **Services, not personas.** `@ask`, `@board`, `@directory`, `@home`, `@dispatch`
   are mesh service identities anyone can run — not branded characters.
4. **Trust infrastructure, not people-scoring.** University certification vouches for
   *hubs and operators*; TrustGraph-style scoring rates *relays and listings*.
   Consumers are just a keypair and a QR code.
5. **Economics last, and honest.** No faucet for pings. Rewards — if any — pay for
   *verifiable useful work*: signed delivery receipts, uptime challenges answered by
   fixed nodes, directory/board sync carried. See [`econ/`](econ/).
6. **Airtime is sacred.** LoRa duty-cycle budgets and a priority firewall sit in
   front of every radio. See [`backbone/`](backbone/).

## Repository layout

| Path | What it is | Status |
| --- | --- | --- |
| [`protocol/`](protocol/) | Envelope, identity, channels, priority classes, test vectors | **v0.1 spec + vectors** |
| [`hub/`](hub/) | Bridge Hub daemon: mailbox, local-first store, `@ask`/`@board`/`@directory`/`@home` services, HTTP+WS API, operator console | **working MVP** |
| [`backbone/`](backbone/) | LoRa adapter (Meshtastic private-app packets, RNode KISS) + airtime firewall | design + simulator stub |
| [`leaf/`](leaf/) | BitChat BLE interop, courier envelopes, offline geohash channels | design |
| [`federation/`](federation/) | Hub-to-hub libp2p (Rust node, repurposed) — only when IP exists | design |
| [`gateway/`](gateway/) | Nostr/internet sync under owner policy; cloud mailbox demoted to one gateway among many | design |
| [`trust/`](trust/) | University hub/operator certification, relay reputation, signed listings, vouching, rate limits | design |
| [`econ/`](econ/) | Proof-of-Useful-Relay receipts + optional mining/token plugins (never in core) | design |
| [`sim/`](sim/) | Partition & airtime simulator + field-test harness | stub |
| [`console/`](console/) | Operator console (extracted mesh view from Suite) — operator-facing only | lives in `hub/public/` for now |
| [`docs/`](docs/) | Architecture, extraction audit, build order, field ops | living docs |

## Quick start (Bridge Hub MVP)

Requires Node.js ≥ 20. Zero dependencies — nothing to `npm install`.

```sh
node hub/hub.mjs            # starts on http://127.0.0.1:8787
# open the console, create an identity, post to @board, ask @ask something
node test/protocol.test.mjs # protocol vectors + hub smoke tests
```

The hub implements the full envelope lifecycle: create → sign → queue → deliver →
receipt → dedup → TTL expiry, plus presence, directory, board, jobs, and the
service bots. It is the reference implementation of `protocol/` over Wi-Fi/LAN.

## Build order (each step useful on its own)

1. ✅ Protocol spec, identity, test vectors
2. ✅ One Bridge Hub with `@ask` + `@board` over Wi-Fi/LAN
3. LoRa backbone: two nodes, airtime firewall, duty-cycle budget
4. BitChat leaf interop for normal phones
5. Hub federation over libp2p when IP exists
6. Gateway policy engine (Nostr / cloud mailbox)
7. Economics plugin (signed relay receipts) — last, deliberately

## Provenance

This repo extracts, rather than rewrites, from:

- **mobilemonero** — fleet hub, gossip relay, dashboard (→ `hub/`)
- **Rust mesh node** — libp2p + mDNS + Gossipsub (→ `federation/`)
- **Gossip hub** — Supabase edge mailbox (→ `gateway/`, demoted)
- **Fleet / University** — JWT certification (→ `trust/`)
- **Suite** — operator cockpit, `@ask` brain (→ `hub/` services + console)
- **Meshnet / Proof of Participation** — offline mining concept (→ `econ/`, redesigned)

See [`docs/EXTRACTION-AUDIT.md`](docs/EXTRACTION-AUDIT.md) for the full inventory
and [`docs/ROADMAP.md`](docs/ROADMAP.md) for sequencing.

## License

MIT — see [`LICENSE`](LICENSE). Build it, run it, fork it.
