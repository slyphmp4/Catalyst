// Run with Node after npm run build. Each Electron process uses a disposable, offline profile.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");

function prepare(profile, sampleCount) {
  const serverPath = path.join(profile, "servers", "sample");
  const directory = path.join(serverPath, "plugins", "CatalystAnalytics", "data");
  fs.mkdirSync(directory, { recursive: true });
  const timestamp = "2026-01-02T03:04:05Z";
  const record = {
    id: "sample", name: "Meadow", framework: "Purpur", version: "1.21.1", serverPath,
    ramMB: 2048, players: "0/20", status: "Offline", createdAt: timestamp,
    analyticsEnabled: true, eulaAccepted: false,
  };
  const hybrid = { ...record, id: "hybrid", name: "Hybrid test", framework: "Cardboard", version: "26.4",
    serverPath: path.join(profile, "servers", "hybrid"), analyticsEnabled: false, jarFile: "fabric-server-launch.jar" };
  for (const dir of ["mods", "plugins", ".catalyst"]) fs.mkdirSync(path.join(hybrid.serverPath, dir), { recursive: true });
  const fixtures = ["mod", "plugin"].map(type => {
    fs.writeFileSync(path.join(hybrid.serverPath, type + "s", type + ".jar"), type);
    return { projectId: "Dual", projectType: type, title: "Test " + type, versionId: type, fileName: type + ".jar", installedAt: timestamp };
  });
  fs.writeFileSync(path.join(hybrid.serverPath, ".catalyst/modrinth.json"), JSON.stringify(fixtures));
  fs.writeFileSync(path.join(hybrid.serverPath, ".catalyst/cardboard.json"), JSON.stringify({
    game: hybrid.version, loader: "0.20.1", installer: "1.1.1", info: { source: "fork", version: "26.4.3", api: "0.170.0+26.4.1" },
    systems: [{ projectId: "P7dR8mSH", versionId: "test" }],
    hashes: Object.fromEntries(["launcher", "loader", "cardboard", "api"].map(key => [key, "0".repeat(64)])),
  }));
  fs.writeFileSync(path.join(profile, "servers.json"), JSON.stringify([record, hybrid]));
  fs.writeFileSync(path.join(profile, "ai_assistant_settings.json"), JSON.stringify({ onboardingCompleted: true }));
  fs.writeFileSync(path.join(serverPath, "server.properties"), "server-port=25568\n");
  const samples = (map) => Array.from({ length: sampleCount }, (_, i) => ({
    timestamp: new Date(Date.parse(timestamp) + i * 30000).toISOString(), ...map(i),
  }));
  const data = {
    overview: {
      currentOnline: 12, peakOnline: 40, uniquePlayers: 12000, totalJoins: 24000,
      newPlayers: 5, returningPlayers: 11995, averagePlayTimeSeconds: 10000,
      currentTps: 19.8, currentMspt: 7, memoryUsedMB: 1024, memoryMaxMB: 2048,
      totalDeaths: 100, totalKills: 80, totalChatMessages: 400, totalCommandsExecuted: 300,
      totalBlocksPlaced: 100, totalBlocksBroken: 300, hourlyJoins: { 0: 6, 1: 8, 2: 12, 3: 4 },
    },
    players: Array.from({ length: 12000 }, (_, i) => ({
      uuid: String(i), name: "Sample" + i, online: i < 12, totalPlayTimeSeconds: i * 100,
      firstJoin: timestamp, lastJoin: timestamp, joinCount: 2, chatMessages: 20, deaths: 0,
      clientBrand: i % 2 ? "vanilla" : "fabric", kills: 1, commandsExecuted: 3, blocksPlaced: 4, blocksBroken: 5,
    })),
    lastUpdated: timestamp, clients: [], versions: [], operatingSystems: [],
    timeline: samples(i => ({ players: i % 17 })), tps: samples(i => ({ tps: 20 - i % 3 })),
    mspt: samples(i => ({ mspt: i % 40 })), memory: samples(i => ({ usedMB: 500 + i % 600, maxMB: 2048 })),
  };
  fs.writeFileSync(path.join(directory, "analytics.json"), JSON.stringify(data));
}

