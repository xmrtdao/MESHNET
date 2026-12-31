#!/usr/bin/env python3
"""
meshtastic_bridge.py — MESHNET <-> Meshtastic bridge (PRIVATE_APP adapter).

Why Python: the maintained Meshtastic client library (serial/BLE/TCP radio
management, protobuf framing, mesh routing) is the Python `meshtastic`
package. The Node hub speaks plain HTTP/JSON to this bridge, so the radio
stack stays in the ecosystem that maintains it and the hub stays zero-dep.

Role of this bridge:
  * Owns ONE Meshtastic node (USB serial, or TCP to a node's Wi-Fi API).
  * TX: receives frames from the hub (POST /send), sends each as a
    Meshtastic Data packet on the MESHNET portnum (default PRIVATE_APP=256).
  * RX: subscribes to the node's packet stream, filters to our portnum,
    forwards raw frame bytes to the hub (POST /api/backbone/rx). The hub
    reassembles + verifies signatures — this bridge does NO crypto.

Setup (one-time):
  pip install meshtastic
  # verify your node is seen:
  meshtastic --info
  # set region + preset to match backbone/regions.json, e.g.:
  meshtastic --set lora.region US --set lora.modem_preset LONG_FAST

Run:
  python3 backbone/meshtastic_bridge.py [--device /dev/ttyUSB0] [--portnum 256]
                                         [--hub http://127.0.0.1:8787]
                                         [--listen 8790] [--dest !1a2b3c4d]

Portnum: 256 = PRIVATE_APP (dev). For production, register a portnum in
64..127 via PR to meshtastic/protobufs portnums.proto, or keep a private
256..511 value per deployment. Both ends MUST use the same portnum + channel.

Channel: use a dedicated Meshtastic channel (e.g. "MESHNET") with a shared
PSK so MESHNET frames don't collide with public text traffic. Configure in
the Meshtastic app: Channels -> add -> name MESHNET, role SECONDARY (or
PRIMARY if this node is MESHNET-only), generate/set PSK on both nodes.
"""

import argparse
import base64
import json
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    import meshtastic
    import meshtastic.serial_interface
    from meshtastic.protobuf import portnums_pb2
except ImportError as e:  # pragma: no cover - environment dependent
    raise SystemExit(
        "Missing 'meshtastic' package. Install with: pip install meshtastic"
    ) from e

HUB = "http://127.0.0.1:8787"
PORTNUM = 256  # PRIVATE_APP; override with --portnum
DEST = None    # Meshtastic node id e.g. "!1a2b3c4d", or None = broadcast
iface = None
stats = {"tx_frames": 0, "rx_frames": 0, "rx_forwarded": 0, "errors": 0}


def hub_post(path: str, payload: dict) -> bool:
    try:
        req = urllib.request.Request(
            HUB + path,
            data=json.dumps(payload).encode(),
            headers={"content-type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status == 200
    except Exception as e:
        stats["errors"] += 1
        print(f"[bridge] hub POST {path} failed: {e}", flush=True)
        return False


def on_receive(packet, interface=None):
    """Called by meshtastic lib for every packet. Filter to our portnum."""
    try:
        decoded = packet.get("decoded") or {}
        portnum = decoded.get("portnum")
        # meshtastic lib may give int or enum name depending on version
        if isinstance(portnum, str):
            portnum_val = portnums_pb2.PortNum.Value(portnum)
        else:
            portnum_val = portnum
        if portnum_val != PORTNUM:
            return
        payload = decoded.get("payload") or b""
        if isinstance(payload, str):
            payload = payload.encode()
        stats["rx_frames"] += 1
        frm = (packet.get("from") or "") if isinstance(packet.get("from"), str) else str(packet.get("from", ""))
        ok = hub_post("/api/backbone/rx", {
            "frame_b64": base64.b64encode(payload).decode(),
            "from_node": frm,
            "rx_snr": packet.get("rxSnr"),
            "rx_rssi": packet.get("rxRssi"),
        })
        if ok:
            stats["rx_forwarded"] += 1
    except Exception as e:
        stats["errors"] += 1
        print(f"[bridge] rx handler error: {e}", flush=True)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):  # keep console quiet-ish
        pass

    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self._json(200, {"ok": True, "portnum": PORTNUM, "dest": DEST, "stats": stats})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw or b"{}")
        except Exception:
            return self._json(400, {"error": "bad json"})
        if self.path == "/send":
            frame = base64.b64decode(body.get("frame_b64", ""))
            if not frame or len(frame) > 512:
                return self._json(400, {"error": "frame must be 1..512 bytes"})
            dest = body.get("dest") or DEST
            try:
                iface.sendData(
                    frame,
                    destinationId=dest,      # None -> broadcast
                    portNum=PORTNUM,
                    wantAck=False,           # MESHNET has its own receipts; radio ACKs waste airtime
                    wantResponse=False,
                )
                stats["tx_frames"] += 1
                return self._json(200, {"ok": True, "bytes": len(frame)})
            except Exception as e:
                stats["errors"] += 1
                return self._json(500, {"error": str(e)})
        if self.path == "/health":
            return self._json(200, {"ok": True, "portnum": PORTNUM, "stats": stats})
        return self._json(404, {"error": "not found"})


def main():
    global HUB, PORTNUM, DEST, iface
    ap = argparse.ArgumentParser(description="MESHNET Meshtastic bridge")
    ap.add_argument("--device", default="/dev/ttyUSB0", help="Serial device (or use --host for TCP)")
    ap.add_argument("--host", default=None, help="Node IP for TCP connection (mutually exclusive with --device)")
    ap.add_argument("--portnum", type=int, default=256, help="PRIVATE_APP portnum (256 dev; 64-127 registered; 256-511 private)")
    ap.add_argument("--hub", default=HUB)
    ap.add_argument("--listen", type=int, default=8790)
    ap.add_argument("--dest", default=None, help="Destination node id !xxxxxxxx (default broadcast)")
    args = ap.parse_args()
    HUB, PORTNUM, DEST = args.hub, args.portnum, args.dest

    print(f"[bridge] connecting to Meshtastic node ({args.host or args.device}) portnum={PORTNUM} ...", flush=True)
    if args.host:
        iface = meshtastic.tcp_interface.TCPInterface(hostname=args.host, debugOut=False)
    else:
        iface = meshtastic.serial_interface.SerialInterface(devPath=args.device, debugOut=False)
    iface.localNode.setReceiver(on_receive) if hasattr(iface.localNode, "setReceiver") else None
    # Modern lib: subscribe on the interface pub/sub
    try:
        from pubsub import pub
        pub.subscribe(on_receive, "meshtastic.receive")
    except Exception as e:
        print(f"[bridge] WARNING: could not subscribe to receive events: {e}", flush=True)

    server = ThreadingHTTPServer(("127.0.0.1", args.listen), Handler)
    print(f"[bridge] listening on http://127.0.0.1:{args.listen}  hub={HUB}  dest={DEST or 'broadcast'}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            iface.close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
