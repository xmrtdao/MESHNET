# Economics — plugin, never core

Status: **design, deliberately last in the build order.**

Core MESHNET has no token and no DAO dependency. This directory holds the
redesigned Proof of Participation as an *optional application* riding the
network — and fixes its fatal flaw.

## The flaw in "ping as proof"

A ping that gets logged, hashed, and rewarded is farmable by emulators and
Sybil devices within a week. Presence alone earns nothing, or almost nothing.

## Proof of Useful Relay (the clean version)

Rewards — if a deployment enables them — pay only for verifiable useful work:

1. **Signed delivery receipt** — recipient signs `receipt.delivery` referencing
   the relayed envelope; the relay presents receipt + envelope for credit.
2. **Uptime challenge** — fixed nodes answer signed challenges on schedule;
   proves a real radio stayed up, not an emulator burst.
3. **Sync carried** — hub presents countersigned sync summaries showing board/
   directory state it propagated to a peer that lacked it.

All three are capped per identity per epoch, require a certified-or-vouched
fixed node (anti-Sybil), and settle offline-first: receipts accumulate locally
and redeem when any gateway path appears.

## Mining/token

The XMRT token and offline mining concepts from Meshnet/PoP live here as
plugins consuming receipt proofs — applications of the network, never the
network itself. A hub with econ/ deleted must lose zero function.
