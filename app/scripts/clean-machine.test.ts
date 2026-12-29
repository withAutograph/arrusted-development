import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { chromium, type Page } from "playwright";
import { authorize, register } from "../../packages/auth/__tests__/agent-grant-fixture";
import {
  detectHostCliTarget,
  packArrustedPackage,
  resolveRepoSchemaCompiler,
  stageCliPackage,
  type SupportedCliTarget,
} from "../../.config/mise/scripts/repository/pack-arrusted-packages";

const databaseURL = process.env.KERNEL_TEST_DATABASE_URL;
const firstRunBrowser = process.env.ARRUSTED_FIRST_RUN_BROWSER;
// The workspace crosses midnight on a different schedule from the UTC server and browser.
const workspaceZone = new Date().getUTCHours() < 12 ? "Etc/GMT+12" : "Pacific/Kiritimati";
const detectedHostCliTarget = detectHostCliTarget();
if (process.env.CI && !databaseURL) {
  throw new Error("KERNEL_TEST_DATABASE_URL is required in CI to exercise clean-machine.test.ts.");
}
if (process.env.CI && !detectedHostCliTarget) {
  throw new Error(
    `Unsupported host platform for clean-machine CLI verification: ${process.platform}-${process.arch}`,
  );
}
const suite = databaseURL && detectedHostCliTarget ? test : test.skip;
const browserSuite = firstRunBrowser ? suite : test.skip;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const expectedPackageVersion = (
  JSON.parse(
    readFileSync(path.join(repoRoot, "packages/arrusted/arrusted/package.json"), "utf8"),
  ) as { version: string }
).version;
const scratchRoot = realpathSync(mkdtempSync(path.join(tmpdir(), "arrusted-clean-machine-")));
const tarballDir = path.join(scratchRoot, "tarballs");
const isolatedBinDir = path.join(scratchRoot, "isolated-bin");
const consumerDir = path.join(scratchRoot, "acme-crm-consumer");
const restoreDir = path.join(scratchRoot, "restore-points");

const database = `clean_${randomUUID().replaceAll("-", "").slice(0, 14)}`;
const crmRole = `${database}_crm_app`;
const rolePassword = "clean-machine-runtime-password-32chars";
const authSecret = "0123456789abcdef0123456789abcdef"; // gitleaks:allow

const adminUrl = new URL(databaseURL ?? "postgres://postgres@127.0.0.1:5432/postgres");
if (adminUrl.hostname === "localhost") adminUrl.hostname = "127.0.0.1";
const adminPool = new Pool({ connectionString: adminUrl.toString() });

const ownerUrl = new URL(adminUrl.toString());
ownerUrl.pathname = `/${database}`;
if (!ownerUrl.searchParams.has("sslmode")) ownerUrl.searchParams.set("sslmode", "disable");
const ownerDatabaseUrl = ownerUrl.toString();

const crmUrl = new URL(ownerDatabaseUrl);
crmUrl.username = crmRole;
crmUrl.password = rolePassword;
const crmDatabaseUrl = crmUrl.toString();

let createdDatabase = false;

function whichBinary(name: string): string {
  return execFileSync("which", [name], { encoding: "utf8" }).trim();
}

const hostCliTarget: SupportedCliTarget = detectedHostCliTarget ?? "darwin-arm64";
const otherCliTarget: SupportedCliTarget =
  hostCliTarget === "darwin-arm64" ? "linux-x64" : "darwin-arm64";

function hasSourceExportCondition(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (key === "source" || hasSourceExportCondition(entry)) return true;
  }
  return false;
}

function makeCleanEnvironment(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: extra.NODE_ENV ?? "development",
    HOME: process.env.HOME,
    USER: process.env.USER,
    TMPDIR: process.env.TMPDIR ?? tmpdir(),
    PATH: `${isolatedBinDir}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...extra,
  };
}

function runClean(
  cmd: string,
  args: string[],
  options: { cwd: string; env?: Record<string, string> },
): string {
  try {
    return execFileSync(cmd, args, {
      cwd: options.cwd,
      env: makeCleanEnvironment(options.env),
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string; message?: string };
    throw new Error(
      `Command failed: ${cmd} ${args.join(" ")}\nSTDOUT:\n${e.stdout ?? ""}\nSTDERR:\n${e.stderr ?? ""}\n${e.message ?? ""}`,
    );
  }
}

async function allocateFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to allocate TCP port")));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServer(origin: string, proc: ChildProcess): Promise<void> {
  let stderr = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Next server exited early (${proc.exitCode}): ${stderr}`);
    }
    try {
      const res = await fetch(`${origin}/api/schema/active`, { redirect: "manual" });
      if (res.status > 0) return;
    } catch {
      // Server still booting.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Next server at ${origin}. Stderr: ${stderr}`);
}

function packageCatalog(): Record<string, string> {
  return (
    JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
      catalog: Record<string, string>;
    }
  ).catalog;
}

function installFirstRunTarballs(
  directory: string,
  manifest: {
    [key: string]: unknown;
    dependencies?: Record<string, string>;
    overrides?: Record<string, string>;
  },
): void {
  const arrustedTarball = path.join(tarballDir, `arrusted-${expectedPackageVersion}.tgz`);
  const cliTarball = path.join(
    tarballDir,
    `arrusted-cli-${hostCliTarget}-${expectedPackageVersion}.tgz`,
  );
  writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({
      ...manifest,
      dependencies: { ...manifest.dependencies, arrusted: `file:${arrustedTarball}` },
      overrides: {
        ...manifest.overrides,
        [`@arrusted/cli-${hostCliTarget}`]: `file:${cliTarball}`,
      },
    }),
  );
  runClean("bun", ["install"], { cwd: directory });
}

// Run inside the external consumer so the fixtures exercise the installed runtime.
const notebookRuntime = `
import { randomUUID } from "node:crypto";
import { createGeneratedAppRuntime } from "arrusted/server";
import { createOperations } from "./.generated/release/data-operations";

const runtime = createGeneratedAppRuntime({
  databaseUrl: process.env.APP_DATABASE_URL,
  releaseDirectory: ".generated/release",
  appId: "notebook",
  customerId: "notebook",
});
`;

const reviewFixture = `${notebookRuntime}
try {
  const actorId = process.env.REVIEW_OWNER_ID;
  const context = runtime.dataContext({
    actorId,
    sourceKind: "user",
    authorize: async (capability) => {
      if (!actorId || capability !== "drafts.revert") throw new Error("Unexpected fixture capability");
    },
  });
  const call = (operation, input) => context.transaction((db) => db.call(operation, input));
  const active = await call("kernel_read_active_schema_revision", {});
  const apply = (mode, writes) => call("kernel_apply_change_set", {
    mode, writes, schema_revision_id: active.schema_revision_id,
    idempotency_key: randomUUID(), actor_id: actorId, source_kind: "user",
  });
  const text = (value) => ({ type: "text", value });
  const create = (id, title, body) => ({
    model_id: "note", new_record_id: id, effective_start: "2026-10-01",
    values: { title: text(title), body: text(body) },
  });
  const write = (id, effective_start, fields) => ({
    model_id: "note", record_key: { type: "record_id", value: id }, effective_start, ...fields,
  });
  const dated = randomUUID();
  const restored = randomUUID();
  await apply("mainline", [
    create(dated, "Dated review note", "Clear this body"),
    create(restored, "Restoration note", "Original body"),
  ]);
  await apply("mainline", [
    write(restored, "2026-10-10", { values: { body: text("Previous body") } }),
  ]);
  const deletion = await apply("mainline", [
    write(restored, "2026-11-11", { tombstones_record: true }),
  ]);
  await createOperations(context).drafts.revert(deletion.id, { idempotencyKey: randomUUID() });
  await apply("draft", [
    write(dated, "2026-11-01", { clear_fields: ["body"] }),
    write(dated, "2026-12-01", { tombstones_record: true }),
    write(restored, "2026-12-01", { tombstones_record: true }),
  ]);
} finally {
  await runtime.close();
}
`;

const reviseNoteFixture = `${notebookRuntime}
try {
  const context = runtime.dataContext({
    actorId: process.env.REVIEW_OWNER_ID,
    sourceKind: "user",
    authorize: async () => {},
  });
  const ops = createOperations(context);
  const { original, asOf, recordId, title } = JSON.parse(process.env.REVISION);
  const replacement = await ops.drafts.replace(original, {
    effectiveStart: asOf,
    idempotencyKey: randomUUID(),
    reason: "Correct the body",
    writes: [ops.note.writes.create({ title, body: "Corrected by reviewer" }, { id: recordId })],
  });
  process.stdout.write(JSON.stringify(replacement.id));
} finally {
  await runtime.close();
}
`;

const publishedNoteFixture = `${notebookRuntime}
try {
  const context = runtime.dataContext({
    actorId: process.env.REVIEW_OWNER_ID,
    sourceKind: "user",
    authorize: async () => {},
  });
  const notes = await createOperations(context).note.list({
    asOf: process.env.NOTE_AS_OF,
    select: ["id", "title", "body"],
  });
  process.stdout.write(JSON.stringify(notes.find((note) => note.id === process.env.NOTE_ID) ?? null));
} finally {
  await runtime.close();
}
`;

async function notebookOwnerId(page: Page, email: string) {
  const response = await page.request.get(new URL("/api/auth/get-session", page.url()).href);
  expect(response.ok()).toBe(true);
  const { user } = (await response.json()) as { user?: { id: string; email: string } };
  if (!user?.id || user.email !== email) throw new Error("Expected the signed-in Notebook owner.");
  return user.id;
}

async function verifyReviewLifecycle(
  page: Page,
  email: string,
  seedReview: (actorId: string) => void,
): Promise<void> {
  seedReview(await notebookOwnerId(page, email));

  await page.reload();
  await page.getByRole("radio", { name: "Review, 1 draft waiting", exact: true }).click();
  const review = page.locator("[data-review-surface]");
  const row = (text: string, date: string) =>
    review.getByRole("row").filter({ hasText: text }).filter({ hasText: date });

  const clear = row("Clear this body", "Nov 1, 2026");
  await clear.getByText("(cleared)", { exact: true }).waitFor();
  await clear.getByText("→", { exact: true }).waitFor();
  const datedDeletion = row("Dated review note", "Dec 1, 2026");
  await datedDeletion.getByText("Delete record", { exact: true }).waitFor();
  expect(await datedDeletion.getByText("Clear this body", { exact: true }).count()).toBe(0);
  const recordId = await clear.locator("[data-record-cell]").getAttribute("data-record-cell");
  expect(recordId).toBeTruthy();
  expect(await datedDeletion.locator("[data-record-cell]").getAttribute("data-record-cell")).toBe(
    recordId,
  );

  const populatedDeletion = row("Restoration note", "Dec 1, 2026");
  await populatedDeletion.getByText("Delete record", { exact: true }).waitFor();
  await populatedDeletion.getByRole("cell", { name: "Restoration note", exact: true }).waitFor();
  await populatedDeletion.getByRole("cell", { name: "Previous body", exact: true }).waitFor();
  expect(await populatedDeletion.getByText("(cleared)", { exact: true }).count()).toBe(0);
  expect(await populatedDeletion.getByText("→", { exact: true }).count()).toBe(0);
  expect(await populatedDeletion.locator("s").count()).toBe(0);

  await review.getByRole("radio", { name: /^Published/ }).click();
  await row("Restoration note", "Nov 11, 2026")
    .getByText("Restore record", { exact: true })
    .waitFor();
  await row("Restoration note", "Oct 1, 2026")
    .getByText("Through Oct 9, 2026", { exact: true })
    .waitFor();
}

