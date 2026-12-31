# Backbone — LoRa transport + airtime firewall

Status: **design + simulator stub** (`sim/` exercises the logic without hardware).

The backbone connects Bridge Hubs over LoRa where there is no IP. Two radio
families, one envelope:

- **Meshtastic** — private-app packets carry serialized MESHNET envelopes.
  Preferred for managed deployments: existing mesh routing, known hardware.
- **RNode / LXMF-style KISS** — raw KISS frames over serial. Preferred for
  fixed hub-to-hub links and long-haul point-to-point shots.

## Airtime firewall (non-negotiable)

Priority orders the queue; it never creates airtime. The firewall in front of
every radio enforces:

1. **Regional duty cycle** — e.g. EU868 1% per sub-band; US915 dwell-time rules.
   Region profiles live in `regions.json` (planned): SF, bandwidth, duty cycle.
2. **Per-class budgets** — prio 0 may preempt the queue but still waits for a
   legal transmit window. Prio 3 (bulk) only transmits when budget remains.
3. **Fragmentation** — envelopes > radio MTU fragment into prio-appropriate
   chunks referencing the parent envelope ID; reassembly at the far hub.
4. **Batching** — directory/board sync batches into single frames where legal.

## Hardware kit (field ops)

- Fixed hub node: RNode or Meshtastic T-Beam-class radio + Pi/old Android host,
  solar/battery, directional antenna for point-to-point, omni for coverage.
- Coverage coach: walk-test script in `sim/` logs RSSI/SNR per geohash cell.
- Node health over LoRa: `presence.heartbeat` with battery/uptime meta (prio 2,
  batched) — never chatty.

## Build order

1. Simulator-validated firewall logic (token bucket per class).
2. Meshtastic private-app adapter against one real node pair.
3. RNode KISS adapter for fixed links.
4. Two-hub field test: board + DM across LoRa with IP unplugged.
