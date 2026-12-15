// Layout probe for template tests: serves each prepared template copy over a local HTTP server, opens it in the
// headless Chrome that HyperFrames installed, waits for the composition to publish its layout and prints one JSON
// array (one entry per folder, in order). One browser for all folders. No network beyond 127.0.0.1.
// Usage: SF_PUPPETEER=<.../node_modules/puppeteer-core> SF_CHROME=<chrome-headless-shell> \
//        node tests/template_layout.mjs <copy dir> [<copy dir> ...]
// Reads window.__sfLayout (end-card, lower-third) or window.__magicSchool (magic-school).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dirs = process.argv.slice(2).map((d) => path.resolve(d));
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".ttf": "font/ttf",
  ".otf": "font/otf", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg" };
let current = dirs[0];
const server = http.createServer((req, res) => {
  const p = path.resolve(current, "." + decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!p.startsWith(current) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { default: puppeteer } = await import(pathToFileURL(path.join(process.env.SF_PUPPETEER, "lib/puppeteer/puppeteer-core.js")).href);
const browser = await puppeteer.launch({ executablePath: process.env.SF_CHROME, headless: true, args: ["--no-sandbox"] });
const out = [];
try {
  for (const dir of dirs) {
    current = dir;
    const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
    const m = html.match(/data-width="(\d+)" data-height="(\d+)"/);
    const page = await browser.newPage();
    await page.setViewport({ width: Number(m[1]), height: Number(m[2]) });
    await page.goto(`http://127.0.0.1:${server.address().port}/index.html?d=${out.length}`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__sfLayout || window.__magicSchool, { timeout: 30000 });
    out.push(await page.evaluate(() => ({
      layout: window.__sfLayout || null,
      magic: window.__magicSchool || null,
      fonts: [...document.fonts].map((f) => ({ family: f.family, status: f.status })),
    })));
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(out));