async function verifyAgentHandoff(page: Page) {
  // Capture the installed starter's clipboard write inside this page only.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (prompt: string) => {
          document.documentElement.dataset.agentPrompt = prompt;
        },
      },
    });
  });
  const drafts = page.getByRole("checkbox", { name: "Show drafts" });
  const copy = page.getByRole("button", { name: /^(Copy for agent|Copied)$/ });
  const initial = await drafts.isChecked();
  for (const shown of [initial, !initial]) {
    await copy.click();
    const prompt = await page.locator("html").getAttribute("data-agent-prompt");
    expect(prompt).toContain(`session_id: ${new URL(page.url()).pathname.split("/").at(-1)}`);
    expect(prompt).toContain(`include_pending_drafts: ${shown}`);
    await drafts.click();
  }
}

async function signInToNotebook(page: Page, origin: string, email: string, password: string) {
  await page.goto(origin);
  await page.waitForURL(`${origin}/auth/sign-in`);
  await enterCredentials(page, email, password);
  await page.getByRole("heading", { name: "Your tables" }).waitFor();
}

async function enterCredentials(page: Page, email: string, password: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function openNoteTable(page: Page) {
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Tables for record entry" })
    .getByRole("link", { name: "Note", exact: true })
    .click();
}

async function openNoteEntry(page: Page) {
  await page
    .getByText("Add records or import CSV", { exact: true })
    .filter({ visible: true })
    .click();
}

async function previewNote(page: Page, title: string) {
  await page.getByLabel("Title (required for new records)", { exact: true }).fill(title);
  await page.getByLabel("Body", { exact: true }).fill("Synthetic first-run content");
  await page.getByRole("button", { name: "Preview changes", exact: true }).click();
  const preview = page.getByRole("region", { name: "Import preview" });
  await preview.getByText(title, { exact: true }).waitFor();
  return preview;
}

async function verifyPackedCreation(
  page: Page,
  origin: string,
  ownerId: string,
  publishedNote: (ownerId: string, asOf: string, recordId: string) => unknown,
  revise: (
    ownerId: string,
    original: number,
    asOf: string,
    recordId: string,
    title: string,
  ) => number,
  reviewLink: (address: string, title: string, revision: string) => Promise<void>,
) {
  const resource = new URL("/notebook/api/mcp", origin);
  const redirectUri = "http://localhost:33418/callback";
  const realm = {
    auth: {
      async handler(request: Request) {
        const target = new URL(request.url);
        const headers = new Headers(request.headers);
        if (headers.has("origin")) headers.set("origin", origin);
        return fetch(new URL(target.pathname + target.search, origin), {
          method: request.method,
          headers,
          body: request.body === null ? undefined : await request.text(),
          redirect: "manual",
        });
      },
    },
  };
  const registration = await register(realm, {
    client_name: "Packed Notebook test",
    redirect_uris: [redirectUri],
  });
  expect(registration.response.status).toBe(201);
  const clientId = registration.json?.client_id;
  if (typeof clientId !== "string") throw new Error("OAuth did not register the test client");
  const cookie = (await page.context().cookies(origin))
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const grant = await authorize(realm, {
    clientId,
    cookie,
    organizationId: "notebook",
    redirectUri,
    resource: resource.href,
  });
  expect(grant.token?.response.status).toBe(200);
  let token = grant.token?.json?.access_token;
  if (typeof token !== "string") throw new Error("OAuth did not issue a work-session token");

  const sessionId = new URL(page.url()).pathname.split("/").at(-1);
  if (!sessionId) throw new Error("The Notebook Canvas has no session ID");
  // Legacy Streamable HTTP is stateless. Give the host one stable MCP session
  // header so replaying a JSON-RPC ID addresses the same work-session receipt.
  let mcpSessionId: string = randomUUID();
  type RpcResult = { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] };
  async function rpc(id: number | null, method: string, params: unknown) {
    const result = await fetch(resource, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": "2025-06-18",
        "mcp-session-id": mcpSessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }),
      signal: AbortSignal.timeout(15_000),
    });
    expect(result.ok, `${method} returned HTTP ${result.status}`).toBe(true);
    mcpSessionId = result.headers.get("mcp-session-id") ?? mcpSessionId;
    if (id === null) return;
    const body = await result.text();
    const json = body.trimStart().startsWith("{")
      ? body
      : body
          .split("\n")
          .find((line) => line.startsWith("data:"))
          ?.slice(5);
    if (!json) throw new Error(`No JSON-RPC response for ${method}`);
    const envelope = JSON.parse(json) as { id: number; error?: unknown; result?: RpcResult };
    expect(envelope.id).toBe(id);
    expect(envelope.error).toBeUndefined();
    return envelope.result;
  }
  async function tool<T>(id: number, name: string, args: Record<string, unknown> = {}) {
    const result = await rpc(id, "tools/call", {
      name,
      arguments: { session_id: sessionId, ...args },
    });
    expect(result?.isError, `${name}: ${JSON.stringify(result?.content)}`).not.toBe(true);
    const text = result?.content?.[0]?.text;
    if (!text) throw new Error(`Missing response from ${name}`);
    return JSON.parse(text) as T;
  }
  await rpc(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "packed-notebook", version: "1.0.0" },
  });
  await rpc(null, "notifications/initialized", {});
  const tools = (await rpc(2, "tools/list", {}))?.tools?.map(({ name }) => name);
  expect(tools).toEqual(
    expect.arrayContaining(["read_creations", "stage_create", "unstage_create"]),
  );
  expect(tools).toContain("inspect_draft");
  expect(tools).not.toContain("submit_draft");
  expect(tools).not.toContain("submission_outcome");
  expect(tools?.filter((name) => /approve|publish|revise/u.test(name))).toEqual([]);

  type Creation = { record_id: string; as_of: string };
  type Pending = { revision: number; creations: Creation[] };
  type Staged = { revision: number; record_id: string };
  const model = "Note";
  const body = "Synthetic content prepared in the Canvas";
  const draftArgs = (title: string, expected_revision: number) => ({
    model,
    expected_revision,
    values: [
      { column: "Title", value: title },
      { column: "Body", value: body },
    ],
  });
  const initial = await tool<Pending>(10, "read_creations");
  expect(initial.creations).toEqual([]);
  const firstArgs = draftArgs("Note undone by the agent", initial.revision);
  const first = await tool<Staged>(11, "stage_create", firstArgs);
  expect(first.record_id).toMatch(/^[0-9a-f-]{36}$/u);
  expect(first.revision).toBe(initial.revision + 1);
  expect(await tool<Staged>(11, "stage_create", firstArgs)).toEqual(first);
  expect(await tool<Pending>(12, "read_creations")).toMatchObject({
    revision: first.revision,
    creations: [{ model, record_id: first.record_id, source: "agent", author_kind: "agent" }],
  });
  const undone = await tool<{ revision: number }>(13, "unstage_create", {
    model,
    record_id: first.record_id,
    expected_revision: first.revision,
  });
  expect((await tool<Staged>(11, "stage_create", firstArgs)).record_id).toBe(first.record_id);
  expect(await tool<Pending>(14, "read_creations")).toEqual({
    revision: undone.revision,
    creations: [],
  });

  const titleCell = (title: string) => page.getByRole("gridcell").filter({ hasText: title });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const pendingList = page.getByRole("list", { name: "Pending creations" });
  const undoTitle = "Note undone in the Canvas";
  const browserUndo = await tool<Staged>(15, "stage_create", draftArgs(undoTitle, undone.revision));
  expect(browserUndo.record_id).not.toBe(first.record_id);
  const discussion = await tool<{ revision: number; thread_id: string }>(150, "open_thread", {
    expected_revision: browserUndo.revision,
    anchor: { model, record_id: browserUndo.record_id, column: "Title" },
  });
  await tool(151, "reply", {
    expected_revision: discussion.revision,
    thread_id: discussion.thread_id,
    message: "Check this title before saving.",
  });
  await page.reload();
  await titleCell(undoTitle).waitFor();
  await button("Unsaved changes, 3").click();
  await page.getByRole("heading", { name: "Create record", exact: true }).waitFor();
  await pendingList.getByText(undoTitle, { exact: true }).waitFor();
  await pendingList
    .getByRole("button", { name: `Undo creation for ${undoTitle} (${browserUndo.record_id})` })
    .click();
  await button("Undo creation").click();
  await pendingList.waitFor({ state: "hidden" });
  await titleCell(undoTitle).waitFor({ state: "hidden" });
  const afterUndo = await tool<Pending>(16, "read_creations");
  expect(afterUndo.creations).toEqual([]);

  const title = "Note prepared by the agent";
  const final = await tool<Staged>(17, "stage_create", draftArgs(title, afterUndo.revision));
  const pending = await tool<Pending>(18, "read_creations");
  expect(pending.revision).toBe(final.revision);
  expect(pending.creations.map(({ record_id }) => record_id)).toEqual([final.record_id]);
  const asOf = pending.creations[0]!.as_of;
  expect(publishedNote(ownerId, asOf, final.record_id)).toBeNull();
  await page.reload();
  await titleCell(title).waitFor();
  await button("Save 3 changes").click();
  await pendingList.getByText(title, { exact: true }).waitFor();
  await button("Save 3 changes").click();
  await page.getByRole("radio", { name: "Review, 1 draft waiting", exact: true }).click();
  const review = page.locator("[data-review-surface]");
  await review.locator(`[data-record-cell="${final.record_id}"]`).first().waitFor();
  await review.getByText(title, { exact: true }).first().waitFor();
  await review.getByText("Includes agent contributions", { exact: true }).waitFor();
  await review.getByText(body, { exact: true }).first().waitFor();
  expect(publishedNote(ownerId, asOf, final.record_id)).toBeNull();
  expect((await tool<Pending>(19, "read_creations")).creations).toEqual([]);
  await button("Approve draft").click();
  await button("Confirm approve").click();
  await page.getByText("Drafts (0)", { exact: true }).filter({ visible: true }).waitFor();
  expect(publishedNote(ownerId, asOf, final.record_id)).toMatchObject({
    id: final.record_id,
    title,
    body,
  });
  await page.getByRole("radio", { name: "Work", exact: true }).click();
  await page.reload();
  await page.getByRole("checkbox", { name: "Show drafts" }).uncheck();
  await titleCell(title).waitFor();

  const consentPage = (directed: boolean) => async (url: string) => {
    const consent = await page.context().newPage();
    try {
      await consent.route(redirectUri + "**", (route) => route.fulfill({ body: "Connected" }));
      await consent.goto(new URL(url, origin).href);
      await consent
        .getByText("Submit its own staged changes for Review and check the outcome", {
          exact: true,
        })
        .waitFor();
      if (directed) {
        await consent
          .getByText("Revise the specific pending draft you name and leave it in Review")
          .waitFor();
        await consent.getByText(/Publish its own staged changes directly/).waitFor();
        await consent.getByText("Approve and apply any draft you can approve").waitFor();
        await consent.getByText(/including edits by other people/).waitFor();
        await consent.getByText(/won’t ask you again for each action/).waitFor();
      } else {
        await consent.getByText("Approve drafts", { exact: true }).waitFor();
      }
      await consent.getByRole("button", { name: "Allow", exact: true }).click();
      await consent.waitForURL(redirectUri + "**");
      return consent.url();
    } finally {
      await consent.close();
    }
  };
  const allowed = await authorize(realm, {
    clientId,
    cookie,
    organizationId: "notebook",
    redirectUri,
    resource: resource.href,
    scope: "work_session work_session_submit offline_access",
    promptConsent: true,
    consentInBrowser: consentPage(false),
  });
  expect(allowed.token?.response.status).toBe(200);
  token = allowed.token?.json?.access_token;
  if (typeof token !== "string") throw new Error("No submission token");
  mcpSessionId = randomUUID();
  await rpc(17, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "packed-notebook", version: "1.0.0" },
  });
  await rpc(null, "notifications/initialized", {});
  const granted = (await rpc(18, "tools/list", {}))?.tools?.map(({ name }) => name);
  expect(granted).toEqual(expect.arrayContaining(["submit_draft", "submission_outcome"]));
  expect(granted?.filter((name) => /approve|publish|revise/u.test(name))).toEqual([]);
  const agentTitle = "Draft submitted by the connected agent";
  const ready = await tool<Pending>(20, "read_creations");
  const own = await tool<Staged>(21, "stage_create", draftArgs(agentTitle, ready.revision));
  const key = { request_key: randomUUID() };
  const submission = { ...key, expected_revision: own.revision };
  const receipt = await tool<{
    change_set_id: number;
    submitted_revision: number;
    review_url: string;
  }>(22, "submit_draft", submission);
  expect(receipt.change_set_id).toBeGreaterThan(0);
  expect(receipt.review_url).toBe(`${origin}/review/${receipt.change_set_id}`);
  mcpSessionId = randomUUID();
  await rpc(30, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "reconnected-notebook", version: "1.0.0" },
  });
  await rpc(null, "notifications/initialized", {});
  expect(await tool(31, "submit_draft", submission)).toEqual(receipt);
  expect(await tool(32, "submission_outcome", key)).toMatchObject({
    current_change_set_id: receipt.change_set_id,
    review_url: receipt.review_url,
    status: "draft",
    decision_outcome: null,
  });
  expect(publishedNote(ownerId, asOf, own.record_id)).toBeNull();
  await page.reload();
  await page.getByRole("radio", { name: "Review, 1 draft waiting", exact: true }).click();
  await review.getByText("Submitted via agent", { exact: true }).waitFor();
  await review.getByText(agentTitle, { exact: true }).first().waitFor();
  // This connection can submit but cannot approve. Inspect the saved proposal
  // by its exact ID without a session ID or access to any browser state.
  expect(granted).not.toContain("approve_draft");
  const inspect = (id: number, change_set_id: number) =>
    rpc(id, "tools/call", { name: "inspect_draft", arguments: { change_set_id } });
  const expectBody = (result: RpcResult | undefined, change_set_id: number, value: string) => {
    expect(result?.isError).not.toBe(true);
    expect(JSON.parse(result?.content?.[0]?.text ?? "null")).toMatchObject({
      change_set_id,
      records: [
        {
          record_id: own.record_id,
          fields: expect.arrayContaining([
            expect.objectContaining({ after: expect.objectContaining({ value }) }),
          ]),
        },
      ],
    });
  };
  expectBody(await inspect(57, receipt.change_set_id), receipt.change_set_id, body);
  const successor = revise(ownerId, receipt.change_set_id, asOf, own.record_id, agentTitle);
  const superseded = await inspect(59, receipt.change_set_id);
  expect(superseded?.isError).toBe(true);
  expect(JSON.parse(superseded?.content?.[0]?.text ?? "null")).toMatchObject({
    code: "draft_status_conflict",
  });
  expectBody(await inspect(58, successor), successor, "Corrected by reviewer");
  const revised = await tool<{ review_url: string }>(55, "submission_outcome", key);
  expect(revised).toMatchObject({
    change_set_id: receipt.change_set_id,
    current_change_set_id: successor,
    review_url: `${origin}/review/${successor}`,
    status: "draft",
  });
  expect(await tool(56, "submit_draft", submission)).toEqual(receipt);
  await reviewLink(receipt.review_url, agentTitle, revised.review_url);
  await page.getByText("Drafts (0)", { exact: true }).filter({ visible: true }).waitFor();
  expect(await tool(33, "submission_outcome", key)).toMatchObject({
    current_change_set_id: successor,
    review_url: revised.review_url,
    decision_outcome: "approved",
  });
  expect(publishedNote(ownerId, asOf, own.record_id)).toMatchObject({
    title: agentTitle,
    body: "Corrected by reviewer",
  });
  await page.getByRole("radio", { name: "Work", exact: true }).click();
  await page.reload();
  await titleCell(agentTitle).waitFor();
  const directed = await authorize(realm, {
    clientId,
    cookie,
    organizationId: "notebook",
    redirectUri,
    resource: resource.href,
    scope:
      "work_session work_session_submit work_session_delegate_submit_all work_session_delegate_revise work_session_delegate_approve work_session_delegate_publish offline_access",
    consentInBrowser: consentPage(true),
    promptConsent: true,
  });
  expect(directed.token?.response.status).toBe(200);
  token = directed.token?.json?.access_token;
  if (typeof token !== "string") throw new Error("No instructed-action token");
  mcpSessionId = randomUUID();
  await rpc(40, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "instructed-agent", version: "1.0.0" },
  });
  await rpc(null, "notifications/initialized", {});
  expect((await rpc(41, "tools/list", {}))?.tools?.map((t) => t.name)).toEqual(
    expect.arrayContaining(["revise_draft", "approve_draft", "publish_staged"]),
  );
  const edited = "Edited by the person";
  await titleCell(agentTitle).dblclick();
  const editor = page.getByLabel("Title", { exact: true }).filter({ visible: true }).first();
  await editor.fill(edited);
  await editor.press("Enter");
  await button("Save 1 change").waitFor();
  const before = await tool<Pending>(42, "read_creations");
  const extra = await tool<Staged>(
    43,
    "stage_create",
    draftArgs("Created with the person", before.revision),
  );
  const combinedKey = { request_key: randomUUID() };
  const mixed = { ...combinedKey, expected_revision: extra.revision };
  const refused = await rpc(44, "tools/call", {
    name: "submit_draft",
    arguments: { session_id: sessionId, ...mixed },
  });
  expect(refused?.isError).toBe(true);
  const refusedPublication = await rpc(70, "tools/call", {
    name: "publish_staged",
    arguments: { session_id: sessionId, ...mixed },
  });
  expect(refusedPublication?.isError).toBe(true);
  const combined = await tool<{ change_set_id: number }>(45, "submit_draft", {
    ...mixed,
    whole_session: true,
  });
  expect(publishedNote(ownerId, asOf, extra.record_id)).toBeNull();
  expect(publishedNote(ownerId, asOf, own.record_id)).toMatchObject({ title: agentTitle });
  // Exercise the packaged kernel's delegated replacement path separately from approval.
  const correctedBody = "Corrected before approval";
  const correction = {
    name: "revise_draft",
    arguments: {
      change_set_id: combined.change_set_id,
      request_key: randomUUID(),
      corrections: [
        {
          modelId: "note",
          recordId: extra.record_id,
          effectiveStart: asOf,
          values: { body: correctedBody },
        },
      ],
    },
  };
  const replacement = await rpc(60, "tools/call", correction);
  expect(replacement?.isError, JSON.stringify(replacement?.content)).not.toBe(true);
  const saved = JSON.parse(replacement?.content?.[0]?.text ?? "null");
  expect(saved.change_set_id).toBeGreaterThan(combined.change_set_id);
  expect(saved).toMatchObject({
    discarded_change_set_id: combined.change_set_id,
    outcome: "submitted",
    review_url: `${origin}/review/${saved.change_set_id}`,
  });
  expect((await rpc(61, "tools/call", correction))?.content).toEqual(replacement?.content);
  expect(await tool(62, "submission_outcome", combinedKey)).toMatchObject({
    current_change_set_id: saved.change_set_id,
    status: "draft",
  });
  expect(publishedNote(ownerId, asOf, extra.record_id)).toBeNull();
  expect(publishedNote(ownerId, asOf, own.record_id)).toMatchObject({ title: agentTitle });
  const decision = await rpc(46, "tools/call", {
    name: "approve_draft",
    arguments: { change_set_id: saved.change_set_id },
  });
  expect(decision?.isError, JSON.stringify(decision?.content)).not.toBe(true);
  const replay = await rpc(48, "tools/call", {
    name: "approve_draft",
    arguments: { change_set_id: saved.change_set_id },
  });
  expect(replay?.content).toEqual(decision?.content);
  expect(replay?.isError).not.toBe(true);
  expect(await tool(49, "submission_outcome", combinedKey)).toMatchObject({
    decision_outcome: "approved",
    current_change_set_id: saved.change_set_id,
    change_set_id: combined.change_set_id,
  });
  expect(publishedNote(ownerId, asOf, extra.record_id)).toMatchObject({
    title: "Created with the person",
    body: correctedBody,
  });
  expect(publishedNote(ownerId, asOf, own.record_id)).toMatchObject({ title: edited });
  // An instructed write publishes staged work without a proposal or decision.
  const clean = await tool<Pending>(71, "read_creations");
  const directTitle = "Published directly";
  const direct = await tool<Staged>(72, "stage_create", draftArgs(directTitle, clean.revision));
  const publish = { expected_revision: direct.revision, request_key: randomUUID() };
  const committed = await tool<{ change_set_id: number; status: string }>(
    73,
    "publish_staged",
    publish,
  );
  expect(committed.status).toBe("mainline");
  expect(committed.change_set_id).toBeGreaterThan(saved.change_set_id);
  expect(await tool(74, "publish_staged", publish)).toEqual(committed);
  expect(publishedNote(ownerId, asOf, direct.record_id)).toMatchObject({
    title: directTitle,
    body,
  });
  await page.reload();
  await titleCell(edited).waitFor();
  await page.getByRole("radio", { name: /^Review/ }).click();
  await review.getByRole("radio", { name: /^Published/ }).click();
  const combinedCard = review.locator("[data-card]").filter({ hasText: "Created with the person" });
  await combinedCard.getByText("Submitted via agent", { exact: true }).waitFor();
  await review
    .locator("[data-card]")
    .filter({ hasText: title })
    .getByText("Includes agent contributions", { exact: true })
    .waitFor();
  await combinedCard
    .locator("[data-recorded-decision]")
    .getByText("Approved by Morgan via agent", { exact: true })
    .waitFor();
}

