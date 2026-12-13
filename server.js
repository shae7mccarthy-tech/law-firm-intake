// Local dev server, no dependencies: `node server.js` then open http://localhost:3000
// On Vercel this file isn't used; Vercel serves index.html and api/triage.js directly.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

// Tiny .env loader so you don't need the dotenv package.
const envPath = path.join(root, ".env");
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const { default: triage } = await import("./api/triage.js");
const PORT = Number(process.env.PORT) || 3000;

http
  .createServer(async (req, res) => {
    if (req.url === "/api/triage") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      req.body = raw;
      return triage(req, res);
    }
    // Static files Vercel would serve. An explicit list, so nothing else in the folder is exposed.
    const url = req.url.split("?")[0];
    const files = {
      "/": ["index.html", "text/html"],
      "/index.html": ["index.html", "text/html"],
      "/firm.html": ["firm.html", "text/html"],
      "/firm": ["firm.html", "text/html"],
      "/firm-shared.js": ["firm-shared.js", "text/javascript"],
    };
    if (files[url]) {
      res.setHeader("Content-Type", `${files[url][1]}; charset=utf-8`);
      return res.end(fs.readFileSync(path.join(root, files[url][0])));
    }
    res.statusCode = 404;
    res.end("Not found");
  })
  .listen(PORT, () => {
    const mode = process.env.ANTHROPIC_API_KEY ? "live AI" : "DEMO MODE (no API key)";
    console.log(`Intake demo running at http://localhost:${PORT}  [${mode}]`);
  });
