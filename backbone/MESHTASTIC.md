# Meshtastic Private-App Adapter — Setup Guide

The backbone adapter that carries MESHNET envelopes between Bridge Hubs over
LoRa. Status: **code-complete, hardware-unvalidated** (per project convention,
testing follows integration).

## How it fits together

```
Hub A (hub.mjs)                     Hub B (hub.mjs)
  │ signed envelope                   ▲ reassembled envelope
  │ → backbone/firewall.mjs           │ → ingest() (verify, dedup, TTL)
  │ → backbone/fragment.mjs           │
  │   (≤512B PRIVATE_APP frames)      │
  ▼ HTTP POST /send                   ▲ HTTP POST /api/backbone/rx
meshtastic_bridge.py ──USB/TCP──► Meshtastic node ──LoRa mesh──► Meshtastic node
        (Python, meshtastic pkg)              (dedicated MESHNET channel, shared PSK)
```

- **Portnum:** `256` = `PRIVATE_APP` for development. Production options, in
  order of preference: register a portnum in the 64–127 range via PR to
  `meshtastic/protobufs` (`portnums.proto`), or keep a private value in
  256–511 per deployment. Both bridge ends must match (`--portnum`).
- **Payload cap:** Meshtastic `Data.payload` ≤ **512 bytes**. A signed
  envelope is ~600–1200 B of JSON, so fragmentation is mandatory (below).
- **No radio ACKs:** the bridge sends with `wantAck=False`. MESHNET has its
  own signed delivery receipts; radio-layer ACKs would burn the airtime
  budget the firewall is protecting.
- **Crypto boundary:** the Python bridge does no crypto. It moves opaque
  frames. Signatures verify at hub ingest on both ends.

## Frame format (`backbone/fragment.mjs`)

```
byte 0-1   'M' 'N' magic
byte 2     frame version (1)
byte 3     flags: bit0 LAST fragment · bit1 zlib-compressed payload
byte 4     fragment index (0-based)
byte 5     fragment count (1..255)
byte 6-13  packId (random per transmission)
byte 14-21 envIdHash = SHA256(envelope.id)[0:8]
byte 22..  chunk (≤490 bytes)
```

Typical envelope: ~700 B JSON → zlib ≈ 350 B → **1 frame**. Uncompressed
worst case ~1200 B → 3 frames. The `Reassembler` bounds memory (64 packs,
10-min TTL, oldest-eviction) so junk frames can't exhaust the hub.

## One-time setup

### 1. Hardware

- Two Meshtastic nodes (T-Beam / T-Echo / Heltec-class — any with USB serial
  or Wi-Fi). One per hub. Keep them as *dedicated relay nodes*: the Bridge
  Hub host (Pi / old Android / laptop) talks to its node over USB.

### 2. Radio config (both nodes, must match)

```sh
pip install meshtastic
meshtastic --info                                    # verify node seen over USB
meshtastic --set lora.region US                      # or EU_868 / ANZ per regions.json
meshtastic --set lora.modem_preset LONG_FAST
meshtastic --set device.role RELAY                   # fixed infrastructure node
```

Profile ↔ config mapping lives in `backbone/regions.json` (`US915_LONG_FAST`,
`EU868_LONG_FAST`, `EU868_MEDIUM_SLOW`, `ANZ915_LONG_FAST`). The hub must run
with the matching `--profile`, or the firewall budget won't match the radio.

### 3. Dedicated channel (both nodes)

In the Meshtastic app: **Channels → Add** → name `MESHNET`, generate a PSK,
set it on both nodes (role SECONDARY, or PRIMARY if the node is MESHNET-only).
This keeps MESHNET frames off public text channels and encrypts them at the
Meshtastic layer (defense in depth — envelopes are already signed).

### 4. Bridge + hub (each hub host)