async function verifyFirstRun(
  origin: string,
  email: string,
  password: string,
  teammate: {
    email: string;
    password: string;
    setRole: (role: "approver" | "viewer" | "member") => void;
  },
  seedReview: (actorId: string) => void,
  publishedNote: Parameters<typeof verifyPackedCreation>[3],
  revise: Parameters<typeof verifyPackedCreation>[4],
): Promise<void> {
  const browser = await chromium.launch({ channel: firstRunBrowser });
  try {
    const failures: string[] = [];
    const newPage = async () => {
      const context = await browser.newContext({
        viewport: { width: 1450, height: 940 },
        timezoneId: workspaceZone === "Etc/GMT+12" ? "Pacific/Kiritimati" : "Etc/GMT+12",
      });
      const page = await context.newPage();
      page.setDefaultTimeout(15_000);
      page.on("pageerror", (error) => failures.push(error.message));
      page.on("response", (response) => {
        const url = new URL(response.url());
        if (url.origin === origin && response.status() >= 400) {
          failures.push(`${response.status()} ${url.pathname}`);
        }
      });
      return page;
    };
    const page = await newPage();
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const visibleText = (text: string) =>
      page.getByText(text, { exact: true }).filter({ visible: true });

    await signInToNotebook(page, origin, email, password);

    const original = "First-run note";
    const updated = "First-run note approved";
    const mainNav = page.getByRole("navigation", { name: "Main" });
    expect(await mainNav.getByRole("link", { name: "Note", exact: true }).count()).toBe(0);
    const search = page.getByRole("searchbox", { name: "Search tables" });
    await search.fill("missing");
    await visibleText("No tables match your search.").waitFor();
    await search.fill("not");
    await page.getByRole("link", { name: "Note", exact: true }).click();
    await openNoteEntry(page);
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: workspaceZone }).format(new Date());
    expect(await page.evaluate(() => new Intl.DateTimeFormat("sv-SE").format(new Date()))).not.toBe(
      day,
    );
    expect(await page.getByLabel("Effective date", { exact: true }).inputValue()).toBe(day);
    await previewNote(page, original);
    await button("Apply records").click();
    await page.getByRole("status").filter({ hasText: "1 row saved." }).waitFor();
    await page.getByRole("table", { name: "Published records" }).getByText(original).waitFor();
    const ownerTableUrl = page.url();
    await page.goto(origin + "/tables/note?date=2000-01-01");
    await openNoteEntry(page);
    expect(await page.getByLabel("Effective date", { exact: true }).inputValue()).toBe(
      "2000-01-01",
    );
    await page.getByRole("link", { name: "Today", exact: true }).click();
    await page.getByRole("table", { name: "Published records" }).getByText(original).waitFor();
    await openNoteEntry(page);
    expect(await page.getByLabel("Effective date", { exact: true }).inputValue()).toBe(day);
    await page.goto(origin + "/tables/note?date=2026-02-31");
    await page.getByRole("alert").filter({ hasText: "Invalid date." }).waitFor();
    await button("View today").click();
    await page.getByRole("table", { name: "Published records" }).getByText(original).waitFor();
    await mainNav.getByRole("link", { name: "Explore" }).click();
    await page.getByRole("link", { name: original, exact: true }).click();
    await page.getByRole("heading", { name: original }).waitFor();
    const date = page.getByLabel("Published as of");
    expect(await date.inputValue()).toBe(day);
    await date.fill("2000-01-01");
    await button("View date").click();
    await page.getByRole("heading", { name: "Record unavailable" }).waitFor();
    await page.getByRole("link", { name: "View on " + day }).click();
    await page.getByRole("heading", { name: original }).waitFor();
    await page.goto(ownerTableUrl);
    await button("Open canvas").click();

    const titleCell = (name: string) => page.getByRole("gridcell", { name, exact: true });
    await titleCell(original).waitFor();
    await page.locator(`[data-as-of="${day}"]`).waitFor();
    await verifyAgentHandoff(page);
    await titleCell(original).dblclick();
    const editor = page.getByLabel("Title", { exact: true }).filter({ visible: true }).first();
    await editor.fill(updated);
    await editor.press("Enter");
    await button("Save 1 change").click();

    await page.getByRole("radio", { name: "Review, 1 draft waiting", exact: true }).click();
    await page
      .getByRole("cell")
      .filter({ has: page.getByText(original, { exact: true }) })
      .filter({ has: page.getByText(updated, { exact: true }) })
      .waitFor();
    await button("Approve draft").click();
    await button("Confirm approve").click();
    await visibleText("Drafts (0)").waitFor();
    await page.getByRole("radio", { name: "Work", exact: true }).click();
    await page.reload();
    await titleCell(updated).waitFor();
    expect(await titleCell(original).count()).toBe(0);
    const teammatePage = await newPage();
    await verifyPackedCreation(
      page,
      origin,
      await notebookOwnerId(page, email),
      publishedNote,
      revise,
      async (address, title, revision) => {
        // An agent's receipt can be opened by a teammate without the author's Canvas.
        teammate.setRole("viewer");
        await teammatePage.goto(address);
        await enterCredentials(teammatePage, teammate.email, teammate.password);
        await teammatePage.waitForURL(address);
        await teammatePage.getByRole("link", { name: "Notebook", exact: true }).waitFor();
        const card = teammatePage.locator("[data-card]");
        await card.getByText(title, { exact: true }).first().waitFor();
        expect(await card.count()).toBe(1);
        const approve = teammatePage.getByRole("button", { name: "Approve draft" });
        expect(await approve.count()).toBe(0);
        await card.getByText("Submitted via agent", { exact: true }).waitFor();
        await teammatePage.getByRole("link", { name: "View its revision" }).click();
        await teammatePage.waitForURL(revision);
        await card.getByText("Corrected by reviewer", { exact: true }).first().waitFor();
        const corrections = teammatePage.getByRole("region", {
          name: "Changes from previous version",
        });
        const verifyCorrection = async () => {
          const rows = corrections.locator("tbody tr");
          await rows.getByText("Corrected by reviewer", { exact: true }).waitFor();
          await rows
            .getByText("Synthetic content prepared in the Canvas", { exact: true })
            .waitFor();
          expect(await rows.count()).toBe(1);
        };
        await verifyCorrection();
        await card.getByText("Agent involved in an earlier version", { exact: true }).waitFor();
        expect(await approve.count()).toBe(0);
        teammate.setRole("approver");
        await teammatePage.reload();
        await approve.click();
        await teammatePage.getByRole("button", { name: "Confirm approve" }).click();
        const published = teammatePage.locator('[data-card-status="published"]');
        await published.waitFor();
        await teammatePage.reload();
        await published.getByText(title, { exact: true }).first().waitFor();
        await published
          .getByText("Agent involved in an earlier version", { exact: true })
          .waitFor();
        await verifyCorrection();
        await teammatePage.getByRole("link", { name: "View previous version" }).click();
        await teammatePage.waitForURL(address);
        await card.getByText("Submitted via agent", { exact: true }).waitFor();
        expect(await approve.count()).toBe(0);
        teammate.setRole("member");
        await teammatePage.goto(origin);
      },
    );
    await openNoteTable(teammatePage);
    await openNoteEntry(teammatePage);
    await teammatePage
      .getByText("Save a draft for an approver to review.", { exact: true })
      .waitFor();
    expect(await teammatePage.getByRole("option", { name: "Apply directly" }).count()).toBe(0);
    const draftTitle = "Teammate's note for review";
    const draftPreview = await previewNote(teammatePage, draftTitle);
    expect(await draftPreview.getByRole("button", { name: "Apply records" }).count()).toBe(0);
    await draftPreview.getByRole("button", { name: "Save drafts", exact: true }).click();
    await teammatePage
      .getByRole("status")
      .filter({ hasText: "1 row saved as drafts for review." })
      .waitFor();

    await page.reload();
    const showDrafts = page.getByRole("checkbox", { name: "Show drafts" });
    await showDrafts.check();
    const pendingTitle = page.getByRole("gridcell").filter({ hasText: draftTitle });
    await pendingTitle.waitFor();
    await showDrafts.uncheck();
    await pendingTitle.waitFor({ state: "hidden" });
    await titleCell(updated).waitFor();
    await page.getByRole("radio", { name: "Review, 1 draft waiting", exact: true }).click();
    await page
      .locator("[data-review-surface]")
      .getByText(draftTitle, { exact: true })
      .first()
      .waitFor();
    await button("Approve draft").click();
    await button("Confirm approve").click();
    await visibleText("Drafts (0)").waitFor();
    await page.getByRole("radio", { name: "Work", exact: true }).click();
    await page.getByRole("checkbox", { name: "Show drafts" }).uncheck();
    await titleCell(draftTitle).waitFor();

    teammate.setRole("approver");
    await teammatePage.reload();
    await openNoteEntry(teammatePage);
    const directTitle = "Teammate's directly applied note";
    const directPreview = await previewNote(teammatePage, directTitle);
    await directPreview.getByRole("button", { name: "Apply records", exact: true }).click();
    await teammatePage.getByRole("status").filter({ hasText: "1 row saved." }).waitFor();

    const tableUrl = teammatePage.url();
    await teammatePage.getByRole("button", { name: "Open canvas", exact: true }).click();
    await teammatePage.getByRole("gridcell", { name: directTitle, exact: true }).dblclick();
    const beforeDemotion = teammatePage
      .getByLabel("Title", { exact: true })
      .filter({ visible: true })
      .first();
    const unsavedTitle = "Pending before role change";
    await beforeDemotion.fill(unsavedTitle);
    await beforeDemotion.press("Enter");
    const dirtyCell = teammatePage.locator(".ag-cell-dirty").filter({ hasText: unsavedTitle });
    await dirtyCell.hover();
    await dirtyCell.getByRole("button", { name: "Revert", exact: true }).waitFor();
    const stagedSessionUrl = teammatePage.url();
    await teammatePage.goto(tableUrl);
    teammate.setRole("viewer");
    await teammatePage.reload();
    await teammatePage.getByRole("button", { name: "Open canvas", exact: true }).waitFor();
    expect(await teammatePage.getByText("Add records or import CSV", { exact: true }).count()).toBe(
      0,
    );

    await teammatePage.getByRole("button", { name: "Open canvas", exact: true }).click();
    const viewerCell = teammatePage.getByRole("gridcell", { name: directTitle, exact: true });
    await viewerCell.dblclick();
    // The same gesture above opens the title editor for a writer.
    const viewerEditor = teammatePage
      .getByLabel("Title", { exact: true })
      .filter({ visible: true });
    expect(await viewerEditor.count()).toBe(0);
    await viewerCell.waitFor();
    await teammatePage.goto(stagedSessionUrl);
    await dirtyCell.hover();
    expect(await dirtyCell.getByRole("button", { name: "Revert", exact: true }).count()).toBe(0);

    await verifyReviewLifecycle(page, email, seedReview);
    expect(failures).toEqual([]);
  } finally {
    await browser.close();
  }
}

