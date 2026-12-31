// backbone/fake-bridge.mjs — hardware-free stand-in for meshtastic_bridge.py.
//
// Implements the exact HTTP contract the hub expects from the real bridge:
//   POST /send   {frame_b64}          -> forward frame to the peer hub
//   GET  /health /stats               -> {ok, stats}
//
// Each frame is checked against the Meshtastic 512-byte payload cap, then
// POSTed to the peer hub's /api/backbone/rx — precisely what the Python
// bridge does when a PRIVATE_APP packet arrives over LoRa. The fake bridge
// can also inject frames directly (for codec tests) via its stats/injection
// helper exported below.
//
// Standalone use (two terminals, two hubs):
//   node backbone/fake-bridge.mjs --listen 8791 --to http://127.0.0.1:8788
//   node hub/hub.mjs --backbone meshtastic --bridge http://127.0.0.1:8791 ...

import { createServer } from 'node:http';

export const MAX_FRAME_BYTES = 512;

export function startFakeBridge({ listen = 8791, targetHub = 'http://127.0.0.1:8788', label = 'fake' } = {}) {
  const stats = { framesReceived: 0, framesForwarded: 0, oversizeRejected: 0, errors: 0, bytesForwarded: 0 };
  const injections = [];

  async function forward(frameBuf) {
    const r = await fetch(targetHub + '/api/backbone/rx', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        frame_b64: frameBuf.toString('base64'),
        from_node: '!fake' + label,
        rx_snr: 8.5,
        rx_rssi: -92,
      }),
    });
    return r.ok;
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const sendJson = (code, obj) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const readBody = () => new Promise((resolve) => {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => { try { resolve(JSON.parse(buf || '{}')); } catch { resolve({}); } });
    });

    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/stats')) {
      return sendJson(200, { ok: true, fake: true, label, targetHub, stats });
    }
    if (req.method === 'POST' && url.pathname === '/send') {
      const body = await readBody();
      let frame;
      try { frame = Buffer.from(body.frame_b64 || '', 'base64'); } catch { frame = Buffer.alloc(0); }
      if (!frame.length || frame.length > MAX_FRAME_BYTES) {
        stats.oversizeRejected++;
        return sendJson(400, { ok: false, reason: 'frame must be 1..512 bytes', bytes: frame.length });
      }
      stats.framesReceived++;
      stats.bytesForwarded += frame.length;
      injections.push(frame);
      try {
        const ok = await forward(frame);
        if (ok) stats.framesForwarded++;
        else { stats.errors++; return sendJson(502, { ok: false, reason: 'peer hub rejected forward' }); }
      } catch (e) {
        stats.errors++;
        return sendJson(502, { ok: false, reason: String(e.message || e) });
      }
      return sendJson(200, { ok: true, bytes: frame.length });
    }
    return sendJson(404, { error: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(listen, '127.0.0.1', () => {
      resolve({
        server,
        stats,
        injections,
        url: `http://127.0.0.1:${listen}`,
        targetHub,
        label,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

if (process.argv[1]?.endsWith('fake-bridge.mjs')) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const listen = Number(opt('--listen', 8791));
  const to = opt('--to', 'http://127.0.0.1:8788');
  const bridge = await startFakeBridge({ listen, targetHub: to, label: String(listen) });
  console.log(`[fake-bridge] ${bridge.url} -> ${to} (512B cap enforced)`);
}
