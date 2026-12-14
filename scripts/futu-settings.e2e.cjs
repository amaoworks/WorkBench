const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const { mkdtemp, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawn } = require("node:child_process");
const { createServer } = require("node:net");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

(async () => {
  const directory = await mkdtemp(join(tmpdir(), "workbench-futu-e2e-"));
  const listener = createServer();
  await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const pemFile = join(directory, "futu.pem");
  const { privateKey } = generateKeyPairSync("ed25519");
  await writeFile(pemFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const server = spawn(process.env.WORKBENCH_BIN || "/tmp/workbench-futu-e2e-bin", [
    "-listen", `127.0.0.1:${port}`, "-auth", "local", "-data", join(directory, "data.db"), "-futu-private-key-file", pemFile,
  ], {
    env: {
      ...process.env, OPENAI_API_KEY: "", WORKBENCH_PUBLIC_URL: "", WORKBENCH_ALLOWED_HOSTS: "",
      WORKBENCH_DB_DRIVER: "sqlite", WORKBENCH_DATABASE_URL: "",
      HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1",
    },
    stdio: "ignore",
  });
  let browser;
  try {
    for (let attempt = 0; ; attempt++) {
      if (server.exitCode !== null || server.signalCode !== null) throw new Error("Test server exited");
      if (await fetch(origin + "/health/ready").then(r => r.ok).catch(() => false)) break;
      if (attempt > 100) throw new Error("Test server did not start");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-sandbox"] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/admin/settings?tab=modules");
    await page.getByRole("button", { name: "投资设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "投资设置", exact: true });
    const appKey = dialog.getByLabel("AppKey", { exact: true });
    const futu = dialog.getByRole("switch", { name: "启用富途牛牛行情", exact: true });
    const night = dialog.getByRole("switch", { name: "启用夜盘行情", exact: true });
    const test = dialog.getByRole("button", { name: "测试连接", exact: true });
    await appKey.waitFor();
    assert(await night.isDisabled());
    assert(await test.isDisabled());
    const save = async (path, confirmDisable = false) => {
      const response = page.waitForResponse(r => r.url().endsWith("/api/modules/investment/" + path) && r.request().method() === "PUT");
      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      if (confirmDisable) {
        await page.getByRole("alertdialog", { name: "停用富途牛牛行情？", exact: true })
          .getByRole("button", { name: "停用并保存", exact: true }).click();
      }
      assert.equal((await response).status(), 200);
      await dialog.getByRole("button", { name: "保存", exact: true }).waitFor();
    };
    await appKey.fill("futu-browser-fixture");
    await save("futu");
    const tested = page.waitForResponse(r => r.url().endsWith("/investment/futu/test"));
    await test.click();
    const result = await (await tested).json();
    assert.equal(result.keyFileConfigured, true);
    assert.equal(result.appKey, "futu-browser-fixture");
    assert.equal(result.connected, false);
    assert(!JSON.stringify(result).includes("PRIVATE KEY"));
    assert(!JSON.stringify(result).includes(pemFile));
    await dialog.getByText("无法连接富途 WebAPI", { exact: true }).waitFor();
    await futu.click();
    await save("futu");
    await night.click();
    await save("overnight");
    await futu.click();
    await save("futu", true);
    assert.equal((await (await page.request.get(origin + "/api/modules/investment/overnight")).json()).enabled, false);
    await futu.click();
    await save("futu");
    assert.equal((await (await page.request.get(origin + "/api/modules/investment/overnight")).json()).enabled, false);
    await page.goto(origin + "/admin/settings?tab=modules");
    await page.getByRole("button", { name: "投资设置", exact: true }).click();
    await appKey.waitFor();
    assert.equal(await appKey.inputValue(), "futu-browser-fixture");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await appKey.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `/tmp/workbench-investment-futu-${width}.png`, fullPage: true });
    }
    assert.deepEqual(errors, []);
    console.log("Futu WebAPI settings browser checks passed");
  } finally {
    await browser?.close();
    server.kill("SIGTERM");
    await new Promise(resolve => { if (server.exitCode !== null || server.signalCode !== null) resolve(); else server.once("exit", resolve); });
    await rm(directory, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