function consumerCueSchema(extraCompanyFields = "", includeObserver = true): string {
  const extraGrant = extraCompanyFields ? ', "linkedin_url"' : "";
  return `package schema

manifest: #AppManifest & {
  app_id: "acme"
  customer_id: "acme"
  version: "ignored-authored-version"
  label: "Acme CRM"
  models: [
    {
      id: "company"
      kind: "entity"
      label: "Company"
      fields: [
        {id: "name", label: "Name", type: "text", required: true},
        {id: "domain", label: "Domain", type: "text"}${extraCompanyFields}
      ]
    },
    {
      id: "deal"
      kind: "entity"
      label: "Deal"
      fields: [
        {id: "title", label: "Title", type: "text", required: true},
        {id: "company", label: "Company", type: "relation", target_model: "company", required: true}
      ]
    }
  ]
  authorization: {
    roles: [
      {id: "crm_user", label: "CRM User"}${includeObserver ? ', {id: "observer", label: "Observer"}' : ""}
    ]
    grants: [
      {
        role: "crm_user"
        model: "company"
        operations: ["read", "create", "update", "history"]
        read_fields: ["$id", "$version", "name", "domain"${extraGrant}]
        write_fields: ["name", "domain"${extraGrant}]
        record: {kind: "all"}
      },
      {
        role: "crm_user"
        model: "deal"
        operations: ["read", "create", "update", "delete", "history"]
        read_fields: ["$id", "$version", "title", "company"]
        write_fields: ["title", "company"]
        record: {kind: "all"}
      }
    ]
  }
}
`;
}

