// Every API file's handler goes through this. In the demo (no DATABASE_URL) it does nothing.
// In live mode it sends the request through lib/live.js first (login, the database, the
// real clock), which then calls the API's own handler with the checked request.
//
// This matters on Vercel: each file in api/ is deployed as its own function and Vercel can
// route /api/... straight to it without going through server.js, so the checks have to live
// with the handler, not only in server.js.
export function withLive(inner) {
  return async function handler(req, res) {
    if (!process.env.DATABASE_URL || req.liveChecked) return inner(req, res);
    const live = await import("./live.js");
    try {
      if (await live.handle(req, res)) return;
    } catch (err) {
      console.error("Live mode:", err);
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ error: "Sorry, something went wrong." }));
    }
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ error: "Not found" }));
  };
}
