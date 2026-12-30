// Vercel runs server.js as the site's entrypoint and only starts it if the default export is a
// function or a server. Without one every page returns a 500, while `node server.js` still works.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";

test("server.js default-exports a server that serves the pages", async () => {
  delete process.env.DATABASE_URL;
  process.env.PORT = "39517";
  const mod = await import("../server.js");
  assert.ok(mod.default instanceof http.Server);
  if (!mod.default.listening) await once(mod.default, "listening");
  try {
    for (const page of ["/", "/firm.html", "/phone.html"]) {
      const res = await fetch(`http://127.0.0.1:39517${page}`);
      assert.equal(res.status, 200, page);
      await res.text();
    }
  } finally {
    mod.default.closeAllConnections();
    mod.default.close();
  }
});