function consumerPageTsx(tier: "basic" | "advanced"): string {
  const bootstrapImport =
    tier === "advanced"
      ? 'import { bootstrapAdvancedGrid } from "arrusted/ui/grid-advanced";\n'
      : "";
  const uiBootstrapExport = tier === "basic" ? "  bootstrapBasicGrid,\n" : "";
  const bootstrapCall = tier === "advanced" ? "bootstrapAdvancedGrid();" : "bootstrapBasicGrid();";
  return `"use client";

import { useMemo } from "react";
import { useSession } from "arrusted/auth/client";
${bootstrapImport}import { createFetchKernelClient, useActiveSchema } from "arrusted/client";
import {
${uiBootstrapExport}  Button,
  EditableRowVersionGrid,
  useEditableRowVersionGrid,
  useRecordReads,
} from "arrusted/ui";

${bootstrapCall}

export default function CrmGridPage() {
  const session = useSession();
  const client = useMemo(() => createFetchKernelClient(), []);
  const { schema } = useActiveSchema(client);
  const asOf = "2026-11-27";
  const reads = useRecordReads(client, "company", asOf);
  const { controller, surfaceProps } = useEditableRowVersionGrid({
    client,
    scope: { appId: "acme", customerId: "acme" },
    modelId: "company",
    model: "company",
    asOf,
    rows: reads.records,
    schema,
    changeTypeId: "manual_edit",
  });

  return (
    <div className="flex h-screen flex-col gap-3 p-4">
      <div className="flex items-center justify-between">
        <span>User: {session.data?.user?.email ?? "signed-out"}</span>
        {reads.truncated && <span role="status">Showing only the first {reads.records.length} records.</span>}
        <Button onClick={() => void controller.save()} disabled={!controller.isDirty}>
          Save ({controller.dirtyCount})
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <EditableRowVersionGrid analytics="${tier}" {...surfaceProps} />
      </div>
    </div>
  );
}
`;
}

beforeAll(async () => {
  if (!databaseURL || !detectedHostCliTarget) return;
  mkdirSync(tarballDir, { recursive: true });
  mkdirSync(isolatedBinDir, { recursive: true });
  mkdirSync(consumerDir, { recursive: true });
  mkdirSync(restoreDir, { recursive: true });

  // Expose only standard consumer runtime/DB tools on isolated PATH (zero cargo, rustc, mise, cue, or schema-compiler).
  for (const tool of ["node", "bun", "psql", "pg_dump", "pg_restore", "git", "tar"]) {
    const target = whichBinary(tool);
    const wrapperPath = path.join(isolatedBinDir, tool);
    writeFileSync(wrapperPath, `#!/bin/sh\nexec "${target}" "$@"\n`);
    chmodSync(wrapperPath, 0o755);
  }

  const prebuiltDir = process.env.ARRUSTED_PREBUILT_TARBALL_DIR?.trim();
  if (prebuiltDir) {
    for (const entry of readdirSync(prebuiltDir)) {
      if (entry.endsWith(".tgz")) {
        cpSync(path.join(prebuiltDir, entry), path.join(tarballDir, entry));
      }
    }
  } else {
    const stagedPkgDir = stageCliPackage({
      repoRoot,
      target: hostCliTarget,
      compilerBinary: resolveRepoSchemaCompiler(repoRoot),
      cueBinary: whichBinary("cue"),
    });
    try {
      for (const pkg of [`cli-${hostCliTarget}`, "arrusted"] as const) {
        packArrustedPackage({ repoRoot, packageName: pkg, outDir: tarballDir });
      }
    } finally {
      rmSync(path.join(stagedPkgDir, "bin"), { recursive: true, force: true });
    }
  }

  await adminPool.query(`create database "${database}"`);
  createdDatabase = true;
}, 180_000);

