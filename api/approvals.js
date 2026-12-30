// /api/approvals: live deployments only (see lib/live.js). In the demo there's no database, so it's not found.
import { withLive } from "../lib/live-gate.js";

export default withLive((req, res) => {
  res.statusCode = 404;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ error: "Not found" }));
});
