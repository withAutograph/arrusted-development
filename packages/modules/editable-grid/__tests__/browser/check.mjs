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
        await page.goto(new URL(fixture + (tier === "advanced" ? "?advanced" : ""), url).href, {
          waitUntil: "domcontentloaded",
          timeout: 120_000,
        });
        await checkToolbar(page);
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
  const stroke = (target) => target.evaluate((element) => getComputedStyle(element).boxShadow);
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
  assert.notEqual(await stroke(quantity), "none");
  assert.equal(await stroke(cell("Locked", "quantity")), "none");
  assert.equal(await stroke(cell("Bravo", "name")), "none");
  await button("Switch mode").click();
  assert.equal(await stroke(quantity), "none");
  await quantity.dblclick();
  assert.equal(await input().count(), 0);
  await button("Switch mode").click();
  await button("Switch highlight").click();
  assert.equal(await stroke(quantity), "none");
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
  assert.equal((await quantity.textContent()).trim(), "10");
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
  assert.equal((await quantity.textContent()).trim(), "10");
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
  assert.equal((await quantity.textContent()).trim(), "10");
  assert.match(await reserve.textContent(), /7/);
  assert.equal(await input().count(), 0);
}
