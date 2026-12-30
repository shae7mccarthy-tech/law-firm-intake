// Vercel imports server.js and starts the server itself, so the default export must be a server
// that isn't listening yet. Otherwise every page returns a 500, while `node server.js` still works.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";

test("server.js default-exports a server that serves the pages", async () => {
  delete process.env.DATABASE_URL;
  const mod = await import("../server.js");
  assert.ok(mod.default instanceof http.Server);
  assert.equal(mod.default.listening, false, "Vercel calls listen() itself");
  mod.default.listen(0);
  await once(mod.default, "listening");
  const { port } = mod.default.address();
  try {
    for (const page of ["/", "/firm.html", "/phone.html"]) {
      const res = await fetch(`http://127.0.0.1:${port}${page}`);
      assert.equal(res.status, 200, page);
      await res.text();
    }
  } finally {
    mod.default.closeAllConnections();
    mod.default.close();
  }
});
