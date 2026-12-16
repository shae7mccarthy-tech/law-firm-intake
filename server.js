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
const { default: inboundEmail } = await import("./api/inbound-email.js");
const LIVE = process.env.LIVE_MODE === "1";
const PORT = Number(process.env.PORT) || 3000;

http
  .createServer(async (req, res) => {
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
    // The provider's webhook URL carries ?token=..., so match on the path only.
    if (req.url.split("?")[0] === "/api/inbound-email") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      req.body = raw;
      return inboundEmail(req, res);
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
    // Live mode (a real firm): the site is just the enquiry form. The demo pages, with their
    // simulated diary and staff view, aren't served.
    const pages = LIVE ? {
      "/": () => [fs.readFileSync(path.join(root, "embed.html")), "text/html"],
      "/embed": () => [fs.readFileSync(path.join(root, "embed.html")), "text/html"],
      "/embed.html": () => [fs.readFileSync(path.join(root, "embed.html")), "text/html"],
      "/embed.js": () => [fs.readFileSync(path.join(root, "embed.js")), "text/javascript"],
    } : {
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
      "/firm-documents.js": () => [fs.readFileSync(path.join(root, "firm-documents.js")), "text/javascript"],
      "/firm-pipeline.js": () => [fs.readFileSync(path.join(root, "firm-pipeline.js")), "text/javascript"],
      "/firm-updates.js": () => [fs.readFileSync(path.join(root, "firm-updates.js")), "text/javascript"],
    };
    if (pages[url]) {
      try {
        const [body, type] = pages[url]();
        res.setHeader("Content-Type", `${type}; charset=utf-8`);
        // Which websites may show the enquiry form in a frame: EMBED_ALLOWED_ORIGINS,
        // space-separated (e.g. "https://www.harbourandco.co.uk"). Unset: any site.
        const allowed = (process.env.EMBED_ALLOWED_ORIGINS || "").trim();
        if (allowed && (url === "/embed" || url === "/embed.html" || (LIVE && url === "/"))) {
          res.setHeader("Content-Security-Policy", `frame-ancestors 'self' ${allowed}`);
        }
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
  })
  .listen(PORT, () => {
    const mode = (process.env.ANTHROPIC_API_KEY ? "live AI" : "DEMO MODE (no API key)") + (LIVE ? ", LIVE MODE (real firm)" : "");
    console.log(`Intake demo running at http://localhost:${PORT}  [${mode}]`);
  });
