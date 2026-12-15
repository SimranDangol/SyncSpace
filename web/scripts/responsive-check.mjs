/**
 * Responsive screenshot/overflow check across device sizes.
 *
 * Opens the login page, workspace, editor (with branch compare), and Sync
 * Lab at desktop/tablet/phone viewports in a real Edge/Chrome, saves
 * screenshots to the temp dir, and fails if any page has horizontal
 * overflow. Creates one throwaway branch per viewport and deletes it after.
 *
 * Run from the server folder (like load-probe) with both servers up:
 *   cd server && WEB_URL=http://localhost:3000 API_URL=http://localhost:1234 \
 *     pnpm exec tsx ../web/scripts/responsive-check.mjs
 * Env (WEB_URL and API_URL required): BROWSER_PATH (optional).
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { prisma } from "../../server/src/lib/prisma.ts";

const WEB_URL = process.env.WEB_URL?.trim().replace(/\/+$/, "") ?? "";
if (!WEB_URL) throw new Error("Set WEB_URL before running this check.");
const API_URL = process.env.API_URL?.trim().replace(/\/+$/, "") ?? "";
if (!API_URL) throw new Error("Set API_URL before running this check.");

const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH?.trim(),
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const executablePath = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
assert.ok(executablePath, "No Edge/Chrome installation found (set BROWSER_PATH)");

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "phone", width: 390, height: 844 },
];
const branchBaseName = `Responsive check ${Date.now()}`.slice(0, 70);
const createdBranches = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function overflow(page) {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    overflows: document.documentElement.scrollWidth > window.innerWidth + 1,
  }));
}

async function shoot(page, viewportName, label) {
  const { overflows, innerWidth, scrollWidth } = await overflow(page);
  const file = path.join(os.tmpdir(), `syncspace-${viewportName}-${label}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(`[responsive] ${viewportName} ${label}: ${innerWidth}px scrollWidth=${scrollWidth} ${overflows ? "OVERFLOW!" : "ok"} -> ${file}`);
  return !overflows;
}

let browser = null;
let allOk = true;
try {
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  for (const viewport of VIEWPORTS) {
    const page = await browser.newPage();
    await page.setViewport({ width: viewport.width, height: viewport.height });
    await page.goto(WEB_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.waitForSelector(".role-row", { timeout: 60_000 });
    allOk = (await shoot(page, viewport.name, "login")) && allOk;

    await page.waitForFunction(
      () => {
        const row = [...document.querySelectorAll(".role-row")].find((el) =>
          el.textContent?.includes("Bo, editor"),
        );
        const button = row?.querySelector("button.role-signin");
        return Boolean(button && !button.disabled);
      },
      { timeout: 60_000 },
    );
    await page.evaluate(() => {
      const row = [...document.querySelectorAll(".role-row")].find((el) =>
        el.textContent?.includes("Bo, editor"),
      );
      row?.querySelector("button.role-signin")?.click();
    });
    await page.waitForFunction(
      () => [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Editor"),
      { timeout: 60_000 },
    );
    await page.waitForFunction(
      () =>
        !document.body.textContent?.includes("Loading your documents") &&
        !document.body.textContent?.includes("Loading members"),
      { timeout: 60_000 },
    );
    allOk = (await shoot(page, viewport.name, "workspace")) && allOk;

    await page.evaluate(() => {
      [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Editor")?.click();
    });
    await page.waitForFunction(() => Boolean(document.querySelector('.ProseMirror[contenteditable="true"]')), {
      timeout: 60_000,
    });
    allOk = (await shoot(page, viewport.name, "editor")) && allOk;

    await page.evaluate(() => {
      [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Branches")?.click();
    });
    await page.waitForSelector("#branch-name", { timeout: 30_000 });
    const branchName = `${branchBaseName} ${viewport.name}`.slice(0, 80);
    await page.type("#branch-name", branchName);
    await page.waitForFunction(
      () => {
        const button = document.querySelector(".branch-create-row button[type='submit']");
        return Boolean(button && !button.disabled);
      },
      { timeout: 60_000 },
    );
    await page.evaluate(() => {
      document.querySelector(".branch-create-row button[type='submit']")?.click();
    });
    await page.waitForSelector(".branch-compare .ProseMirror[contenteditable=\"true\"]", { timeout: 60_000 });
    createdBranches.push(branchName);
    await sleep(800);
    await page.evaluate(() => {
      document.querySelector(".branch-compare")?.scrollIntoView({ block: "start" });
    });
    await sleep(400);
    allOk = (await shoot(page, viewport.name, "branch-compare")) && allOk;

    await page.evaluate(() => {
      [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Sync Lab")?.click();
    });
    await page.waitForSelector("#sync-lab", { timeout: 30_000 });
    await sleep(500);
    allOk = (await shoot(page, viewport.name, "synclab")) && allOk;

    await page.close();
  }

  console.log(allOk ? "[responsive] PASS (no horizontal overflow)" : "[responsive] FAIL (overflow found)");
  if (!allOk) process.exitCode = 1;
} finally {
  for (const name of createdBranches) {
    const branch = await prisma.documentBranch
      .findFirst({ where: { documentId: "syncspace-demo", name } })
      .catch(() => null);
    if (branch) {
      await prisma.collaborativeDocument.deleteMany({ where: { documentName: branch.documentName } });
      await prisma.auditLog.deleteMany({ where: { documentId: branch.documentName } });
      await prisma.documentBranch.delete({ where: { id: branch.id } });
      await prisma.auditLog.deleteMany({
        where: { documentId: "syncspace-demo", description: { contains: name } },
      });
    }
  }
  await prisma.$disconnect().catch(() => undefined);
  await browser?.close().catch(() => undefined);
}
