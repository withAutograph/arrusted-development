// Run with node packages/modules/editable-grid/__tests__/browser/check.mjs.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

const fixture = "packages/modules/editable-grid/__tests__/browser/";
const cacheDir = await mkdtemp(join(tmpdir(), "grid-editor-browser-"));
const server = await createServer({
  configFile: fileURLToPath(new URL("../../../../vite.config.ts", import.meta.url)),
  cacheDir,
  optimizeDeps: { entries: [`${fixture}index.html`] },
  server: { host: "127.0.0.1", port: 0, hmr: false },
});
try {
  await server.listen();
  const browser = await chromium.launch({ channel: process.env.GRID_TEST_BROWSER ?? "chrome" });
  try {
    for (const tier of ["basic", "advanced"]) {
      const page = await browser.newPage();
      try {
        page.setDefaultTimeout(20_000);
        const pageErrors = [];
        page.on("pageerror", (error) => pageErrors.push(error.message));
        const url = server.resolvedUrls.local[0];
        const fixtureUrl = new URL(fixture + (tier === "advanced" ? "?advanced" : ""), url);
        await page.goto(fixtureUrl.href, {
          waitUntil: "domcontentloaded",
          timeout: 120_000,
        });
        await checkToolbar(page);
        await page.reload({ waitUntil: "domcontentloaded" });
        await checkBaseVersion(page);
        fixtureUrl.searchParams.set("paste", "");
        await page.goto(fixtureUrl.href, { waitUntil: "domcontentloaded" });
        await checkColumnPaste(page);
        assert.deepEqual(pageErrors, []);
        console.log(`Hosted editor in ${tier}: passed`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
  await rm(cacheDir, { recursive: true, force: true });
}

async function checkToolbar(page) {
  const cell = (row, field) => page.locator(`[row-id="${row}"] [col-id="${field}"]`);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const status = (name) => page.getByRole("status", { name, exact: true });
  const input = (label = "Quantity") => page.getByRole("textbox", { name: label, exact: true });
  const quantity = cell("Bravo", "quantity");
  const reserve = cell("Bravo", "reserve");
  const assertStroke = (row, field, visible) =>
    page.waitForFunction(
      ({ row, field, visible }) => {
        const element = document.querySelector(`[row-id="${row}"] [col-id="${field}"]`);
        const shadow = element && getComputedStyle(element).boxShadow;
        return !!shadow && (shadow !== "none") === visible;
      },
      { row, field, visible },
    );
  const assertActive = async (row, field, draft, valid) => {
    await page.waitForFunction(
      ({ row, field, draft, valid }) => {
        const edit = JSON.parse(
          document.querySelector('output[aria-label="Active draft"]').textContent,
        );
        return (
          edit?.rowKey === row &&
          edit.fieldId === field &&
          edit.draft === draft &&
          edit.valid === valid
        );
      },
      { row, field, draft, valid },
    );
  };

  await quantity.waitFor();
  await assertStroke("Bravo", "quantity", true);
  await assertStroke("Locked", "quantity", false);
  await assertStroke("Bravo", "name", false);
  await button("Switch mode").click();
  await assertStroke("Bravo", "quantity", false);
  await quantity.dblclick();
  assert.equal(await input().count(), 0);
  await button("Switch mode").click();
  await button("Switch highlight").click();
  await assertStroke("Bravo", "quantity", false);
  await button("Switch highlight").click();

  await quantity.click();
  await input().fill("25");
  await input().press("Enter");
  await quantity.locator('button[aria-label="Revert"]').waitFor({ state: "attached" });
  await quantity.click();
  for (const invalid of ["-", "", "101"]) {
    await input().fill(invalid);
    await assertActive("Bravo", "quantity", invalid, false);
    assert.equal(await button("Save").isDisabled(), true);
    assert.equal(await button("Discard").isEnabled(), true);
    await input().press("Enter");
    assert.equal(await input().inputValue(), invalid);
  }
  await input().press("Escape");
  assert.equal(await input().count(), 0);
  assert.match(await quantity.textContent(), /25/);

  await quantity.click();
  await input().fill("101");
  await assertActive("Bravo", "quantity", "101", false);
  const quantityError = page
    .getByRole("alert")
    .filter({ hasText: "Quantity exceeds the row limit." });
  await quantityError.waitFor({ state: "attached" });
  assert.equal(await input().getAttribute("aria-invalid"), "true");
  await button("Raise limit").click();
  // The new row context makes the same typed value valid without another input event.
  await assertActive("Bravo", "quantity", "101", true);
  assert.equal(await input().getAttribute("aria-invalid"), null);
  assert.equal(await quantityError.count(), 0);
  await button("Save").click();
  await page.waitForFunction(
    () => document.querySelector('output[aria-label="Saves"]').textContent !== "[]",
  );
  const saves = JSON.parse(await status("Saves").textContent());
  assert.equal(saves.length, 1);
  assert.deepEqual(
    saves[0].map(({ rowKey, fieldId, value }) => [rowKey, fieldId, value]),
    [["Bravo", "quantity", { type: "number", value: "101" }]],
  );
  assert.equal(await status("Stages").textContent(), "2");
  assert.equal(await input().count(), 0);

  await quantity.click();
  await input().fill("108");
  await assertActive("Bravo", "quantity", "108", true);
  await button("Lower limit").click();
  await assertActive("Bravo", "quantity", "108", false);
  assert.equal(await input().getAttribute("aria-invalid"), "true");
  await quantityError.waitFor({ state: "attached" });
  await input().press("Enter");
  assert.equal(await input().inputValue(), "108");
  assert.equal(await status("Stages").textContent(), "2");

  await button("Raise limit").click();
  await assertActive("Bravo", "quantity", "108", true);
  assert.equal(await input().getAttribute("aria-invalid"), null);
  assert.equal(await quantityError.count(), 0);
  await input().press("Enter");
  await quantity.locator('button[aria-label="Revert"]').waitFor({ state: "attached" });
  assert.match(await quantity.textContent(), /108/);
  assert.equal(await input().count(), 0);

  await quantity.click();
  await input().fill("32");
  await input().press("Enter");
  await quantity.locator('button[aria-label="Revert"]').waitFor({ state: "attached" });
  await button("Toggle stage hold").click();
  await reserve.click();
  await input("Reserve").fill("8");
  await input("Reserve").press("Enter");
  await page.waitForFunction(
    () => document.querySelector('output[aria-label="Stages in flight"]').textContent === "1",
  );
  await quantity.click();
  await input().fill("bad");
  await button("Discard").click();
  assert.equal(await input().count(), 0);
  assert.equal(await status("Active draft").textContent(), "null");
  await reserve.filter({ hasText: /^5$/ }).waitFor();
  // The previous stage is still waiting. Its projected value must not
  // suppress this new edit of the same cell and value.
  await reserve.click();
  await input("Reserve").fill("8");
  await input("Reserve").press("Enter");
  await page.waitForFunction(
    () => document.querySelector('output[aria-label="Stages in flight"]').textContent === "2",
  );
  await button("Discard").click();
  await button("Toggle stage hold").click();
  await page.waitForFunction(
    () => document.querySelector('output[aria-label="Stages in flight"]').textContent === "0",
  );
  assert.equal((await quantity.textContent()).trim(), "101");
  await reserve.filter({ hasText: /^5$/ }).waitFor();
  assert.equal(await button("Save").isDisabled(), true);
  assert.equal(await status("Stages").textContent(), "6");

  // Switch editor owners across rows and within the same row. Old cleanup
  // must leave both of the new editors' drafts attached.
  await quantity.click();
  await input().fill("-");
  await cell("Alpha", "quantity").click();
  await input().fill("33");
  await assertActive("Alpha", "quantity", "33", true);
  await cell("Alpha", "reserve").click();
  await input("Reserve").fill("");
  await assertActive("Alpha", "reserve", "", true);
  await input("Reserve").press("Escape");
  await button("Discard").click();

  await page.locator('.ag-header-cell[col-id="name"]').getByText("Name", { exact: true }).click();
  await page.waitForFunction(() => {
    const row = (id) => document.querySelector(`.ag-center-cols-container [row-id="${id}"]`);
    return (
      document.querySelector('.ag-header-cell[col-id="name"][aria-sort="ascending"]') &&
      Number(row("Alpha")?.getAttribute("aria-rowindex")) <
        Number(row("Bravo")?.getAttribute("aria-rowindex"))
    );
  });

  await quantity.click();
  await input().fill("21");
  await input().press("Enter");
  await reserve.click();
  await input("Reserve").fill("7");
  await input("Reserve").press("Enter");
  await quantity.hover();
  await quantity.getByRole("button", { name: "Revert" }).click();
  assert.equal(await status("Reverts").textContent(), "1");
  assert.equal((await quantity.textContent()).trim(), "101");
  assert.match(await reserve.textContent(), /7/);
  assert.equal(await input().count(), 0);
  await quantity.click();
  await input().waitFor();
  await input().press("Escape");

  await button("Switch click mode").click();
  await quantity.click();
  assert.equal(await input().count(), 0);
  await quantity.dblclick();
  await input().fill("22");
  await input().press("Enter");
  await quantity.hover();
  await quantity.getByRole("button", { name: "Revert" }).click();
  assert.equal(await status("Reverts").textContent(), "2");
  assert.equal((await quantity.textContent()).trim(), "101");
  assert.match(await reserve.textContent(), /7/);
  assert.equal(await input().count(), 0);
}

async function checkBaseVersion(page) {
  const cell = (field) => page.locator(`[row-id="Bravo"] [col-id="${field}"]`);
  const input = (label) => page.getByRole("textbox", { name: label, exact: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const draft = page.getByRole("status", { name: "Active draft" });
  const saves = page.getByRole("status", { name: "Saves" });
  const conflicts = page.getByRole("status", { name: "Version conflicts" });
  const revert = (field) => cell(field).getByRole("button", { name: "Revert" });
  const quantity = cell("quantity");

  await quantity.click();
  await input("Quantity").fill("31");
  await button("Refresh Alpha").click();
  await button("Refresh Bravo").click();
  assert.equal(await input("Quantity").inputValue(), "31");
  await draft.filter({ hasText: '"baseVersion":"Bravo-v1"' }).waitFor();
  await button("Save").click();
  await conflicts.filter({ hasText: /^1$/ }).waitFor();
  assert.equal(await saves.textContent(), "[]");

  await cell("reserve").click();
  await input("Reserve").fill("8");
  await draft.filter({ hasText: '"baseVersion":"Bravo-v1"' }).waitFor();
  await input("Reserve").press("Enter");
  await revert("reserve").waitFor({ state: "attached" });
  await quantity.hover();
  await revert("quantity").click();
  await quantity.filter({ hasText: /^40$/ }).waitFor();
  await button("Save").click();
  await conflicts.filter({ hasText: /^2$/ }).waitFor();
  assert.equal(await saves.textContent(), "[]");
  await cell("reserve").hover();
  await revert("reserve").click();

  await quantity.click();
  await input("Quantity").fill("41");
  await draft.filter({ hasText: '"baseVersion":"Bravo-v1+"' }).waitFor();
  await button("Save").click();
  await saves.filter({ hasText: '"baseVersion":"Bravo-v1+"' }).waitFor();
  await quantity.filter({ hasText: /^41$/ }).waitFor();
  assert.equal(JSON.parse(await saves.textContent())[0][0].baseVersion, "Bravo-v1+");

  await quantity.click();
  await input("Quantity").fill("42");
  await draft.filter({ hasText: '"baseVersion":"Bravo-v1++"' }).waitFor();
  await input("Quantity").press("Enter");
  await revert("quantity").waitFor({ state: "attached" });
  await button("Refresh Bravo").click();
  await button("Discard").click();
  await quantity.filter({ hasText: /^40$/ }).waitFor();
  await quantity.click();
  await input("Quantity").fill("43");
  await draft.filter({ hasText: '"baseVersion":"Bravo-v1+++"' }).waitFor();
  await button("Save").click();
  await saves.filter({ hasText: '"baseVersion":"Bravo-v1+++"' }).waitFor();
  await quantity.filter({ hasText: /^43$/ }).waitFor();
  assert.equal(JSON.parse(await saves.textContent())[1][0].baseVersion, "Bravo-v1+++");
}

async function checkColumnPaste(page) {
  const cell = (row, field = "quantity") => page.locator(`[row-id="${row}"] [col-id="${field}"]`);
  const input = page.getByRole("textbox", { name: "Quantity", exact: true });
  const pastes = page.getByRole("status", { name: "Pastes", exact: true });
  const quantityHeader = page.locator('.ag-header-cell[col-id="quantity"]');
  const paste = (target, text) =>
    target.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      return element.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    }, text);

  await quantityHeader.getByText("Quantity", { exact: true }).click();
  await quantityHeader.getByText("Quantity", { exact: true }).click();
  await page.locator('.ag-header-cell[col-id="name"] .ag-header-cell-filter-button').click();
  const filter = page.locator('.ag-filter input[type="text"]').first();
  await filter.focus();
  assert.equal(await paste(filter, "a"), true);
  assert.equal(await pastes.textContent(), "[]");
  await filter.fill("a");
  await filter.press("Escape");
  await cell("Locked").waitFor({ state: "detached" });
  await page.waitForFunction(() => {
    const row = (id) => document.querySelector(`.ag-center-cols-container [row-id="${id}"]`);
    return (
      Number(row("Alpha")?.getAttribute("aria-rowindex")) <
      Number(row("Bravo")?.getAttribute("aria-rowindex"))
    );
  });

  await cell("Alpha").click();
  await input.evaluate((element) => element.setSelectionRange(1, 1));
  assert.equal(await paste(input, "12\r\n34\r\n"), false);
  await input.waitFor({ state: "detached" });
  await pastes.filter({ hasText: '"baseVersion":"Bravo-v1"' }).waitFor();
  assert.deepEqual(JSON.parse(await pastes.textContent()), [
    [
      {
        rowKey: "Alpha",
        fieldId: "quantity",
        value: { type: "number", value: "12" },
        baseVersion: "Alpha-v1",
      },
      {
        rowKey: "Bravo",
        fieldId: "quantity",
        value: { type: "number", value: "34" },
        baseVersion: "Bravo-v1",
      },
    ],
  ]);

  // Staged values can change the edited column's current sort order.
  const firstQuantity = page.locator(
    '.ag-center-cols-container [row-index="0"] [col-id="quantity"]',
  );
  await firstQuantity.click();
  await input.fill("18");
  assert.equal(await paste(input, "25\n101"), false);
  await page
    .getByRole("alert")
    .filter({ hasText: "Paste row 2: Quantity exceeds the row limit." })
    .waitFor();
  assert.equal(await input.inputValue(), "18");
  assert.equal(JSON.parse(await pastes.textContent()).length, 1);
  await input.press("Escape");
  await page.getByRole("alert").waitFor({ state: "detached" });
  await cell("Bravo").filter({ hasText: /34/ }).waitFor();

  await cell("Alpha").hover();
  await cell("Alpha").getByRole("button", { name: "Revert" }).click();
  await cell("Alpha").filter({ hasText: /^30$/ }).waitFor();
  assert.match(await cell("Bravo").textContent(), /34/);
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await cell("Bravo").filter({ hasText: /^20$/ }).waitFor();
  assert.equal(await page.getByRole("status", { name: "Saves", exact: true }).textContent(), "[]");
}
