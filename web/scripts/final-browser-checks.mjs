import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const API = process.env.API_URL?.trim().replace(/\/+$/, "") || "http://localhost:1234";
const WEB = process.env.WEB_URL?.trim().replace(/\/+$/, "") || "http://localhost:3000";
const OUT =
  process.env.E2E_OUT_DIR?.trim() ||
  path.resolve(process.cwd(), "..", "docs", "screenshots", "final-checks");
const stamp = Date.now();
const password = "FinalCheckPassword123!";
const accounts = {
  owner: `final-${stamp}-owner@example.com`,
  collab: `final-${stamp}-collab@example.com`,
  commenter: `final-${stamp}-commenter@example.com`,
};
mkdirSync(OUT, { recursive: true });

const browserCandidates = [
  process.env.BROWSER_PATH?.trim(),
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
].filter(Boolean);
const executablePath = browserCandidates.find(existsSync);

async function api(method, route, token, body) {
  const response = await fetch(API + route, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 429) throw new Error("RATE_LIMITED");
  if (!response.ok) throw new Error(`${method} ${route} ${response.status}: ${JSON.stringify(data)}`);
  return data;
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(OUT, name), fullPage: true });
}

async function waitForMemberRole(token, documentId, displayName, role) {
  const deadline = Date.now() + 30_000;
  let actualRole = "missing";
  while (Date.now() < deadline) {
    const body = await api("GET", `/documents/${documentId}/members`, token);
    actualRole = body.members?.find((member) => member.displayName === displayName)?.role ?? "missing";
    if (actualRole === role) return;
    await sleep(500);
  }
  throw new Error(`${displayName} role remained ${actualRole}; expected ${role}`);
}

async function waitForMemberRemoval(token, documentId, displayName) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const body = await api("GET", `/documents/${documentId}/members`, token);
    if (!body.members?.some((member) => member.displayName === displayName)) return;
    await sleep(500);
  }
  throw new Error(`${displayName} is still a document member after removal`);
}

async function setup() {
  const ownerSignup = await api("POST", "/auth/signup", null, { email: accounts.owner, password, displayName: "Final Owner" });
  const collabSignup = await api("POST", "/auth/signup", null, { email: accounts.collab, password, displayName: "Final Collab" });
  const commenterSignup = await api("POST", "/auth/signup", null, { email: accounts.commenter, password, displayName: "Final Commenter" });
  const ownerToken = ownerSignup.token;
  const created = await api("POST", "/documents", ownerToken, { title: `Final checks ${stamp}` });
  const documentId = created.document.id;
  await api("PUT", `/documents/${documentId}/members`, ownerToken, { email: accounts.collab, role: "EDITOR" });
  await api("PUT", `/documents/${documentId}/members`, ownerToken, { email: accounts.commenter, role: "COMMENTER" });
  return { ownerToken, collabToken: collabSignup.token, commenterToken: commenterSignup.token, documentId, title: created.document.title };
}

async function openSession(page, token, label = "page") {
  // Seed sessionStorage before any app script runs. A goto -> setItem -> reload
  // sequence races: reloading while the first load is still fetching can abort
  // the app's /auth/me call, which makes AuthGate discard the token and land on
  // the public home page instead of the workspace.
  await page.context().addInitScript(
    (value) => sessionStorage.setItem("syncspace:access-token", value),
    token,
  );
  await page.goto(WEB, { waitUntil: "domcontentloaded", timeout: 30_000 });
  try {
    await page.waitForSelector(".documents-table", { timeout: 30_000 });
  } catch (error) {
    await screenshot(page, `open-session-${label}-BLOCKED.png`).catch(() => {});
    const state = await page
      .evaluate(() => ({
        url: location.href,
        readyState: document.readyState,
        token: sessionStorage.getItem("syncspace:access-token") ? "set" : "missing",
        bodyText: document.body?.innerText?.slice(0, 600) ?? "",
      }))
      .catch((evalError) => ({ evaluateError: String(evalError) }));
    throw new Error(`openSession(${label}) failed; state=${JSON.stringify(state)}`, { cause: error });
  }
}

async function openDocument(page, title, editable = true) {
  try {
    await page.waitForFunction(
      (name) =>
        [...document.querySelectorAll(".document-name-button")].some(
          (button) => button.textContent?.trim() === name,
        ),
      title,
      { timeout: 30_000 },
    );
  } catch (error) {
    await screenshot(page, "open-document-title-BLOCKED.png");
    throw new Error(`title ${title} not found; url=${page.url()} body=${(await page.evaluate(() => document.body.innerText)).slice(0, 700)}`, { cause: error });
  }
  await page.evaluate(
    (name) =>
      [...document.querySelectorAll(".document-name-button")]
        .find((button) => button.textContent?.trim() === name)
        ?.click(),
    title,
  );
  try {
    const selector = editable
      ? '.ProseMirror[contenteditable="true"]'
      : '.ProseMirror[contenteditable="false"]';
    await page.waitForSelector(selector, { timeout: 30_000 });
  } catch (error) {
    await screenshot(page, "open-document-BLOCKED.png");
    throw new Error(`openDocument failed for ${title}; url=${page.url()} body=${(await page.evaluate(() => document.body.innerText)).slice(0, 500)}`, { cause: error });
  }
}

