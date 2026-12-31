# Leaf — phone radio for normal people

Status: **design**. Rule from the extraction plan: *interoperate with or fork
BitChat — do not rebuild a BLE mesh from scratch.*

The leaf is how a regular phone (no root, no Termux wrangling) joins MESHNET:

- **BLE phone mesh** via BitChat interop: MESHNET envelopes ride as BitChat
  payloads; the hub translates BitChat identity ↔ MESHNET `mesh1…` ID via
  signed cross-attestation on the contact card.
- **Courier mode**: a phone that walks between a leaf-only area and hub Wi-Fi
  carries envelopes in its outbox (spray-and-wait, copy budget in envelope meta).
- **Offline geohash channels**: `#geo:<cell>` boards per neighborhood — posting
  to your cell reaches people physically near, syncing when any path appears.

## Identity bridging

| BitChat | MESHNET |
| --- | --- |
| Ed25519 keypair | Same key signs a cross-attestation |
| Display name | `directory.announce` body `name` |
| BLE gossip | `presence.heartbeat` (short TTL) |

QR contact cards (`protocol/`) carry both IDs once cross-signed — scan once,
reachable everywhere.

## Not here

No custom BLE stack, no pairing rituals, no account server. If BitChat's
transport can't carry an envelope class, that class waits for hub Wi-Fi —
graceful degradation is the design.
