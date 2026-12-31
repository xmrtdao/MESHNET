# Bridge Hub

The Bridge Hub is the always-on local heart of a MESHNET neighborhood: a mailbox,
a local-first store, and the packaged consumer services (`@ask`, `@board`,
`@directory`, `@home`, `@dispatch`) — extracted from the mobilemonero fleet hub
and Suite console, rebuilt zero-dependency on Node ≥ 20.

## Run

```sh
node hub/hub.mjs [--port 8787] [--data ./hub-data.json] [--name "My Hub"]
# → http://127.0.0.1:8787/   (operator console)
```

State persists to `hub-data.json` (identities, envelopes, presence, directory,
board, jobs, receipts). Delete the file to reset. The hub identity and service
identities are generated on first run and stored in that file — back it up.

## API

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | Liveness + counters |
| `GET /api/hub` | Hub identity, geohash, service identities |
| `POST /api/identity` | Create an identity (returns private key once — store locally) |
| `POST /api/ingest` | Submit a **signed envelope** (the real client path) |
| `GET /api/inbox?for=<id>&channel=<ch>` | Poll mailbox (DMs, broadcasts, geohash) |
| `GET /api/board` | Latest board posts |
| `GET /api/presence` | Live heartbeats |
| `GET /api/directory` | Capability announcements |
| `GET /api/jobs` | Jobs board |
| `GET /api/receipts` | Delivery receipts seen |
| `POST /api/ask` | Console convenience: ask `@ask`, get answer inline |
| `POST /api/cleanup` | Drop expired envelopes/seen-set entries |

Production clients sign envelopes locally with `protocol/mesh.mjs` and POST to
`/api/ingest` — the hub never sees private keys. `/api/ask` is the operator
console shortcut only.

## Services

- **@ask** — offline Q&A over hub-local state (presence, board, jobs, directory)
  plus pluggable knowledge packs (`docs/KNOWLEDGE-PACKS.md`, planned).
- **@board** — posts via DM-to-`@board` or direct `board.post` envelopes.
- **@directory** — signed capability announcements, answered as a readable list.
- **@home** — sensor translator: `sensor.report` in, readable home log on board.
- **@dispatch** — job dispatch/claim/done lifecycle (see `job.*` channels).

## Next

LoRa backbone adapter plugs in behind `/api/ingest` (see `backbone/`); libp2p
federation syncs `sync.state` between hubs when IP exists (see `federation/`).
