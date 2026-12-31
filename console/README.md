# Console — operator-facing only

Status: **lives in `hub/public/`** (single-file operator console extracted from
the Suite mesh view). This directory is reserved for the standalone console
build once the hub API stabilizes.

Hard rule from the extraction: Suite's cockpit becomes the *operator* console
for a hub — mesh health, counters, peer links, policy. It is never the
consumer app. Consumers get `@ask` / `@board` / leaf clients.
