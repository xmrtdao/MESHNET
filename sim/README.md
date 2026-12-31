# Simulator & field-test harness

Routing claims get measured here before they get believed.

- `airtime.mjs` — duty-cycle firewall simulation (token budget per region,
  priority-ordered queue, oversize rejection). Run: `node sim/airtime.mjs`.
- **Partition tests** (planned): two hubs, kill the link mid-sync, assert
  no loss/duplication beyond TTL, receipts reconcile on heal.
- **Field harness** (planned): scripted walk-tests logging RSSI/SNR per
  geohash cell, battery draw per relayed envelope, and delivery latency —
  results feed `backbone/regions.json` profiles and the coverage coach.
