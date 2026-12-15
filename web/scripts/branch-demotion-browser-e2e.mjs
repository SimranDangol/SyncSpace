/**
 * Real-browser check of branch-editor offline demotion recovery.
 *
 * Drives the actual React UI in an installed Edge/Chrome (no browser is
 * downloaded): demo sign-in as Bo (editor) -> open Project notes -> create
 * a branch -> take the browser offline (CDP) -> type in the branch ->
 * owner demotes Bo to viewer via the API -> back online -> the branch
 * editor must save a private copy, show the notice + download button, and
 * reload read-only. The downloaded blob content and a screenshot are
 * asserted/captured. Bo's role and the test branch are cleaned up after.
 *
 * Run from the server folder (like load-probe) with both servers up:
 *   cd server && WEB_URL=http://localhost:3000 API_URL=http://localhost:1234 \
 *     pnpm exec tsx ../web/scripts/branch-demotion-browser-e2e.mjs
 * Env (WEB_URL and API_URL required): BROWSER_PATH (optional), E2E_SCREENSHOT_PATH.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { prisma } from "../../server/src/lib/prisma.ts";

const WEB_URL = process.env.WEB_URL?.trim().replace(/\/+$/, "");
if (!WEB_URL) throw new Error("Set WEB_URL before running this e2e script.");
const API_URL = process.env.API_URL?.trim().replace(/\/+$/, "");
if (!API_URL) throw new Error("Set API_URL before running this e2e script.");
const BO_ID = "00000000-0000-4000-8000-000000000002";
const DEMO_DOC_ID = "syncspace-demo";
const DRAFT = "BROWSER-E2E-OFFLINE-DRAFT";
const branchName = `E2E demotion ${Date.now()}`.slice(0, 80);
const screenshotPath =
  process.env.E2E_SCREENSHOT_PATH?.trim() ||
  path.join(os.tmpdir(), "syncspace-branch-demotion-e2e.png");
const startedAt = new Date();

const BROWSER_CANDIDATES = [
  process.env.BROWSER_PATH?.trim(),
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const executablePath = BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
assert.ok(executablePath, "No Edge/Chrome installation found (set BROWSER_PATH)");

async function ownerToken() {
  const response = await fetch(`${API_URL}/auth/demo-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "owner" }),
  });
  assert.equal(response.status, 200, `owner demo-login status ${response.status}`);
  const body = await response.json();
  assert.ok(body.token, "owner token returned");
  return body.token;
}

async function setBoRole(role) {
  const token = await ownerToken();
  const response = await fetch(`${API_URL}/documents/${DEMO_DOC_ID}/members/${BO_ID}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ role }),
  });
  assert.equal(response.status, 200, `PATCH Bo -> ${role} status ${response.status}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let browser = null;
let demoted = false;
try {
  browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--window-size=1400,900"],
    defaultViewport: { width: 1400, height: 900 },
  });
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error("[pageerror]", error.message));
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.includes("Could not finish") || text.includes("branch")) {
      console.error(`[page:${msg.type()}] ${text.slice(0, 300)}`);
    }
  });

  console.log(`[e2e] browser: ${executablePath}`);
  await page.goto(WEB_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });

  // Demo sign-in as Bo (editor), through the rendered role card.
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
  console.log("[e2e] signed in as Bo (editor)");

  // Workspace -> open Project notes in the editor.
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Editor"),
    { timeout: 60_000 },
  );
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Editor")
      ?.click();
  });
  await page.waitForFunction(() => Boolean(document.querySelector('.ProseMirror[contenteditable="true"]')), {
    timeout: 60_000,
  });
  console.log("[e2e] main editor open and editable");

  // Branches panel -> create the test branch (auto-opens the compare view).
  await page.evaluate(() => {
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.trim() === "Branches")
      ?.click();
  });
  await page.waitForSelector("#branch-name", { timeout: 30_000 });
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
  await page.waitForSelector(".branch-compare .ProseMirror[contenteditable=\"true\"]", {
    timeout: 60_000,
  });
  console.log(`[e2e] branch "${branchName}" created and editable`);

  // Go offline at the browser level, then type the refused draft locally.
  const cdp = await page.createCDPSession();
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await page.waitForFunction(() => navigator.onLine === false, { timeout: 15_000 });
  await page.click(".branch-compare .ProseMirror");
  await page.keyboard.down("Control");
  await page.keyboard.press("End");
  await page.keyboard.up("Control");
  await page.keyboard.type(` ${DRAFT}`, { delay: 15 });
  await page.waitForFunction(
    (draft) => document.querySelector(".branch-compare .ProseMirror")?.textContent?.includes(draft),
    { timeout: 30_000 },
    DRAFT,
  );
  await sleep(1500);
  console.log("[e2e] offline draft typed in branch editor");

  // Owner demotes Bo while Bo is offline.
  await setBoRole("VIEWER");
  demoted = true;
  console.log("[e2e] Bo demoted to viewer via PATCH");

  // Back online: reconnect is read-only, so recovery must trigger in the UI.
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  try {
    await page.waitForFunction(
      () => document.querySelector(".branch-compare")?.textContent?.includes("saved as a private copy"),
      { timeout: 60_000 },
    );
  } catch (error) {
    const dump = await page
      .evaluate(async () => {
        const notice = document.querySelector(".branch-compare .recovery-message")?.textContent;
        const debug = window.__branchDebug ?? [];
        let dbs = "(indexedDB.databases unavailable)";
        try {
          dbs = (await indexedDB.databases()).map((db) => db.name).join(", ");
        } catch {
          // Keep the fallback label.
        }
        return `notice=${notice ?? "(none)"} | idbs=${dbs} | debug=[${debug.slice(-40).join(" ; ")}]`;
      })
      .catch(() => "(dump failed)");
    await page
      .screenshot({ path: screenshotPath.replace(/\.png$/i, "-FAIL.png") })
      .catch(() => undefined);
    throw new Error(`Recovery notice never appeared. Diagnostics: ${dump}`, { cause: error });
  }
  console.log("[e2e] recovery notice visible in branch editor");

  // Capture the download blob through the real button click.
  await page.evaluate(() => {
    window.__e2eBlobs = [];
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      window.__e2eBlobs.push(blob);
      return original(blob);
    };
  });
  await page.evaluate(() => {
    const scope = document.querySelector(".branch-compare");
    [...(scope?.querySelectorAll("button") ?? [])]
      .find((b) => b.textContent?.trim() === "Download private copy")
      ?.click();
  });
  const downloadText = await page.evaluate(async () => {
    const blob = window.__e2eBlobs?.[0];
    return blob ? await blob.text() : "";
  });
  assert.ok(
    downloadText.includes(DRAFT),
    `downloaded private copy should contain the refused draft, got: ${downloadText.slice(0, 200)}`,
  );
  console.log("[e2e] downloaded private copy contains the refused draft");

  await page.waitForFunction(
    () => (document.querySelector(".branch-compare .ProseMirror")?.textContent?.length ?? 0) > 20,
    { timeout: 30_000 },
  );
  const reloadedText =
    (await page.evaluate(() => document.querySelector(".branch-compare .ProseMirror")?.textContent)) ??
    "";
  assert.ok(reloadedText.length > 20, "branch editor reloaded with server content after recovery");
  assert.ok(!reloadedText.includes(DRAFT), "refused draft is absent from the reloaded branch");
  console.log("[e2e] branch editor reloaded with server content after recovery");

  await page.evaluate(() => {
    document.querySelector(".branch-compare .recovery-message")?.scrollIntoView({ block: "center" });
  });
  await sleep(400);
  await page.screenshot({ path: screenshotPath });
  console.log(`[e2e] screenshot: ${screenshotPath}`);
  console.log("[e2e] PASS");
} finally {
  if (demoted) {
    await setBoRole("EDITOR").catch((error) =>
      console.error("[e2e] WARNING could not restore Bo to editor:", error.message),
    );
  }
  const branch = await prisma.documentBranch
    .findFirst({ where: { documentId: DEMO_DOC_ID, name: branchName } })
    .catch(() => null);
  if (branch) {
    await prisma.collaborativeDocument.deleteMany({ where: { documentName: branch.documentName } });
    await prisma.auditLog.deleteMany({ where: { documentId: branch.documentName } });
    await prisma.documentBranch.delete({ where: { id: branch.id } });
  }
  await prisma.auditLog.deleteMany({
    where: { documentId: DEMO_DOC_ID, description: { contains: branchName } },
  });
  await prisma.auditLog.deleteMany({
    where: { documentId: DEMO_DOC_ID, event: "document_edited", userId: BO_ID, createdAt: { gte: startedAt } },
  });
  await prisma.$disconnect().catch(() => undefined);
  await browser?.close().catch(() => undefined);
}