afterAll(async () => {
  try {
    if (createdDatabase) {
      await adminPool.query(
        `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
        [database],
      );
      await adminPool.query(`drop database if exists "${database}"`);
    }
    await adminPool.query(`drop role if exists "${crmRole}"`).catch(() => {});
  } finally {
    await adminPool.end();
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

suite(
  "clean-machine consumer installs tarballs outside repo and runs compile -> migrate -> people -> apply -> undo -> next build (basic & advanced)",
  async () => {
    // 1. Verify isolated PATH genuinely has NO cargo, rustc, mise, cue, or schema-compiler
    for (const forbidden of ["cargo", "rustc", "mise", "cue", "schema-compiler"]) {
      expect(() => runClean("/usr/bin/which", [forbidden], { cwd: consumerDir })).toThrow();
    }

    // 2. Inspect packed tarballs to guarantee zero leaked workspace:*, catalog:, or source export conditions
    const tgzFiles = readdirSync(tarballDir).filter((f) => f.endsWith(".tgz"));
    expect(tgzFiles.length).toBeGreaterThanOrEqual(2);
    const tarballByPkg: Record<string, string> = {};
    const hostCliPkgName = `@arrusted/cli-${hostCliTarget}`;
    const otherCliPkgName = `@arrusted/cli-${otherCliTarget}`;

    for (const file of tgzFiles) {
      const fullPath = path.join(tarballDir, file);
      const archiveEntries = execFileSync("tar", ["-tzf", fullPath], { encoding: "utf8" })
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      expect(archiveEntries).toContain("package/LICENSE");
      expect(archiveEntries.some((entry) => entry.includes("/._"))).toBe(false);

      const manifestRaw = execFileSync("tar", ["-xOf", fullPath, "package/package.json"], {
        encoding: "utf8",
      });
      const manifest = JSON.parse(manifestRaw) as {
        name: string;
        version: string;
        license: string;
        repository?: { type?: string; url?: string };
        exports?: unknown;
        scripts?: unknown;
        devDependencies?: unknown;
        dependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
        peerDependenciesMeta?: Record<string, { optional?: boolean }>;
        optionalDependencies?: Record<string, string>;
      };
      expect(manifest.version).toBe(expectedPackageVersion);
      expect(manifest.license).toBe(
        manifest.name.startsWith("@arrusted/cli-") ? "MIT AND Apache-2.0" : "MIT",
      );
      expect(manifest.repository?.type).toBe("git");
      expect(manifest.repository?.url).toBe(
        "git+https://github.com/withAutograph/arrusted-development.git",
      );
      expect(manifest.scripts).toBeUndefined();
      expect(manifest.devDependencies).toBeUndefined();
      expect(hasSourceExportCondition(manifest.exports)).toBe(false);
      tarballByPkg[manifest.name] = fullPath;

      for (const section of [
        manifest.dependencies,
        manifest.peerDependencies,
        manifest.optionalDependencies,
      ]) {
        for (const [, spec] of Object.entries(section ?? {})) {
          expect(spec.startsWith("workspace:")).toBe(false);
          expect(spec.startsWith("catalog:")).toBe(false);
        }
      }

      if (manifest.name === "arrusted") {
        expect(manifest.optionalDependencies).toEqual({
          "@arrusted/cli-darwin-arm64": expectedPackageVersion,
          "@arrusted/cli-linux-x64": expectedPackageVersion,
        });
        const visualizationPeers = {
          "ag-charts-community": "^14.1.0",
          "ag-charts-enterprise": "^14.1.0",
          "ag-charts-react": "^14.1.0",
          "ag-grid-community": "^33.3.0",
          "ag-grid-enterprise": "^33.3.0",
          "ag-grid-react": "^33.3.0",
        };
        for (const [name, range] of Object.entries(visualizationPeers)) {
          expect(manifest.dependencies).not.toHaveProperty(name);
          expect(manifest.optionalDependencies).not.toHaveProperty(name);
          expect(manifest.peerDependencies?.[name]).toBe(range);
          expect(manifest.peerDependenciesMeta?.[name]?.optional ?? false).toBe(
            name.endsWith("-enterprise"),
          );
        }
      }
      if (manifest.name.startsWith("@arrusted/cli-")) {
        expect(archiveEntries).toContain("package/bin/schema-compiler");
        expect(archiveEntries).toContain("package/bin/cue");
        expect(archiveEntries).toContain("package/THIRD_PARTY_NOTICES.md");
      }
    }
    expect(tarballByPkg.arrusted).toBeTruthy();
    expect(tarballByPkg[hostCliPkgName]).toBeTruthy();

    // 3. Scaffold a brand-new standalone Next.js 16 + Tailwind v4 app outside the monorepo
    //    WITHOUT ag-grid-enterprise installed (proving the MIT basic tier).
    const rootCatalog = packageCatalog();

    writeFileSync(
      path.join(consumerDir, "package.json"),
      JSON.stringify(
        {
          name: "acme-crm-clean-consumer",
          version: "0.0.1",
          private: true,
          type: "module",
          scripts: {
            compile: "arrusted compile",
            migrate: "arrusted migrate",
            "migrate:undo": "arrusted migrate:undo",
            typecheck: "tsc --noEmit",
            build: "next build",
          },
          dependencies: {
            "ag-charts-community": rootCatalog["ag-charts-community"],
            "ag-charts-react": rootCatalog["ag-charts-react"],
            "ag-grid-community": rootCatalog["ag-grid-community"],
            "ag-grid-react": rootCatalog["ag-grid-react"],
            arrusted: `file:${tarballByPkg.arrusted}`,
            "better-auth": rootCatalog["better-auth"],
            next: rootCatalog.next,
            pg: rootCatalog.pg,
            react: rootCatalog.react,
            "react-dom": rootCatalog["react-dom"],
            zod: rootCatalog.zod,
          },
          devDependencies: {
            "@tailwindcss/postcss": rootCatalog["@tailwindcss/postcss"],
            "@types/node": rootCatalog["@types/node"],
            "@types/pg": rootCatalog["@types/pg"],
            "@types/react": rootCatalog["@types/react"],
            "@types/react-dom": rootCatalog["@types/react-dom"],
            postcss: rootCatalog.postcss,
            tailwindcss: rootCatalog.tailwindcss,
            typescript: rootCatalog.typescript,
          },
          overrides: {
            [hostCliPkgName]: `file:${tarballByPkg[hostCliPkgName]}`,
          },
        },
        null,
        2,
      ),
    );

    runClean(path.join(isolatedBinDir, "bun"), ["install"], { cwd: consumerDir });
    expect(existsSync(path.join(consumerDir, "node_modules/ag-charts-enterprise"))).toBe(false);
    expect(existsSync(path.join(consumerDir, "node_modules/ag-grid-enterprise"))).toBe(false);
    expect(
      existsSync(path.join(consumerDir, "node_modules", hostCliPkgName, "bin/schema-compiler")),
    ).toBe(true);
    expect(existsSync(path.join(consumerDir, "node_modules", hostCliPkgName, "bin/cue"))).toBe(
      true,
    );
    expect(existsSync(path.join(consumerDir, "node_modules", otherCliPkgName))).toBe(false);

    // Check toolkit resolution and exercise the currency subpaths through
    // the installed package with no workspace resolution.
    runClean(
      path.join(isolatedBinDir, "node"),
      [
        "--input-type=module",
        "-e",
        `import assert from "node:assert/strict";
         import { createRequire } from "node:module";
         import * as currency from "arrusted/currency";
         import { createCurrencyRateStore } from "arrusted/currency/server";
         const require = createRequire(import.meta.url);
         for (const [family, surface] of [["ag-grid", "arrusted/ui"], ["ag-charts", "arrusted/canvas"]]) {
           const community = family + "-community";
           const react = family + "-react";
           const fromArrusted = createRequire(require.resolve(surface));
           const fromReact = createRequire(require.resolve(react));
           assert.equal(fromArrusted.resolve(react), require.resolve(react));
           assert.equal(fromArrusted.resolve(community), require.resolve(community));
           assert.equal(fromReact.resolve(community), require.resolve(community));
         }
         assert.equal(typeof createCurrencyRateStore, "function");
         assert.equal(currency.createCurrencyRateStore, undefined);
         const request = { sourceCurrency: "USD", targetCurrency: "USD", asOf: "2026-01-01" };
         assert.equal(currency.convertCurrency("5", [], request).amount, "5");`,
      ],
      { cwd: consumerDir },
    );

    // Initialize git commit in consumerDir so provenance + undo commit checks work realistically
    // (note: .local/ is intentionally omitted here to prove migrate & people add auto-create .local/.gitignore!)
    writeFileSync(path.join(consumerDir, ".gitignore"), "node_modules/\n.generated/\n.next/\n");
    runClean(path.join(isolatedBinDir, "git"), ["init"], { cwd: consumerDir });
    runClean(path.join(isolatedBinDir, "git"), ["config", "user.email", "dev@acme.test"], {
      cwd: consumerDir,
    });
    runClean(path.join(isolatedBinDir, "git"), ["config", "user.name", "Acme Dev"], {
      cwd: consumerDir,
    });

    mkdirSync(path.join(consumerDir, "schema"), { recursive: true });
    writeFileSync(path.join(consumerDir, "schema/app.cue"), consumerCueSchema());

    writeFileSync(
      path.join(consumerDir, "next.config.ts"),
      `import { nextAppConfig } from "arrusted/next";
export default nextAppConfig();
`,
    );

    writeFileSync(
      path.join(consumerDir, "postcss.config.mjs"),
      `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    );

    writeFileSync(
      path.join(consumerDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            lib: ["dom", "dom.iterable", "esnext"],
            allowJs: true,
            skipLibCheck: true,
            strict: true,
            noEmit: true,
            esModuleInterop: true,
            module: "esnext",
            moduleResolution: "bundler",
            resolveJsonModule: true,
            isolatedModules: true,
            jsx: "preserve",
            incremental: true,
            plugins: [{ name: "next" }],
          },
          include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
          exclude: ["node_modules"],
        },
        null,
        2,
      ),
    );

    // Write consumer server wiring + custom Next.js pages + API routes
    mkdirSync(path.join(consumerDir, "lib"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "lib/server.ts"),
      `import path from "node:path";
import { createAppAuth } from "arrusted/auth/server";
import { createAppRoutes, createGeneratedAppRuntime, ResilientPool } from "arrusted";
import { definition } from "../.generated/release/data-operations";

const releaseDirectory = path.join(process.cwd(), ".generated/release");
const databaseUrl = process.env.APP_DATABASE_URL ?? "postgres://placeholder:placeholder@127.0.0.1:5432/placeholder";
const origin = process.env.AUTH_ORIGIN ?? "http://127.0.0.1:3000";
const secret = process.env.AUTH_SECRET ?? "${authSecret}";

export const authPool = new ResilientPool({
  connectionString: databaseUrl,
  searchPath: "auth_crm",
  max: 2,
});

export const appAuth = createAppAuth({
  database: authPool,
  authSchema: "auth_crm",
  origin,
  secret,
  appId: "acme-crm",
  organizationId: "acme",
  name: "Acme CRM",
});

let cachedRuntime: ReturnType<typeof createGeneratedAppRuntime> | undefined;
export function getRuntime() {
  cachedRuntime ??= createGeneratedAppRuntime({
    databaseUrl,
    releaseDirectory,
    appId: "acme",
    customerId: "acme",
  });
  return cachedRuntime;
}

export function getRoutes() {
  return createAppRoutes({
    runtime: getRuntime(),
    definition,
    session: (headers) => appAuth.session(headers),
    origin,
    releaseDirectory,
    role: "crm_user",
  });
}
`,
    );

    mkdirSync(path.join(consumerDir, "app/api/auth/[...all]"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "app/api/auth/[...all]/route.ts"),
      `import { toNextJsHandler } from "arrusted/auth/server";
import { appAuth } from "../../../../lib/server";

export const { GET, POST } = toNextJsHandler(appAuth.auth);
`,
    );

    mkdirSync(path.join(consumerDir, "app/api/schema/active"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "app/api/schema/active/route.ts"),
      `import { getRoutes } from "../../../../lib/server";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return getRoutes().schemaActiveGET(request);
}
`,
    );

    mkdirSync(path.join(consumerDir, "app/api/records"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "app/api/records/route.ts"),
      `import { getRoutes } from "../../../lib/server";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return getRoutes().recordsGET(request);
}
`,
    );

    mkdirSync(path.join(consumerDir, "app/api/apply"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "app/api/apply/route.ts"),
      `import { getRoutes } from "../../../lib/server";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return getRoutes().applyPOST(request);
}
`,
    );

    mkdirSync(path.join(consumerDir, "app/canvas-ssr"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "app/canvas-ssr/canvas-ssr-view.tsx"),
      `"use client";

import { useMemo } from "react";
import { Canvas, createMemoryCanvasClient } from "arrusted/canvas";
import { definition } from "../../.generated/release/data-operations";

export function CanvasSsrView() {
  const client = useMemo(
    () =>
      createMemoryCanvasClient({
        definition,
        rows: { company: [], deal: [] },
        session: {
          id: "00000000-0000-4000-8000-000000000001",
          title: "SSR Smoke",
          as_of: "2026-11-27",
          layout: { units: [] },
        },
      }).client,
    [],
  );
  return <Canvas client={client} sessionId="00000000-0000-4000-8000-000000000001" />;
}
`,
    );
    writeFileSync(
      path.join(consumerDir, "app/canvas-ssr/page.tsx"),
      `import { CanvasSsrView } from "./canvas-ssr-view";

export const dynamic = "force-dynamic";

export default function CanvasSsrPage() {
  return <CanvasSsrView />;
}
`,
    );

    mkdirSync(path.join(consumerDir, "app/companies"), { recursive: true });
    writeFileSync(
      path.join(consumerDir, "app/companies/page.tsx"),
      `import { headers } from "next/headers";
import { createOperations } from "../../.generated/release/data-operations";
import { appAuth, getRuntime } from "../../lib/server";

export const dynamic = "force-dynamic";

export default async function CompaniesServerPage() {
  const { actorId } = await appAuth.session(await headers());
  const ops = createOperations(
    getRuntime().dataContext({
      actorId,
      sourceKind: "human",
      authorize: async () => {},
    }),
  );
  const companies = await ops.company.list({
    asOf: "2026-11-27",
    select: ["id", "$version", "name", "domain"],
  });
  return (
    <main className="p-6">
      <h1>Companies ({companies.length})</h1>
      <ul>
        {companies.map((c) => (
          <li key={c.id}>{c.name} - {c.domain ?? "no-domain"}</li>
        ))}
      </ul>
    </main>
  );
}
`,
    );

    writeFileSync(
      path.join(consumerDir, "app/globals.css"),
      `@import "arrusted/ui/styles.css";
@import "tailwindcss";
`,
    );

    writeFileSync(
      path.join(consumerDir, "app/layout.tsx"),
      `import type { ReactNode } from "react";
import "./globals.css";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`,
    );

    writeFileSync(path.join(consumerDir, "app/page.tsx"), consumerPageTsx("basic"));

    // 4. Commit v1 in consumer git repo, run `arrusted compile` and `arrusted migrate`
    runClean(path.join(isolatedBinDir, "git"), ["add", "-A"], { cwd: consumerDir });
    runClean(path.join(isolatedBinDir, "git"), ["commit", "-m", "v1 initial consumer app"], {
      cwd: consumerDir,
    });

    const compileOut = runClean(path.join(consumerDir, "node_modules/.bin/arrusted"), ["compile"], {
      cwd: consumerDir,
    });
    expect(compileOut).toContain("Compiled acme build-");
    const buildMeta = JSON.parse(
      readFileSync(path.join(consumerDir, ".generated/build.json"), "utf8"),
    ) as { packageVersion?: string };
    expect(buildMeta.packageVersion).toBe(expectedPackageVersion);

    const migrationEnv = {
      MIGRATION_DATABASE_URL: ownerDatabaseUrl,
      APP_DATABASE_URL: crmDatabaseUrl,
      AUTH_DATABASE_URL: crmDatabaseUrl,
      AUTH_SCHEMA: "auth_crm",
      APP_KERNEL_ROLE: "crm_user",
      RESTORE_POINTS_DIR: restoreDir,
    };
    const migrateV1Out = runClean(
      path.join(consumerDir, "node_modules/.bin/arrusted"),
      ["migrate"],
      { cwd: consumerDir, env: migrationEnv },
    );
    expect(migrateV1Out).toContain("Migration applied.");
    expect(readFileSync(path.join(consumerDir, ".local/.gitignore"), "utf8")).toBe("*\n");

    // 5. Typecheck + Next.js production build (analytics="basic", NO ag-grid-enterprise!)
    runClean(path.join(consumerDir, "node_modules/.bin/tsc"), ["--noEmit"], {
      cwd: consumerDir,
    });
    runClean(path.join(consumerDir, "node_modules/.bin/next"), ["build"], {
      cwd: consumerDir,
      env: { NODE_ENV: "production" },
    });

    const setRoles = (email: string, ...roles: string[]) =>
      runClean(
        path.join(consumerDir, "node_modules/.bin/arrusted"),
        [
          "auth",
          "people",
          "set-role",
          email,
          "--org",
          "acme",
          "--schema",
          "auth_crm",
          ...roles.flatMap((role) => ["--role", role]),
        ],
        { cwd: consumerDir, env: { AUTH_DATABASE_URL: crmDatabaseUrl } },
      );

    async function activeRoles(email: string) {
      const db = new Pool({ connectionString: ownerDatabaseUrl });
      try {
        const result = await db.query<{ role: string }>(
          `select k.role from public.kernel_actor_membership k
           join auth_crm."user" u on u.id=k.actor_id
           where k.principal_name=$1 and k.customer_id='acme' and k.active and u.email=$2
           order by k.role`,
          [crmRole, email],
        );
        return result.rows.map(({ role }) => role);
      } finally {
        await db.end();
      }
    }

    // 6. Boot the built Next.js server and exercise closed sign-up, people add/remove,
    //    /api/schema/active, /api/apply, /api/records, and Server Component /companies!
    const port = await allocateFreePort();
    const origin = `http://127.0.0.1:${port}`;
    const nextProc = spawn(
      path.join(consumerDir, "node_modules/.bin/next"),
      ["start", "-p", String(port), "-H", "127.0.0.1"],
      {
        cwd: consumerDir,
        env: makeCleanEnvironment({
          NODE_ENV: "production",
          APP_DATABASE_URL: crmDatabaseUrl,
          AUTH_ORIGIN: origin,
          AUTH_SECRET: authSecret,
        }),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    try {
      await waitForServer(origin, nextProc);

      // Closed sign-up by default: public sign-up endpoint is disabled
      const openSignUpRes = await fetch(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: "intruder@acme.test",
          password: "Password1234!",
          name: "Intruder",
        }),
      });
      expect(openSignUpRes.ok).toBe(false);

      // Provision Alice via `arrusted auth people add` (secret written to 0600 auth_crm--alice@acme.test.txt)
      const addOut = runClean(
        path.join(consumerDir, "node_modules/.bin/arrusted"),
        [
          "auth",
          "people",
          "add",
          "alice@acme.test",
          "--name",
          "Alice Acme",
          "--org",
          "acme",
          "--schema",
          "auth_crm",
        ],
        {
          cwd: consumerDir,
          env: { AUTH_DATABASE_URL: crmDatabaseUrl },
        },
      );
      const aliceCredMatch = /Temporary password written to (.+)/.exec(addOut);
      expect(aliceCredMatch?.[1]).toBeDefined();
      const aliceCredPath = aliceCredMatch![1]!.trim();
      expect(path.relative(consumerDir, aliceCredPath)).toMatch(
        /^\.local\/credentials\/auth_crm--[a-z0-9._-]+-[0-9a-f]{8}--alice@acme\.test\.txt$/,
      );
      const alicePassword = readFileSync(aliceCredPath, "utf8").trim();
      expect(alicePassword.length).toBeGreaterThanOrEqual(16);
      expect(addOut).not.toContain(alicePassword);
      expect(statSync(aliceCredPath).mode & 0o777).toBe(0o600);

      // Provision Bob: secret is written to a 0600 file and never echoed to stdout
      const bobAddOut = runClean(
        path.join(consumerDir, "node_modules/.bin/arrusted"),
        [
          "auth",
          "people",
          "add",
          "bob@acme.test",
          "--name",
          "Bob Acme",
          "--role",
          "observer",
          "--org",
          "acme",
          "--schema",
          "auth_crm",
        ],
        {
          cwd: consumerDir,
          env: { AUTH_DATABASE_URL: crmDatabaseUrl },
        },
      );
      const bobCredMatch = /Temporary password written to (.+)/.exec(bobAddOut);
      expect(bobCredMatch?.[1]).toBeDefined();
      const bobCredPath = bobCredMatch![1]!.trim();
      expect(path.relative(consumerDir, bobCredPath)).toMatch(
        /^\.local\/credentials\/auth_crm--[a-z0-9._-]+-[0-9a-f]{8}--bob@acme\.test\.txt$/,
      );
      const bobPassword = readFileSync(bobCredPath, "utf8").trim();
      expect(bobPassword.length).toBeGreaterThanOrEqual(16);
      expect(bobAddOut).not.toContain(bobPassword);
      expect(statSync(bobCredPath).mode & 0o777).toBe(0o600);
      const bobSignInRes = await fetch(`${origin}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: "bob@acme.test",
          password: bobPassword,
        }),
      });
      expect(bobSignInRes.status).toBe(200);

      expect(await activeRoles("bob@acme.test")).toEqual(["observer"]);
      expect(() =>
        runClean(
          path.join(consumerDir, "node_modules/.bin/arrusted"),
          [
            "auth",
            "people",
            "add",
            "other@acme.test",
            "--org",
            "other",
            "--schema",
            "auth_crm",
            "--role",
            "observer",
          ],
          { cwd: consumerDir, env: { AUTH_DATABASE_URL: crmDatabaseUrl } },
        ),
      ).toThrow(/outside the configured organization/);
      expect(() => setRoles("bob@acme.test", "unknown")).toThrow(
        /declared in the active.*Member .*unknown.*people set-role/,
      );
      expect(await activeRoles("bob@acme.test")).toEqual(["observer"]);
      // Imported accounts may have addresses differing only by case.
      const accounts = new Pool({ connectionString: ownerDatabaseUrl });
      try {
        await accounts.query(
          `update auth_crm."user" set email='BOB@acme.test' where email='alice@acme.test'`,
        );
        expect(() => setRoles("bob@acme.test", "crm_user", "observer")).toThrow(
          /more than one row/,
        );
        expect(await activeRoles("bob@acme.test")).toEqual(["observer"]);
        expect(await activeRoles("BOB@acme.test")).toEqual(["crm_user"]);
        await accounts.query(
          `update auth_crm."user" set email='alice@acme.test' where email='BOB@acme.test'`,
        );
        // A concurrent grant commits while the replacement waits on the same key.
        const owner = await accounts.connect();
        try {
          await owner.query("begin");
          await owner.query(
            `insert into public.kernel_actor_membership
               (principal_name,app_id,customer_id,actor_id,role,actor_kind,active,fence_generation)
             select principal_name,app_id,customer_id,actor_id,'crm_user','human',true,1
             from public.kernel_actor_membership where principal_name=$1 and role='observer'
               and actor_id=(select id from auth_crm."user" where email='bob@acme.test')`,
            [crmRole],
          );
          const replacement = accounts
            .query(
              `update auth_crm.member set arrusted_roles=array['crm_user']
             where "userId"=(select id from auth_crm."user" where email='bob@acme.test')`,
            )
            .catch((error: Error) => error);
          await expect
            .poll(
              async () =>
                (
                  await owner.query(
                    "select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))",
                  )
                ).rowCount,
            )
            .toBeGreaterThan(0);
          await owner.query("commit");
          expect(await replacement).toMatchObject({
            message: expect.stringMatching(/externally managed roles/),
          });
        } finally {
          owner.release(true);
        }
        expect(() => setRoles("bob@acme.test", "observer")).toThrow(/externally managed roles/);
        expect(await activeRoles("bob@acme.test")).toEqual(["crm_user", "observer"]);
        // Role keys do not include actor kind. A different owner cannot be overwritten.
        await accounts.query(
          `update public.kernel_actor_membership set actor_kind='agent', active=false, fence_generation=2
           where principal_name=$1 and role='crm_user'
           and actor_id=(select id from auth_crm."user" where email='bob@acme.test')`,
          [crmRole],
        );
        expect(() => setRoles("bob@acme.test", "crm_user")).toThrow(/externally managed roles/);
        expect(await activeRoles("bob@acme.test")).toEqual(["observer"]);
        await accounts.query(
          `delete from public.kernel_actor_membership where principal_name=$1 and role='crm_user'
           and actor_id=(select id from auth_crm."user" where email='bob@acme.test')`,
          [crmRole],
        );
      } finally {
        await accounts.end();
      }
      setRoles("bob@acme.test", "observer", "crm_user");
      expect(await activeRoles("bob@acme.test")).toEqual(["crm_user", "observer"]);
      runClean(path.join(consumerDir, "node_modules/.bin/arrusted"), ["migrate"], {
        cwd: consumerDir,
        env: migrationEnv,
      });
      expect(await activeRoles("bob@acme.test")).toEqual(["crm_user", "observer"]);

      // Verify .local/.gitignore excludes restore-points & credentials from git status
      const gitPorcelain = runClean(path.join(isolatedBinDir, "git"), ["status", "--porcelain"], {
        cwd: consumerDir,
      });
      expect(gitPorcelain).not.toContain(".local");

      // Sign in as Alice
      const signInRes = await fetch(`${origin}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          email: "alice@acme.test",
          password: alicePassword,
        }),
      });
      expect(signInRes.status).toBe(200);
      const rawSetCookie = signInRes.headers.getSetCookie
        ? signInRes.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .join("; ")
        : (signInRes.headers.get("set-cookie") ?? "");
      expect(rawSetCookie).toContain("better-auth");

      // GET /api/schema/active
      const schemaRes = await fetch(`${origin}/api/schema/active`, {
        headers: { cookie: rawSetCookie },
      });
      expect(schemaRes.status).toBe(200);
      const schemaPayload = (await schemaRes.json()) as {
        schema: { models: Array<{ id: string }> };
      };
      expect(schemaPayload.schema.models.map((m) => m.id)).toEqual(["company", "deal"]);

      // POST /api/apply (create "Acme Labs" as EditableRowVersionGrid submits it)
      const applyRes = await fetch(`${origin}/api/apply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: rawSetCookie,
          origin,
        },
        body: JSON.stringify({
          app_id: "acme",
          customer_id: "acme",
          actor_id: "client-placeholder",
          source_kind: "user",
          change_type_id: "manual_edit",
          idempotency_key: "clean-machine-create-1",
          writes: [
            {
              model_id: "company",
              effective_start: "2026-11-27",
              values: {
                name: { type: "text", value: "Acme Labs" },
                domain: { type: "text", value: "acme.example" },
              },
            },
          ],
        }),
      });
      expect(applyRes.status).toBe(200);

      // GET /api/records
      const recordsRes = await fetch(`${origin}/api/records?model_id=company&as_of=2026-11-27`, {
        headers: { cookie: rawSetCookie },
      });
      expect(recordsRes.status).toBe(200);
      const records = (await recordsRes.json()) as Array<{
        record_id: string;
        values: Record<string, { type: string; value: string }>;
      }>;
      expect(records).toHaveLength(1);
      expect(records[0]?.values.name?.value).toBe("Acme Labs");

      // GET /companies Server Component (proves generated data-operations.ts works in RSC!)
      const companiesHtmlRes = await fetch(`${origin}/companies`, {
        headers: { cookie: rawSetCookie },
      });
      expect(companiesHtmlRes.status).toBe(200);
      const companiesHtml = await companiesHtmlRes.text();
      expect(companiesHtml).toContain("Acme Labs");

      // GET /canvas-ssr (proves direct <Canvas /> mount without ssr: false renders 200 in Next.js SSR!)
      const canvasSsrRes = await fetch(`${origin}/canvas-ssr`);
      expect(canvasSsrRes.status).toBe(200);
      const canvasSsrHtml = await canvasSsrRes.text();
      expect(canvasSsrHtml).not.toContain("document is not defined");

      setRoles("alice@acme.test", "observer");
      expect(await activeRoles("alice@acme.test")).toEqual(["observer"]);
      // `arrusted auth people remove` revokes session & kernel membership immediately
      const removeOut = runClean(
        path.join(consumerDir, "node_modules/.bin/arrusted"),
        ["auth", "people", "remove", "alice@acme.test", "--org", "acme", "--schema", "auth_crm"],
        {
          cwd: consumerDir,
          env: { AUTH_DATABASE_URL: crmDatabaseUrl },
        },
      );
      expect(removeOut).toContain("Removed alice@acme.test");
      expect(await activeRoles("alice@acme.test")).toEqual([]);

      const afterRemoveRes = await fetch(
        `${origin}/api/records?model_id=company&as_of=2026-11-27`,
        { headers: { cookie: rawSetCookie } },
      );
      expect([401, 403]).toContain(afterRemoveRes.status);
    } finally {
      nextProc.kill("SIGTERM");
    }

    // 7. Re-add Alice, evolve schema additively (v2), migrate, then undo back to v1!
    runClean(
      path.join(consumerDir, "node_modules/.bin/arrusted"),
      ["auth", "people", "add", "alice@acme.test", "--org", "acme", "--schema", "auth_crm"],
      { cwd: consumerDir, env: { AUTH_DATABASE_URL: crmDatabaseUrl } },
    );

    writeFileSync(
      path.join(consumerDir, "schema/app.cue"),
      consumerCueSchema(',\n        {id: "linkedin_url", label: "LinkedIn", type: "text"}'),
    );
    runClean(path.join(isolatedBinDir, "git"), ["add", "schema/app.cue"], { cwd: consumerDir });
    runClean(path.join(isolatedBinDir, "git"), ["commit", "-m", "v2 add linkedin_url"], {
      cwd: consumerDir,
    });

    runClean(path.join(consumerDir, "node_modules/.bin/arrusted"), ["compile"], {
      cwd: consumerDir,
    });
    const migrateV2Out = runClean(
      path.join(consumerDir, "node_modules/.bin/arrusted"),
      ["migrate"],
      { cwd: consumerDir, env: migrationEnv },
    );
    expect(migrateV2Out).toContain("Migration applied.");
    expect(await activeRoles("alice@acme.test")).toEqual(["crm_user"]);
    expect(await activeRoles("bob@acme.test")).toEqual(["crm_user", "observer"]);

    // An inactive, externally managed default must not suppress an explicit role.
    setRoles("alice@acme.test", "observer");
    const grants = new Pool({ connectionString: ownerDatabaseUrl });
    try {
      const retired = await grants.query(
        `update public.kernel_actor_membership set fence_generation=1
         where principal_name=$1 and role='crm_user' and not active
           and actor_id=(select id from auth_crm."user" where email='alice@acme.test')`,
        [crmRole],
      );
      expect(retired.rowCount).toBe(1);
    } finally {
      await grants.end();
    }

    // Revert CUE schema back to v1 commit & run `arrusted migrate:undo`
    runClean(path.join(isolatedBinDir, "git"), ["checkout", "HEAD~1", "--", "schema/app.cue"], {
      cwd: consumerDir,
    });
    runClean(path.join(isolatedBinDir, "git"), ["commit", "-m", "revert to v1 schema"], {
      cwd: consumerDir,
    });
    runClean(path.join(consumerDir, "node_modules/.bin/arrusted"), ["compile"], {
      cwd: consumerDir,
    });
    const undoOut = runClean(
      path.join(consumerDir, "node_modules/.bin/arrusted"),
      ["migrate:undo", "--accept-data-loss"],
      { cwd: consumerDir, env: migrationEnv },
    );
    expect(undoOut).toContain("Database and applied-schema record restored");
    expect(await activeRoles("alice@acme.test")).toEqual(["observer"]);
    expect(await activeRoles("bob@acme.test")).toEqual(["crm_user", "observer"]);

    // 8. Prove `analytics="advanced"` tier:
    //    - Install ag-grid-enterprise into consumer app
    //    - Without NEXT_PUBLIC_AG_GRID_LICENSE_KEY, `next build` fails closed in production!
    //    - With NEXT_PUBLIC_AG_GRID_LICENSE_KEY set, `tsc --noEmit` & `next build` succeed!
    runClean(
      path.join(isolatedBinDir, "bun"),
      ["add", "--exact", `ag-grid-enterprise@${rootCatalog["ag-grid-enterprise"]}`],
      { cwd: consumerDir },
    );

    writeFileSync(path.join(consumerDir, "app/page.tsx"), consumerPageTsx("advanced"));

    runClean(path.join(consumerDir, "node_modules/.bin/tsc"), ["--noEmit"], {
      cwd: consumerDir,
    });

    expect(() =>
      runClean(path.join(consumerDir, "node_modules/.bin/next"), ["build"], {
        cwd: consumerDir,
        env: { NODE_ENV: "production", NEXT_PUBLIC_AG_GRID_LICENSE_KEY: "" },
      }),
    ).toThrow(/NEXT_PUBLIC_AG_GRID_LICENSE_KEY/);

    runClean(path.join(consumerDir, "node_modules/.bin/next"), ["build"], {
      cwd: consumerDir,
      env: {
        NODE_ENV: "production",
        NEXT_PUBLIC_AG_GRID_LICENSE_KEY: "test-production-license-key",
      },
    });
  },
  240_000,
);

async function dropFixtureDatabase(db: string) {
  await adminPool.query(`drop database "${db}" with (force)`);
  const { rows: roles } = await adminPool.query<{ rolname: string }>(
    "select rolname from pg_roles where starts_with(rolname, $1)",
    [`${db}_`],
  );
  for (const { rolname } of roles) {
    await adminPool.query(`drop role if exists "${rolname.replaceAll('"', '""')}"`);
  }
}