if (!process.versions.electron) {
  const electron = require("electron");
  const iterations = process.env.CATALYST_PROFILE_ASAR ? 1 : 6;
  for (let i = 0; i < iterations; i++) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "catalyst-profile-"));
    try {
      prepare(profile, i < 3 ? 7200 : 100);
      const child = spawnSync(electron, [__filename, profile, String(i)], { stdio: "inherit", timeout: 60000 });
      if (child.status !== 0) throw child.error || new Error("Desktop profiling failed: " + child.status);
    } finally {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }
} else {
  const { app } = require("electron");
  const profile = process.argv[2];
  const iteration = Number(process.argv[3]);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  delete process.env.ELECTRON_RENDERER_URL;
  const report = { iteration, samples: iteration < 3 ? 7200 : 100 };
  const elapsed = () => Math.round(process.uptime() * 1000);

  async function measure(window) {
    const view = window.webContents;
    const run = script => view.executeJavaScript(script);
    const until = async expr => {
      const start = elapsed();
      while (!(await run("Boolean(" + expr + ")"))) {
        if (elapsed() - start > 10000) throw new Error("Missing UI: " + expr + " " + await run("document.body.innerText.slice(0,200)"));
        await wait(20);
      }
    };
    const rss = () => {
      const metrics = app.getAppMetrics();
      const tracked = metrics.filter(m => m.pid === process.pid || m.pid === view.getOSProcessId());
      return Math.round(tracked.reduce((total, m) => total + m.memory.workingSetSize, 0) / 1024);
    };
    const capture = async (label, selector) => {
      const bounds = await run(`(() => {
        const node = document.querySelector('${selector}');
        const rect = node.getBoundingClientRect();
        const x = Math.max(0, Math.floor(rect.left) - 12);
        const y = Math.max(0, Math.floor(rect.top) - 12);
        return { x, y, width: Math.min(innerWidth - x, Math.ceil(rect.width) + 24),
          height: Math.min(innerHeight - y, Math.ceil(rect.height) + 24) };
      })()`);
      const img = await view.capturePage(bounds);
      if (process.env.CATALYST_PROFILE_IMAGES) {
        fs.mkdirSync(process.env.CATALYST_PROFILE_IMAGES, { recursive: true });
        fs.writeFileSync(path.join(process.env.CATALYST_PROFILE_IMAGES, label + ".png"), img.toPNG());
      }
    };

    await until("document.querySelector('main h1')?.textContent === 'Dashboard' && document.body.innerText.includes('Meadow')");
    report.firstViewMs = elapsed();
    await wait(900);
    report.dashboardMiB = rss();
    const before = elapsed();
    await run("location.hash = '#/analytics'; void 0");
    await until("document.querySelector('main')?.textContent.includes('12000 tracked profiles')");
    report.analyticsMs = elapsed() - before;
    await wait(600);
    report.analyticsMiB = rss();
    report.repeat = await run(`(async () => {
      const start = performance.now();
      const read = window.context.getAnalyticsSnapshot || window.context.getAnalyticsData;
      const result = await read('sample');
      const ms = Math.round(performance.now() - start);
      if (!result.success) throw new Error('Failure during repeat analytics read');
      const bytes = new TextEncoder().encode(JSON.stringify(result.data)).length;
      if (!result.revision) return { ms, bytes };
      if (result.data.players.length !== 10 || result.data.profileCount !== 12000 ||
          result.data.timeline.length !== 72 || result.data.players[0].name !== 'Sample11999') {
        throw new Error('Invalid leaderboard or history');
      }
      const cached = await read('sample', result.revision);
      if (!cached.unchanged || cached.data) throw new Error('Unchanged file was retransmitted');
      return { ms, bytes, unchangedBytes: new TextEncoder().encode(JSON.stringify(cached)).length };
    })()`);
    if (iteration === 0) {
      await wait(1800);
      report.idleFrameRequests = await run(`(async () => {
        let frames = 0;
        const request = window.requestAnimationFrame;
        window.requestAnimationFrame = cb => { frames++; return request.call(window, cb); };
        await new Promise(resolve => setTimeout(resolve, 500));
        window.requestAnimationFrame = request;
        return frames;
      })()`);
    }
    console.log("PROFILE_RESULT " + JSON.stringify(report));
    if (!process.env.CATALYST_PROFILE_BASE) {
      assert.ok(report.repeat.unchangedBytes, "Snapshot API is missing");
    }
    if (iteration === 0 && report.repeat.unchangedBytes) {
      // A settled graph must repaint when its pointer moves.
      const changed = await run(`(async () => {
        // Metric tiles also have canvases, but deliberately disable pointer interaction.
        const panel = Array.from(document.querySelectorAll('main h3'))
          .find(node => node.textContent === 'Players over time').closest('section');
        const chart = panel.querySelector('svg[aria-label="Chart"]').parentElement;
        chart.scrollIntoView({block: 'center', behavior: 'instant'});
        await new Promise(resolve => setTimeout(resolve, 1200));
        const canvas = chart.querySelector('canvas');
        const rect = canvas.getBoundingClientRect();
        const previous = canvas.toDataURL();
        chart.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, clientX: rect.x + rect.width * 0.6, clientY: rect.y + rect.height / 2,
        }));
        await new Promise(resolve => setTimeout(resolve, 250));
        return previous !== canvas.toDataURL();
      })()`);
      assert.equal(changed, true, "Chart did not respond to pointer movement");
      const file = path.join(profile, "servers", "sample", "plugins", "CatalystAnalytics", "data", "analytics.json");
      fs.writeFileSync(file, "{");
      assert.equal(await run("window.context.getAnalyticsSnapshot('sample').then(result => result.success)"), false);
      fs.writeFileSync(file, JSON.stringify({ overview: {}, players: [], lastUpdated: new Date().toISOString() }));
      assert.equal(await run("window.context.getAnalyticsSnapshot('sample').then(result => result.data.profileCount)"), 0);

      await run("location.hash = '#/servers/sample?start=true'; void 0");
      await until("document.querySelector('[role=alertdialog]')");
      await wait(450);
      await capture("eula", "[role=alertdialog]");
      await run("Array.from(document.querySelectorAll('[role=alertdialog] button')).find(el=>el.textContent === 'Cancel').click()");
      await wait(320);
      await run("Array.from(document.querySelectorAll('main [role=tab]')).find(el=>el.textContent==='Settings').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
      await until("document.body.innerText.includes('Save Performance Settings')");
      await run("Array.from(document.querySelectorAll('main button')).find(el=>el.textContent.includes('Save Performance Settings')).click()");
      await until("document.querySelector('[aria-label=\"Dismiss saved settings message\"]')");
      await wait(420);
      await capture("saved", ".save-notice");
      await run(`(() => {
        const node = document.querySelector('.save-notice');
        node.querySelector('p:last-child').textContent = 'Сохранена резервная копия ' + 'Июль_2026_Мой_сервер_Purpur_'.repeat(4) + '.zip';
        node.style.width = '320px';
      })()`);
      await wait(120);
      await capture("long", ".save-notice");
      const layout = await run(`(() => {
        const node = document.querySelector('.save-notice');
        const text = node.querySelector('p:last-child').getBoundingClientRect();
        const close = node.querySelector('button').getBoundingClientRect();
        return {
          font: [...document.fonts].some(font => font.family.includes('Inter') && font.status === 'loaded'),
          fits: node.scrollWidth <= node.clientWidth && text.right + 10 <= close.left && text.bottom <= node.getBoundingClientRect().bottom - 14,
        };
      })()`);
      assert.deepEqual(layout, { font: true, fits: true });
      await run("document.querySelector('.save-notice button').click()");
      await until("!document.querySelector('.save-notice')");

      // Exercise the real packaged preload, IPC, server list and catalog tabs offline.
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async url => {
        if (String(url).startsWith("https://api.modrinth.com/v2/search?")) return Response.json({ hits: [], total_hits: 0 });
        throw new Error("Offline desktop profile");
      };
      try {
        const tab = async name => {
          const selector = "Array.from(document.querySelectorAll('main [role=tab]')).find(el=>el.textContent===" + JSON.stringify(name) + ")";
          await until(selector);
          await run(selector + ".dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
        };
        await run("location.hash = '#/servers/hybrid'; void 0");
        await until("document.body.innerText.includes('Hybrid test')");
        await tab("Content");
        await until("document.body.innerText.includes('Test mod')");
        await tab("Plugins");
        await until("document.body.innerText.includes('Test plugin') && !document.body.innerText.includes('Test mod')");
        await tab("Mods");
        await until("document.body.innerText.includes('Test mod') && !document.body.innerText.includes('Test plugin')");
        await tab("Settings");
        await until("document.body.innerText.includes('Update components') && document.body.innerText.includes('0.170.0+26.4.1')");
        console.log("Cardboard desktop interactions passed for Mods, Plugins and component settings");
      } finally { globalThis.fetch = originalFetch; }

      window.unmaximize();
      window.setContentSize(800, 500);
      await run("location.hash = '#/'; void 0");
      await until("document.querySelector('main [aria-label=\"Start Meadow\"]')");
      await wait(350);
      const aligned = await run(`(() => {
        const button = document.querySelector('main [aria-label="Start Meadow"]');
        const row = button.closest('[role=button]');
        return row.scrollWidth <= row.clientWidth &&
          button.getBoundingClientRect().right <= row.getBoundingClientRect().right;
      })()`);
      assert.equal(aligned, true, "Server controls were clipped");
      await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'л', code: 'KeyK', ctrlKey: true }))");
      await until("document.querySelector('[role=dialog] [cmdk-input]')");
      await wait(400);
      const palette = await run(`(() => {
        const dialog = document.querySelector('[role=dialog]');
        const bounds = dialog.getBoundingClientRect();
        const field = dialog.querySelector('[cmdk-input]').getBoundingClientRect();
        const close = dialog.querySelector('button').getBoundingClientRect();
        return bounds.top >= 12 && bounds.bottom <= innerHeight - 12 && field.right + 6 <= close.left &&
          Math.abs(field.top + field.height / 2 - close.top - close.height / 2) <= 1;
      })()`);
      assert.equal(palette, true, "Command palette search and close button must align");
      await capture("commands", "[role=dialog]");

      // Hit-test first. A programmatic row.click() would bypass pointer-events: none.
      const point = await run(`(() => {
        const row = document.querySelector('[cmdk-item][data-value="nav-settings"]');
        const rect = row.getBoundingClientRect();
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        if (!row.contains(document.elementFromPoint(x, y)) || getComputedStyle(row).opacity !== '1') {
          throw new Error('Enabled command appears disabled or cannot be clicked');
        }
        return { x, y };
      })()`);
      window.focus();
      view.focus();
      view.sendInputEvent({ type: "mouseMove", ...point });
      view.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
      view.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
      await until("location.hash === '#/settings' && !document.querySelector('[role=dialog]')");
      await until("document.querySelector('main nav')?.textContent.includes('Connectivity')");
      await run("window.dispatchEvent(new Event('catalyst:command-palette'))");
      await until("document.querySelector('[role=dialog] [cmdk-input]')");
      await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))");
      await until("!document.querySelector('[role=dialog]')");

      // Empty input must stay local and leave the error connected to the field.
      await run("Array.from(document.querySelectorAll('main nav button')).find(el => el.textContent.includes('Connectivity')).click()");
      await until("document.querySelector('main [aria-label=\"Current authtoken\"]')");
      await run("Array.from(document.querySelectorAll('main button')).find(el => el.textContent === 'Change').click()");
      await until("document.querySelector('[role=alertdialog] input')");
      await run("Array.from(document.querySelectorAll('[role=alertdialog] button')).find(el => el.textContent === 'Save token').click()");
      await until("document.querySelector('[role=alertdialog] #token-error')");
      await wait(400);
      const errorAligned = await run(`(() => {
        const field = document.querySelector('[role=alertdialog] input[aria-invalid=true]');
        const bounds = field.getBoundingClientRect();
        const error = document.getElementById(field.getAttribute('aria-describedby')).getBoundingClientRect();
        return Math.abs(bounds.left - error.left) < 1 && error.top - bounds.bottom >= 7 &&
          Math.abs(bounds.right - error.right) < 1 && error.bottom < innerHeight;
      })()`);
      assert.equal(errorAligned, true, "Validation message must align under the input");
      await capture("token", "[role=alertdialog]");
      console.log("Desktop interactions passed: chart, data recovery, notices, commands, token validation");
    }
  }

  app.once("browser-window-created", (_event, window) => {
    window.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, done) => done({ cancel: true }));
    window.webContents.once("did-finish-load", () => {
      measure(window).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
    });
  });
  const root = process.env.CATALYST_PROFILE_ASAR || path.resolve(__dirname, "..");
  require(path.join(root, "out/main/index.js"));
}