```sh
# Terminal 1 — radio bridge (Python; owns the Meshtastic node)
python3 backbone/meshtastic_bridge.py \
  --device /dev/ttyUSB0 \        # or --host 192.168.1.50 for TCP/Wi-Fi nodes
  --portnum 256 \
  --hub http://127.0.0.1:8787 \
  --listen 8790
  # add --dest '!1a2b3c4d' to unicast to a specific node instead of broadcast

# Terminal 2 — Bridge Hub with backbone enabled
node hub/hub.mjs --backbone meshtastic \
  --bridge http://127.0.0.1:8790 \
  --profile US915_LONG_FAST
```

Env equivalents: `MESHNET_BACKBONE=meshtastic MESHNET_BRIDGE=... MESHNET_PROFILE=...`.

### 5. Verify the path

```sh
curl localhost:8790/health                 # bridge up, portnum, stats
curl localhost:8787/api/backbone/status    # hub: enabled, firewall budget/queue
# post to @board on Hub A → watch Hub B's board + /api/backbone/status rx counters
```

## Hub API additions

| Endpoint | Used by | Purpose |
| --- | --- | --- |
| `GET /api/backbone/status` | operator | enabled?, profile, firewall budget/queue, TX/RX counters |
| `POST /api/backbone/rx` | bridge → hub | one received frame (base64) → reassemble → ingest |
| `POST /api/backbone/tx` | hub → firewall | queue an envelope for LoRa relay |
| `POST /api/backbone/drain` | operator/scheduler | force-transmit everything the budget allows |

Relay policy in `backboneEnqueue()`: broadcasts, `#geo:` channels, and
service-addressed envelopes relay; DMs to locally-known identities stay on
LAN. Unknown-recipient DMs relay (that's the point of the backbone).

## Airtime firewall (`backbone/firewall.mjs`)

Promoted from `sim/airtime.mjs`, now profile-driven:

- **Budget:** hourly window. EU profiles: legal duty cycle (1% = 36 s/hr).
  US profile: policy cap (FCC has no % duty limit; dwell-time is firmware's job).
- **Cost:** sum of fragment bytes × profile `airtimeMsPerByte`. An envelope
  whose cost exceeds a full hour's budget is rejected at enqueue.
- **Ordering:** prio 0→3, then oldest-first. Head-of-line blocking is
  intentional — priority order is never violated to squeeze out bulk.
- **Auto-drain:** enqueue triggers an immediate drain attempt; deferred
  envelopes transmit when the window resets (call `/api/backbone/drain`
  on a timer, or it happens on the next enqueue).

## Known constraints & honest caveats

1. **Meshtastic mesh routing is hop-limited** (~3 hops default). Backbone
   links are hub-to-hub neighbors; multi-hop beyond that rides relay nodes
   the Meshtastic mesh provides — MESHNET envelopes survive either way
   because they're store-and-forward at the hub layer.
2. **512 B/frame with per-hop flood routing** means a 3-frame envelope costs
   3× airtime on every hop. Compression (default on) usually collapses it
   to 1 frame. Keep board posts short; bulk sync prefers courier/gateway.
3. **Serial bridge is a single point of failure** per hub. The hub keeps
   working on LAN if the bridge dies; the firewall queue just grows.
   Restart the bridge; queued envelopes drain when budget allows.
4. **PSK/channel mismatch = silent black hole.** If RX counters stay at 0,
   check channel name + PSK + portnum on both ends before debugging code.
5. **RNode/KISS adapter** (fixed point-to-point links) is still future work;
   it will share `fragment.mjs` + `firewall.mjs` unchanged — only the
   transport under `/send` differs.

## Files

| File | Role |
| --- | --- |
| `backbone/meshtastic_bridge.py` | Python bridge: Meshtastic node ↔ hub HTTP |
| `backbone/fragment.mjs` | Frame codec + reassembler (zlib, ≤512 B frames) |
| `backbone/firewall.mjs` | Production airtime firewall (profile-driven) |
| `backbone/regions.json` | Region/modem profiles + budget parameters |
| `hub/hub.mjs` (`/api/backbone/*`) | RX ingest, TX queue, drain, status |
