// Local dev server, no dependencies: `node server.js` then open http://localhost:3000
// Vercel also runs this file as the site's entrypoint (see the build log line "Using server.js as the root entrypoint").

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
const { default: documents } = await import("./api/documents.js");
const { default: pipeline } = await import("./api/pipeline.js");
const { default: updates } = await import("./api/updates.js");
const PORT = Number(process.env.PORT) || 3000;

// Live mode (DATABASE_URL set): staff login, the database and the scheduled agents. See
// lib/live.js. Without DATABASE_URL none of this loads and the demo runs exactly as before.
const live = process.env.DATABASE_URL ? await import("./lib/live.js") : null;
const livePages = {
  login: () => fs.readFileSync(path.join(root, "login.html"), "utf8"),
  firm: () => fs.readFileSync(path.join(root, "firm.html"), "utf8"),
  index: () => fs.readFileSync(path.join(root, "index.html"), "utf8"),
  embed: () => fs.readFileSync(path.join(root, "embed.html"), "utf8"),
};

// On a long-running server (not Vercel) the agents' schedule runs here, once a minute. On
// Vercel, Vercel Cron calls /api/cron instead (vercel.json).
if (live && !process.env.VERCEL && process.env.SCHEDULER !== "off") {
  const { runDue } = await import("./lib/scheduler.js");
  const tick = () => runDue().catch((err) => console.error("Scheduler:", err));
  setTimeout(tick, 5_000);
  setInterval(tick, 60_000).unref();
}

export const server = http
  .createServer(async (req, res) => {
    if (live) {
      try {
        if (await live.handle(req, res, { readFile: (name) => livePages[name]() })) return;
      } catch (err) {
        console.error("Live mode:", err);
        if (!res.headersSent) { res.statusCode = 500; res.setHeader("Content-Type", "application/json"); }
        return res.end(JSON.stringify({ error: "Sorry, something went wrong." }));
      }
    }
    if (req.url === "/api/triage") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      req.body = raw;
      return triage(req, res);
    }
    if (req.url === "/api/documents") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      req.body = raw;
      return documents(req, res);
    }
    if (req.url === "/api/updates") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      req.body = raw;
      return updates(req, res);
    }
    if (req.url === "/api/pipeline") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      req.body = raw;
      return pipeline(req, res);
    }
    // The pages and script the site serves. Each path is written out in full on purpose:
    // Vercel runs this file as the site's entrypoint and only bundles files it can see
    // being read by name. A lookup like path.join(root, someVariable) leaves them out and
    // every page then fails on Vercel while working locally.
    const url = req.url.split("?")[0];
    const pages = {
      "/embed": () => [fs.readFileSync(path.join(root, "embed.html")), "text/html"],
      "/embed.html": () => [fs.readFileSync(path.join(root, "embed.html")), "text/html"],
      "/embed.js": () => [fs.readFileSync(path.join(root, "embed.js")), "text/javascript"],
      "/": () => [fs.readFileSync(path.join(root, "index.html")), "text/html"],
      "/index.html": () => [fs.readFileSync(path.join(root, "index.html")), "text/html"],
      "/firm": () => [fs.readFileSync(path.join(root, "firm.html")), "text/html"],
      "/firm.html": () => [fs.readFileSync(path.join(root, "firm.html")), "text/html"],
      "/phone": () => [fs.readFileSync(path.join(root, "phone.html")), "text/html"],
      "/phone.html": () => [fs.readFileSync(path.join(root, "phone.html")), "text/html"],
      "/firm-shared.js": () => [fs.readFileSync(path.join(root, "firm-shared.js")), "text/javascript"],
      "/firm-approvals.js": () => [fs.readFileSync(path.join(root, "firm-approvals.js")), "text/javascript"],
      "/firm-documents.js": () => [fs.readFileSync(path.join(root, "firm-documents.js")), "text/javascript"],
      "/firm-pipeline.js": () => [fs.readFileSync(path.join(root, "firm-pipeline.js")), "text/javascript"],
      "/firm-updates.js": () => [fs.readFileSync(path.join(root, "firm-updates.js")), "text/javascript"],
    };
    if (pages[url]) {
      try {
        const [body, type] = pages[url]();
        res.setHeader("Content-Type", `${type}; charset=utf-8`);
        if (url === "/embed.js") res.setHeader("Access-Control-Allow-Origin", "*");
        return res.end(body);
      } catch (err) {
        console.error(`Could not read the file for ${url}:`, err.message);
        res.statusCode = 500;
        return res.end("Sorry, this page couldn't be loaded.");
      }
    }
    res.statusCode = 404;
    res.end("Not found");
  });

// Vercel imports this file and starts the server itself: it needs the server as the default
// export ("The default export must be a function or server"), and a server that is already
// listening crashes it (ERR_SERVER_ALREADY_LISTEN). So only listen here when this file is run
// directly, as in `node server.js`.
export default server;

const runDirectly = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly && !process.env.VERCEL) {
  server.listen(PORT, () => {
    const mode = process.env.ANTHROPIC_API_KEY ? "live AI" : "DEMO MODE (no API key)";
    console.log(`Intake ${live ? "LIVE (database, staff login)" : "demo"} running at http://localhost:${PORT}  [${mode}]`);
  });
}
