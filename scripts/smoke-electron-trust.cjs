// Run the actual compiled main and preload in a disposable Electron process.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const expectedElectron = require(path.join(root, "package.json")).devDependencies.electron;
assert.equal(process.versions.electron, expectedElectron, "Smoke test must run the pinned Electron runtime");
console.log("Verified Electron runtime:", process.versions.electron, "Chromium:", process.versions.chrome, "Node:", process.versions.node);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "catalyst-electron-smoke-"));
app.setPath("userData", profile);
delete process.env.ELECTRON_RENDERER_URL;

// Disposable records exercise actual routing, preload and the compiled server page.
const fixtures = ["one", "two"].map((id, i) => {
  const serverPath = path.join(profile, "servers", id);
  fs.mkdirSync(serverPath, { recursive: true });
  fs.writeFileSync(path.join(serverPath, "server.properties"), "server-port=" + (25581 + i) + "\n");
  return {
    id, serverPath, name: "Smoke " + id, framework: i ? "Purpur" : "Paper", version: "1.21.1",
    ramMB: 1024, eulaAccepted: false, status: "Offline", players: "0/20", createdAt: new Date().toISOString(),
  };
});
fs.writeFileSync(path.join(profile, "servers.json"), JSON.stringify(fixtures));

let completed = false;
function finish(code, error) {
  if (completed) return;
  completed = true;
  clearTimeout(timer);
  if (error) console.error(error);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* OS may still hold profile files */ }
  app.exit(code);
}
const timer = setTimeout(() => finish(1, new Error("Electron smoke test timed out")), 60_000);

async function verify(window) {
  const contents = window.webContents;
  const state = await contents.executeJavaScript("window.context.getWindowState()");
  assert.equal(typeof state.isMaximized, "boolean");
  assert.deepEqual(await contents.executeJavaScript("window.context.appReady()"), { ready: true });
  assert.equal(await contents.executeJavaScript("typeof require"), "undefined");
  console.log("Trusted application preload and IPC verified");

  const consoleCheck = await contents.executeJavaScript(`(async () => {
    const initial = await window.context.readConsole("smoke", 101);
    const pending = window.context.readConsole("smoke", 101, initial.cursor);
    await window.context.releaseConsole(101);
    return { initial, cancelled: (await pending) === null };
  })()`);
  assert.deepEqual(consoleCheck, { initial: { cursor: 0, lines: [] }, cancelled: true });
  console.log("Console snapshot and pending read cancellation verified");

  const initial = contents.getURL().split("#")[0];
  await contents.executeJavaScript("location.hash = '#/servers'; void 0");
  assert.equal(contents.getURL().split("#")[0], initial);
  assert.equal(typeof (await contents.executeJavaScript("window.context.getWindowState()")).isMaximized, "boolean");
  console.log("Hash-router IPC verified");

  const times = await contents.executeJavaScript(`(async () => {
    const samples = [];
    for (const id of ["one", "two", "one", "two", "one"]) {
      const start = performance.now();
      location.hash = "#/servers/" + id;
      const port = id === "one" ? "25581" : "25582";
      while (true) {
        const name = document.querySelector("main h1")?.textContent?.trim();
        const input = document.querySelector("main [data-console-input]");
        if (name === "Smoke " + id && input?.disabled && document.querySelector("main").textContent.includes(":" + port)) break;
        if (performance.now() - start > 10000) throw new Error("Server view failed to show " + id + " with its own console and port");
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      samples.push(Math.round(performance.now() - start));
    }
    return samples;
  })()`);
  assert.equal(times.length, 5);
  console.log("Verified five server views with distinct ports and offline consoles (ms):", times);

  const editor = await contents.executeJavaScript(`(async () => {
    const until = async (find) => {
      const deadline = performance.now() + 5000;
      while (performance.now() < deadline) {
        const node = find();
        if (node) return node;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error("Missing file explorer or editor");
    };
    const activate = async name => {
      const trigger = await until(() => Array.from(document.querySelectorAll("main [role=tab]"))
        .find(node => node.textContent === name));
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    };
    await activate("Files");
    const file = await until(() => Array.from(document.querySelectorAll("main button"))
      .find(node => node.textContent.includes("server.properties")));
    file.click();
    const getInput = () => document.querySelector('main textarea[aria-label="Edit server.properties"]');
    const before = (await until(getInput)).value;
    await activate("Overview");
    await until(() => document.querySelector("main [data-console-input]"));
    await activate("Files");
    return [before, (await until(getInput)).value];
  })()`);
  assert.deepEqual(editor, ["server-port=25581\n", "server-port=25581\n"]);
  console.log("Keyboard tab switching and Quick Editor fixture verified");
  const cancelled = await contents.executeJavaScript(`(async () => {
    location.hash = "#/servers/two?start=true";
    const deadline = performance.now() + 7000;
    while (performance.now() < deadline) {
      const dialog = document.querySelector('[role="alertdialog"]');
      if (dialog?.textContent.includes("Minecraft EULA") && !location.hash.includes("start=")) {
        const cancel = Array.from(dialog.querySelectorAll("button")).find(node => node.textContent === "Cancel");
        if (!cancel) return false;
        cancel.click();
        return true;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return false;
  })()`);
  assert.equal(cancelled, true, "Auto-start must consume the URL once and still require consent");
  const server = await contents.executeJavaScript('window.context.getServer("two")');
  assert.equal(server.eulaAccepted, false);
  assert.equal(server.status, "Offline");
  console.log("Cancelled auto-start left the disposable server offline");
  await contents.executeJavaScript("location.hash = '#/servers'; void 0");

  // A non-registered WebContents with the same preload must still be denied.
  const untrusted = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(root, "out", "preload", "index.js"),
      sandbox: true, contextIsolation: true, nodeIntegration: false
    }
  });
  try {
    await untrusted.loadURL("data:text/html,<html><body>Untrusted smoke fixture</body></html>");
    const result = await untrusted.webContents.executeJavaScript(
      "window.context.getWindowState().then(() => ({ allowed: true }), error => ({ allowed: false, message: String(error) }))"
    );
    assert.equal(result.allowed, false);
    assert.match(result.message, /Untrusted IPC sender/);
    console.log("Unregistered renderer IPC rejected");
  } finally { untrusted.destroy(); }

  // This navigation is initiated by the renderer (not a privileged loadURL call).
  await contents.executeJavaScript("location.href = 'data:text/html,unexpected'; void 0");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(contents.getURL().split("#")[0], initial);
  assert.equal(typeof (await contents.executeJavaScript("window.context.getWindowState()")).isMaximized, "boolean");
  console.log("Unexpected document navigation blocked");
}

app.once("browser-window-created", (_event, window) => {
  window.webContents.once("did-finish-load", () => {
    void verify(window).then(() => finish(0), error => finish(1, error));
  });
  window.webContents.on("render-process-gone", (_event, details) => finish(1, new Error("Renderer exited: " + JSON.stringify(details))));
  window.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) finish(1, new Error("Renderer load failed: " + description));
  });
});
try { require(path.join(root, "out", "main", "index.js")); }
catch (error) { finish(1, error); }
