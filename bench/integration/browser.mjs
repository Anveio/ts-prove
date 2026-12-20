// Executed by Node for the explicitly requested browser experiment.
// Route every request to the local, pinned files, including QUnit itself.
import { resolve, extname, sep } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync, existsSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
const [root, library, executablePath] = process.argv.slice(2);
const { chromium } = await import(
  pathToFileURL(resolve(library, "node_modules/playwright-core/index.mjs")).href
);
const browser = await chromium.launch({ headless: true, chromiumSandbox: true, executablePath });
const requests = [],
  problems = [];
try {
  const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1080, height: 760 } });
  const page = await ctx.newPage();
  const start = "https://local.test/";
  const qunit = "https://cdn.jsdelivr.net/npm/qunit@2.25.0/qunit/";
  const mime = {
    ".jpg": "image/jpeg",
    ".js": "application/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".json": "application/json",
  };
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.href === start + "files/favicon.ico") return route.fulfill({ status: 204 });
    let path;
    if (url.href.startsWith(start)) {
      const file = decodeURIComponent(url.pathname.slice(1));
      if (
        /^(src\/|test\/unit\/|examples\/textures\/uv_grid_opengl\.jpg$)/.test(file) &&
        !file.split("/").includes("..")
      )
        path = resolve(root, file);
    } else if (url.href === qunit + "qunit.css" || url.href === qunit + "qunit.min.js") {
      path = resolve(root, "node_modules/qunit/qunit", url.href.endsWith(".css") ? "qunit.css" : "qunit.js");
    }
    if (!path?.startsWith(root + sep) || !existsSync(path) || !statSync(path).isFile()) {
      problems.push("missing " + url.href);
      return route.abort();
    }
    const body = readFileSync(path);
    requests.push([url.pathname, createHash("sha256").update(body).digest("hex")]);
    return route.fulfill({ status: 200, body, contentType: mime[extname(path)] || "text/plain" });
  });
  await page.addInitScript(() => {
    document.addEventListener(
      "load",
      (event) => {
        const el = event.target;
        if (el instanceof HTMLScriptElement && el.src.includes("qunit.min.js")) {
          window.caseLog = [];
          window.QUnit.on("testEnd", (e) => window.caseLog.push([JSON.stringify(e.fullName), e.status]));
        }
      },
      true,
    );
  });
  page.on("pageerror", (e) => problems.push("error " + e.message.slice(0, 200)));
  page.on("console", (e) => {
    if (e.type() === "error") problems.push("console " + e.text().slice(0, 200));
  });
  await page.goto(start + "test/unit/UnitTests.html", { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => !!window._QUnitStats, null, { timeout: 180000 });
  const [stats, rows] = await page.evaluate(() => [window._QUnitStats, window.caseLog]);
  assert.deepEqual(problems, []);
  assert.equal(rows.length, stats.total);
  assert.ok(rows.length > 0);
  assert.equal(rows.filter(([, v]) => v === "passed").length, stats.passed);
  console.log(JSON.stringify({ version: browser.version(), rows, requests }));
} finally {
  await browser.close();
}
