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
    const mode = process.env.ANTHROPIC_API_KEY ? "live AI" : "DEMO MODE (no API key)";
    console.log(`Intake demo running at http://localhost:${PORT}  [${mode}]`);
  });