suite("packed single-role app reads linked records past the first page", async () => {
  const cwd = path.join(scratchRoot, "linked");
  mkdirSync(path.join(cwd, "schema"), { recursive: true });
  const catalog = packageCatalog();
  installFirstRunTarballs(cwd, {
    name: "linked-consumer",
    private: true,
    dependencies: { "better-auth": catalog["better-auth"], pg: catalog.pg },
  });
  writeFileSync(path.join(cwd, "schema/app.cue"), consumerCueSchema("", false));
  const cli = path.join(cwd, "node_modules/.bin/arrusted");
  runClean(cli, ["compile"], { cwd });

  const db = database + "_linked";
  const owner = new URL(ownerDatabaseUrl);
  owner.pathname = "/" + db;
  const app = new URL(owner);
  app.username = db + "_app";
  app.password = rolePassword;
  const env = {
    APP_DATABASE_URL: app.href,
    BETTER_AUTH_SECRET: authSecret,
    BETTER_AUTH_URL: "http://localhost:3000",
  };
  await adminPool.query(`create database "${db}"`);
  try {
    runClean(cli, ["migrate"], { cwd, env: { ...env, MIGRATION_DATABASE_URL: owner.href } });
    runClean(cli, ["auth", "people", "add", "reader@acme.test", "--org", "acme"], { cwd, env });
    runClean(
      "bun",
      [
        "-e",
        `
      import assert from "node:assert/strict";
      import { Client } from "pg";
      import { createGeneratedAppRuntime } from "arrusted/server";
      import { createOperations } from "./.generated/release/data-operations";
      const databaseUrl = process.env.APP_DATABASE_URL;
      const auth = new Client({ connectionString: databaseUrl });
      await auth.connect();
      const { rows: [actor] } = await auth.query('select id from public."user"');
      await auth.end();
      const runtime = createGeneratedAppRuntime({
        databaseUrl, appId: "acme", customerId: "acme", releaseDirectory: ".generated/release",
      });
      try {
        const ops = createOperations(runtime.dataContext({
          actorId: actor.id, sourceKind: "user", authorize: async () => {},
        }));
        const asOf = "2026-11-27";
        // Small independent fixture groups keep this a pagination check, not a timeout benchmark.
        for (let start = 0; start < 150; start += 25) {
          const writes = Array.from({ length: 25 }, (_, i) => {
            const name = "Example " + (start + i);
            const company = ops.company.writes.create({ name });
            return [company, ops.deal.writes.create({ title: name, company })];
          }).flat();
          await ops.apply({ writes, effectiveStart: asOf, idempotencyKey: "group-" + start });
        }
        const query = { asOf, select: ["id", "title", "company"] };
        assert.equal((await ops.deal.list(query)).length, 50);
        const deals = await ops.deal.listAll(query);
        const companies = await ops.company.listAll({ asOf, select: ["id", "name"] });
        const names = new Map(companies.map(row => [row.id, row.name]));
        assert.equal(names.size, 150);
        assert.equal(deals.length, 150);
        assert.equal(new Set(deals.map(row => row.title)).size, 150);
        for (const deal of deals) assert.equal(names.get(deal.company.value), deal.title);
      } finally {
        await runtime.close();
      }
    `,
      ],
      { cwd, env },
    );
  } finally {
    await dropFixtureDatabase(db);
  }
});