async function clickText(page, text) {
  const clicked = await page.evaluate((wanted) => {
    const button = [...document.querySelectorAll("button")].find(
      (candidate) => candidate.textContent?.trim() === wanted,
    );
    if (!button) return false;
    button.click();
    return true;
  }, text);
  assert.ok(clicked, `button "${text}" was not found`);
}

let browser;
try {
  const setupData = await setup();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--window-size=1400,900"],
  });
  const ownerContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const collabContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const owner = await ownerContext.newPage();
  const collab = await collabContext.newPage();
  for (const [label, page] of [["owner", owner], ["collaborator", collab]]) {
    page.on("pageerror", (error) => console.error(`[${label}:pageerror] ${error.message}`));
    page.on("requestfailed", (request) =>
      console.error(`[${label}:requestfailed] ${request.url()} ${request.failure()?.errorText ?? ""}`),
    );
    page.on("console", (message) => {
      if (message.type() === "error") console.error(`[${label}:console] ${message.text().slice(0, 300)}`);
    });
  }
  console.log("[check] preparing owner and collaborator sessions");
  await openSession(owner, setupData.ownerToken, "owner");
  await openSession(collab, setupData.collabToken, "collab");
  console.log("[check] opening the same document in two isolated browser contexts");
  await openDocument(owner, setupData.title);
  await openDocument(collab, setupData.title);
  console.log("[check] both editor surfaces are mounted");
  await owner.waitForFunction(
    () => document.querySelectorAll(".presence-list .presence-avatar").length > 0,
    null,
    { timeout: 20_000 },
  );
  await collab.waitForFunction(
    () => document.querySelectorAll(".presence-list .presence-avatar").length > 0,
    null,
    { timeout: 20_000 },
  );
  await owner.click(".main-paper .ProseMirror");
  await owner.keyboard.type(" OWNER-LIVE-CHECK");
  await collab.waitForFunction(() => document.querySelector(".main-paper .ProseMirror")?.textContent?.includes("OWNER-LIVE-CHECK"), null, { timeout: 30_000 });
  await collab.click(".main-paper .ProseMirror");
  await collab.keyboard.type(" COLLAB-LIVE-CHECK");
  await owner.waitForFunction(() => document.querySelector(".main-paper .ProseMirror")?.textContent?.includes("COLLAB-LIVE-CHECK"), null, { timeout: 30_000 });
  await owner.waitForFunction(
    () => document.querySelectorAll(".collaboration-carets__caret").length > 0,
    null,
    { timeout: 30_000 },
  );
  await screenshot(owner, "live-presence-cursors.png");
  console.log("[check] live presence, cursor, and text sync PASS");

  await clickText(owner, "Workspace");
  await owner.waitForSelector('select[aria-label="Role for Final Collab"]', { timeout: 30_000 });
  await owner.selectOption('select[aria-label="Role for Final Collab"]', "COMMENTER");
  await waitForMemberRole(setupData.ownerToken, setupData.documentId, "Final Collab", "COMMENTER");
  await screenshot(owner, "role-change.png");
  console.log("[check] role-change UI and server state PASS");

  await owner.selectOption('select[aria-label="Role for Final Collab"]', "EDITOR");
  await waitForMemberRole(setupData.ownerToken, setupData.documentId, "Final Collab", "EDITOR");
  const removeClicked = await owner.evaluate(() => {
    const row = [...document.querySelectorAll(".workspace-members li")]
      .find((item) => item.textContent?.includes("Final Collab"));
    const button = [...(row?.querySelectorAll("button") ?? [])]
      .find((candidate) => candidate.textContent?.trim() === "Remove");
    if (!button) return false;
    button.click();
    return true;
  });
  assert.ok(removeClicked, "collaborator row should be present before removal");
  await owner.waitForFunction(
    () => [...document.querySelectorAll(".workspace-members li")].some((row) =>
      row.textContent?.includes("Final Collab")
      && [...row.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Confirm remove"),
    ),
    null,
    { timeout: 30_000 },
  );
  await owner.evaluate(() => {
    const row = [...document.querySelectorAll(".workspace-members li")]
      .find((item) => item.textContent?.includes("Final Collab"));
    [...(row?.querySelectorAll("button") ?? [])]
      .find((button) => button.textContent?.trim() === "Confirm remove")
      ?.click();
  });
  await waitForMemberRemoval(setupData.ownerToken, setupData.documentId, "Final Collab");
  await owner.waitForFunction(
    () => ![...document.querySelectorAll(".workspace-members li")]
      .some((row) => row.textContent?.includes("Final Collab")),
    null,
    { timeout: 30_000 },
  );
  await screenshot(owner, "remove-member.png");
  console.log("[check] remove-member UI and server state PASS");

  const commenterContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const commenter = await commenterContext.newPage();
  await openSession(commenter, setupData.commenterToken, "commenter");
  await openDocument(commenter, setupData.title, false);
  await commenter.waitForFunction(
    () => document.querySelector('.main-paper .ProseMirror[contenteditable="false"]'),
    null,
    { timeout: 30_000 },
  );
  await clickText(commenter, "Comments");
  await commenter.waitForSelector(".comment-form textarea", { timeout: 30_000 });
  const commentText = `Commenter check ${stamp}`;
  await commenter.fill(".comment-form textarea", commentText);
  await clickText(commenter, "Post comment");
  await commenter.waitForFunction(
    (text) => [...document.querySelectorAll(".comment-body-text")].some((item) => item.textContent?.includes(text)),
    commentText,
    { timeout: 30_000 },
  );
  await screenshot(commenter, "commenter-flow.png");
  console.log("[check] COMMENTER read-only editing and posting PASS");

  await openSession(owner, setupData.ownerToken, "owner");
  await openDocument(owner, setupData.title);
  await clickText(owner, "Versions");
  await owner.waitForSelector(".version-history button", { timeout: 30_000 });
  await clickText(owner, "Save version");
  await owner.waitForFunction(
    () => [...document.querySelectorAll(".version-history [role=status]")].some(
      (notice) => notice.textContent?.includes("Saved a version"),
    ),
    null,
    { timeout: 30_000 },
  );
  const changedText = ` RESTORE-REMOVAL-CHECK-${stamp}`;
  await owner.click(".main-paper .ProseMirror");
  await owner.keyboard.type(changedText);
  await owner.waitForFunction(
    (text) => document.querySelector(".main-paper .ProseMirror")?.textContent?.includes(text),
    changedText.trim(),
    { timeout: 30_000 },
  );
  // The "Saved a version" notice renders before loadVersions() finishes, so the
  // Restore button may not exist yet — wait for the version row explicitly.
  await owner.waitForSelector(".version-history .version-restore-button", { timeout: 30_000 });
  await clickText(owner, "Restore");
  await owner.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (button) => button.textContent?.trim() === "Yes, restore",
    ),
    null,
    { timeout: 30_000 },
  );
  await clickText(owner, "Yes, restore");
  await owner.waitForFunction(
    () => [...document.querySelectorAll(".version-history [role=status]")].some(
      (notice) => notice.textContent?.includes("Restored."),
    ),
    null,
    { timeout: 30_000 },
  );
  await owner.waitForFunction(
    (text) => !document.querySelector(".main-paper .ProseMirror")?.textContent?.includes(text),
    changedText.trim(),
    { timeout: 30_000 },
  );
  await screenshot(owner, "version-save-restore.png");
  console.log("[check] version save and restore PASS");

  const disposable = await api("POST", "/documents", setupData.ownerToken, { title: `Delete UI ${stamp}` });
  await openSession(owner, setupData.ownerToken, "owner");
  await owner.waitForFunction(
    (title) => [...document.querySelectorAll(".document-name-button")].some(
      (button) => button.textContent?.trim() === title,
    ),
    disposable.document.title,
    { timeout: 30_000 },
  );
  await owner.evaluate((title) => {
    const row = [...document.querySelectorAll("tr")].find((r) => r.querySelector(".document-name-button")?.textContent?.trim() === title);
    [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Delete")?.click();
  }, disposable.document.title);
  await owner.waitForFunction(
    (title) => [...document.querySelectorAll("tr")].some(
      (row) => row.querySelector(".document-name-button")?.textContent?.trim() === title
        && [...row.querySelectorAll("button")].some((button) => button.textContent?.trim() === "Confirm"),
    ),
    disposable.document.title,
    { timeout: 30_000 },
  );
  await owner.evaluate((title) => {
    const row = [...document.querySelectorAll("tr")].find((r) => r.querySelector(".document-name-button")?.textContent?.trim() === title);
    [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Confirm")?.click();
  }, disposable.document.title);
  await owner.waitForFunction(
    (title) => ![...document.querySelectorAll("tr")].some(
      (row) => row.querySelector(".document-name-button")?.textContent?.trim() === title,
    ),
    disposable.document.title,
    { timeout: 30_000 },
  );
  const remainingDocuments = await api("GET", "/documents", setupData.ownerToken);
  assert.ok(
    !remainingDocuments.documents?.some((document) => document.id === disposable.document.id),
    "deleted document should no longer be returned by the API",
  );
  await screenshot(owner, "delete-document.png");
  console.log("[check] delete-document UI and server state PASS");
} finally {
  await browser?.close();
}
