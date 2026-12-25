import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const WEB_URL = process.env.WEB_URL?.trim().replace(/\/+$/, "") || "http://localhost:3000";
const candidates = [
  process.env.BROWSER_PATH?.trim(),
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const executablePath = candidates.find((candidate) => existsSync(candidate));
assert.ok(executablePath, "No Chrome/Edge executable found");

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  for (const viewport of [
    { width: 320, height: 700 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(WEB_URL, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForSelector(".home-page", { timeout: 30_000 }).catch(() => undefined);

    const landing = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      header: Boolean(document.querySelector(".home-header")),
      hero: Boolean(document.querySelector(".home-hero-grid")),
    }));
    assert.ok(landing.header && landing.hero, `${viewport.width}px landing structure missing`);
    assert.ok(
      landing.documentWidth <= viewport.width + 1 && landing.bodyWidth <= viewport.width + 1,
      `${viewport.width}px landing overflows (${landing.documentWidth}/${landing.bodyWidth}px)`,
    );

    await page.evaluate(() => {
      [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Sign up")?.click();
    });
    await page.waitForSelector(".auth-card", { timeout: 30_000 });
    const auth = await page.evaluate(() => ({
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      card: Boolean(document.querySelector(".auth-card")),
      header: Boolean(document.querySelector(".auth-header")),
    }));
    assert.ok(auth.card, `${viewport.width}px auth card missing`);
    assert.ok(
      auth.documentWidth <= viewport.width + 1 && auth.bodyWidth <= viewport.width + 1,
      `${viewport.width}px auth overflows (${auth.documentWidth}/${auth.bodyWidth}px)`,
    );
    console.log(`[responsive] ${viewport.width}x${viewport.height} landing/auth OK`);
  }
} finally {
  await browser.close();
}