browserSuite(
  "first-run browser: the installed Notebook supports drafts, approval, and teammate promotion",
  async () => {
    const launcher = path.join(scratchRoot, "launcher");
    const notebook = path.join(scratchRoot, "notebook");
    mkdirSync(launcher);
    installFirstRunTarballs(launcher, { name: "first-run-launcher", private: true });
    runClean(
      path.join(launcher, "node_modules/.bin/arrusted"),
      [
        "create",
        notebook,
        "--name",
        "Notebook",
        "--brief",
        "Track notes",
        "--agent",
        "codex",
        "--deploy",
        "no",
        "--no-git",
      ],
      { cwd: launcher },
    );
    installFirstRunTarballs(
      notebook,
      JSON.parse(readFileSync(path.join(notebook, "package.json"), "utf8")),
    );

    // Reuse this journey for a custom policy without a second Next build in CI.
    const approver = process.env.ARRUSTED_TEST_CUSTOM_ROLES === "1" ? "crm_user" : "approver";
    if (approver !== "approver") {
      const schema = path.join(notebook, "schema/app.cue");
      const host = path.join(notebook, "app/data/canvas.ts");
      writeFileSync(schema, readFileSync(schema, "utf8").replaceAll('"approver"', '"crm_user"'));
      writeFileSync(
        host,
        readFileSync(host, "utf8").replace('approver: "approver"', 'crm_user: "approver"'),
      );
    }
    const notebookDb = `${database}_notebook`;
    const notebookRole = `${notebookDb}_app`;
    const migrationUrl = new URL(ownerDatabaseUrl);
    migrationUrl.pathname = `/${notebookDb}`;
    const runtimeUrl = new URL(migrationUrl);
    runtimeUrl.username = notebookRole;
    runtimeUrl.password = rolePassword;
    const port = await allocateFreePort();
    const origin = `http://127.0.0.1:${port}`;
    const runtimeEnv = {
      NODE_ENV: "production",
      APP_DATABASE_URL: runtimeUrl.toString(),
      APP_TIME_ZONE: workspaceZone,
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: authSecret,
    };

    await adminPool.query(`create database "${notebookDb}"`);
    try {
      runClean("bun", ["run", "compile"], { cwd: notebook });
      runClean("bun", ["run", "migrate"], {
        cwd: notebook,
        env: { ...runtimeEnv, MIGRATION_DATABASE_URL: migrationUrl.toString() },
      });
      const email = "owner@notebook.test";
      const teammateEmail = "teammate@notebook.test";
      const provision = (personEmail: string, roleFlags: string[] = []) => {
        const out = runClean(
          "bun",
          ["run", "people", "add", personEmail, "--org", "notebook", ...roleFlags],
          {
            cwd: notebook,
            env: runtimeEnv,
          },
        );
        const match = /Temporary password written to (.+)/.exec(out);
        expect(match?.[1]).toBeDefined();
        const credPath = match![1]!.trim();
        expect(path.relative(notebook, credPath)).toMatch(
          new RegExp(
            `^\\.local/credentials/public--[a-z0-9._-]+-[0-9a-f]{8}--${personEmail.replaceAll(".", "\\.")}\\.txt$`,
          ),
        );
        return readFileSync(credPath, "utf8").trim();
      };
      const password = provision(email, ["--name", "Morgan", "--role", approver]);
      const teammate = {
        email: teammateEmail,
        password: provision(teammateEmail),
        setRole(role: "approver" | "viewer" | "member") {
          runClean(
            "bun",
            [
              "run",
              "people",
              "set-role",
              teammateEmail,
              "--org",
              "notebook",
              "--role",
              role === "approver" ? approver : role,
            ],
            { cwd: notebook, env: runtimeEnv },
          );
        },
      };
      runClean("bun", ["run", "build"], { cwd: notebook, env: runtimeEnv });

      const server = spawn(
        path.join(notebook, "node_modules/.bin/next"),
        ["start", "-p", String(port), "-H", "127.0.0.1"],
        {
          cwd: notebook,
          env: makeCleanEnvironment(runtimeEnv),
          stdio: ["ignore", "ignore", "pipe"],
        },
      );
      try {
        await waitForServer(origin, server);
        const signUp = await fetch(`${origin}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({
            email: "visitor@notebook.test",
            password: randomUUID(),
            name: "Uninvited visitor",
          }),
        });
        expect(await signUp.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });
        await verifyFirstRun(
          origin,
          email,
          password,
          teammate,
          (actorId) => {
            runClean("bun", ["-e", reviewFixture], {
              cwd: notebook,
              env: { ...runtimeEnv, REVIEW_OWNER_ID: actorId },
            });
          },
          (actorId, asOf, recordId) =>
            JSON.parse(
              runClean("bun", ["-e", publishedNoteFixture], {
                cwd: notebook,
                env: {
                  ...runtimeEnv,
                  REVIEW_OWNER_ID: actorId,
                  NOTE_AS_OF: asOf,
                  NOTE_ID: recordId,
                },
              }),
            ),
          (actorId, original, asOf, recordId, title) =>
            JSON.parse(
              runClean("bun", ["-e", reviseNoteFixture], {
                cwd: notebook,
                env: {
                  ...runtimeEnv,
                  REVIEW_OWNER_ID: actorId,
                  REVISION: JSON.stringify({ original, asOf, recordId, title }),
                },
              }),
            ),
        );
      } finally {
        if (server.exitCode === null && server.signalCode === null) {
          const stopped = once(server, "exit");
          server.kill("SIGTERM");
          await stopped;
        }
      }
    } finally {
      await dropFixtureDatabase(notebookDb);
    }
  },
  240_000,
);
