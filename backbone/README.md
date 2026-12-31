# Backbone — LoRa transport + airtime firewall

Status: **Meshtastic private-app adapter code-complete** (hardware validation
next — see [`MESHTASTIC.md`](MESHTASTIC.md)). RNode/KISS adapter still planned.

The backbone connects Bridge Hubs over LoRa where there is no IP. Two radio
families, one envelope:

- **Meshtastic** — private-app packets carry fragmented MESHNET envelopes.
  Implemented: `meshtastic_bridge.py` + `fragment.mjs` + `firewall.mjs`.
  Preferred for managed deployments: existing mesh routing, known hardware.
- **RNode / LXMF-style KISS** — raw KISS frames over serial. Planned for
  fixed hub-to-hub links and long-haul point-to-point shots. Will reuse the
  same fragment codec and firewall; only the transport differs.

**Full setup guide: [`MESHTASTIC.md`](MESHTASTIC.md)** — portnum choice,
512-byte payload cap, frame format, radio/channel config, run commands,
and the hub API.

## Integration review (vs. the original plan)

| Plan item | Reality found | Resolution |
| --- | --- | --- |
| "Private-app packets carry serialized envelopes" | Meshtastic caps payloads at 512 B; signed envelopes run 600–1200 B | Mandatory fragmentation codec (`fragment.mjs`), zlib by default — typical envelope fits 1 frame |
| Firewall in `sim/` as stub | Logic was sound but hardcoded to one simulated EU profile | Promoted to `backbone/firewall.mjs`, driven by `regions.json` profiles (US/EU/ANZ), frame-accurate costs |
| "Airtime firewall in front of every radio" | Hub had no radio concept; ingest was LAN-only | Hub gained `/api/backbone/*`: RX reassembly→ingest, TX queue→firewall→bridge, auto-drain, status counters |
| Radio client in Node | Meshtastic's maintained client lib is Python (`meshtastic` pkg) | Thin Python bridge owns the node; hub stays zero-dep over HTTP/JSON. Bridge does no crypto |
| ACKs for reliability | Radio ACKs would burn the duty-cycle budget | `wantAck=False`; MESHNET signed receipts are the reliability layer |
| Region profiles in `regions.json` (planned) | — | Shipped: 4 profiles with duty-cycle law vs. policy-cap distinction made explicit |

## Airtime firewall (non-negotiable)

Priority orders the queue; it never creates airtime. The firewall in front of
every radio enforces:

1. **Regional duty cycle** — EU868 1% per sub-band (36 s/hr) as law; US915 as
   an explicit policy budget (FCC constrains dwell time, not %). Profiles in
   `regions.json`.
2. **Per-class budgets** — prio 0 may preempt the queue but still waits for a
   legal transmit window. Prio 3 (bulk) only transmits when budget remains.
3. **Fragmentation** — envelopes split into ≤512 B frames (`fragment.mjs`);
   reassembly is bounded (64 packs, 10-min TTL) against junk frames.
4. **Batching** — directory/board sync should batch at the hub before
   enqueue (hub-side optimization, next iteration).

## Hardware kit (field ops)

- Fixed hub node: RNode or Meshtastic T-Beam-class radio + Pi/old Android host,
  solar/battery, directional antenna for point-to-point, omni for coverage.
- Coverage coach: walk-test script in `sim/` logs RSSI/SNR per geohash cell.
- Node health over LoRa: `presence.heartbeat` with battery/uptime meta (prio 2,
  batched) — never chatty.

## Build order

1. ✅ Simulator-validated firewall logic → promoted to production module.
2. ✅ Meshtastic private-app adapter (bridge, codec, hub API) — code-complete.
3. Hardware validation: node pair on a bench, then two-hub field test with
   IP unplugged (board + DM across LoRa).
4. RNode KISS adapter for fixed links (reuses codec + firewall).
