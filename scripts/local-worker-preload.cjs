// Local macOS-sandbox preload for the Node workers (run with Node 20: NODE_OPTIONS="--require scripts/local-worker-preload.cjs").
const dns = require("dns");
const origLookup = dns.lookup;
const HOSTS = {
  "elhjkywdlhghqlioomzt.supabase.co": ["172.64.149.246", "104.18.38.10"],
};
dns.lookup = function patchedLookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  if (typeof options === "number") options = { family: options };
  const addrs = HOSTS[hostname];
  if (!addrs) return origLookup.call(dns, hostname, options, callback);
  const family = options && options.family;
  const list = family
    ? addrs.filter((ip) => (family === 4 ? ip.includes(".") : ip.includes(":")))
    : addrs;
  if (options && options.all)
    process.nextTick(
      callback,
      null,
      list.map((address) => ({ address, family: 4 })),
    );
  else process.nextTick(callback, null, list[0], 4);
};
// @supabase/realtime-js only checks that a WebSocket constructor exists when creating a client.
// Workers never open realtime channels; a stub is enough on Node 20 (Node 22+ has a native global).
if (typeof globalThis.WebSocket === "undefined") {
  globalThis.WebSocket = class LocalWorkerWebSocket {
    constructor() {
      throw new Error("Realtime WebSocket is not available in this local worker.");
    }
  };
}
console.error("[worker-preload] Supabase DNS override active");
