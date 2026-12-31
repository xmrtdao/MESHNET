# Federation — hub-to-hub over IP (when IP exists)

Status: **design**. Source asset: the existing Rust libp2p node from
mobilemonero (mDNS discovery, Gossipsub capability announcements,
request-response dispatch, Noise + Yamux). Kept as-is; repurposed.

Federation is an *accelerator*, never a dependency. When two hubs share IP
(LAN, internet, VPN), they sync directly; when they don't, LoRa/courier/gateway
paths carry the same envelopes. The envelope format does not change.

## Sync model

- **Gossipsub topics** mirror protocol channels: `presence`, `directory`,
  `board`, `jobs`, `sync`. Capability announcements (who runs `@ask`, which
  knowledge packs) ride `directory.announce`.
- **Anti-entropy**: on reconnect, hubs exchange seen-set summaries (envelope ID
  hashes by day) and pull missing `sync.state` — directory, board, knowledge
  packs — instead of re-gossiping everything.
- **mDNS** for zero-config LAN pairing; manual peer IDs / QR for internet links.

## What federation must never do

- Assume the other hub is trusted: signatures verify at ingest either way.
- Block local service: a hub partitions cleanly and keeps answering `@ask`.
- Leak gateway policy: federation sync follows the same egress rules as
  `gateway/` (no DM payloads to untrusted peers, etc.).
