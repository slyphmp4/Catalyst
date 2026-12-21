import type { ModrinthProjectType, ServerRecord } from "@shared/types";
import { cardboardTarget } from "@shared/cardboard-policy";
import { verifyCardboard, readCardboardState } from "./lib/cardboard-runtime";
import { isSystemProject } from "./lib/cardboard-content";
import { getJavaVersion } from "./lib/java-manager";
import { changeVelocityNetwork, isNetworkMember, assertNetworkTransactionClear } from "./lib/velocity-network";
import type { NetworkAction } from "@shared/velocity-network";
import type { VelocityPropertyEdit } from "@shared/velocity-properties";
import { getVelocityProperties, saveVelocityProperties } from "./lib/velocity-properties";
import { acquireServerLifecycleLock } from "./lib/server-lifecycle-lock";
import { assertNoPendingRestore } from "./lib/restore-guard";
import { app, shell, BrowserWindow, ipcMain, dialog, type IpcMainInvokeEvent, type IpcMainEvent, type WebContents } from "electron";
import { pathToFileURL } from "url";
import { isTrustedRendererUrl } from "./lib/renderer-trust";
import { listServerVersions } from "./lib/server-version-catalog";
import { fabricLoaderService } from "./lib/fabric-loader-service";
import { previewFabricInstall } from "./lib/modrinth";
import { getRequiredJavaVersion } from "./lib/java-manager";
import type { FabricRuntime } from "./lib/fabric-mod-compatibility";
import { updateFabricLoader, updateCardboard } from "./lib/server-manager";
import { consoleLog } from "./lib/console-log";
import { startServerTunnel } from "./lib/server-runner";
import { join } from "path";
import { electronApp, is } from "@electron-toolkit/utils";

import icon from "../../resources/logoonly.png?asset";
import {
  getVersions,
  triggerIPC,
  createServer,
  getServers,
  getServer,
  deleteServer,
  startServer,
  stopServer,
  sendCommand,
  stopAllServers,
  isRunning,
  getRunningServerCount,
  getServerProperties,
  saveServerProperties,
  getWhitelist,
  saveWhitelist,
  getBanlist,
  saveBanlist,
  updateServerSettings,
  refreshServerStatuses,
  acceptEula,
  listServerFiles,
  readServerFile,
  writeServerFile,
  deleteServerFile,
  renameServerFile,
  copyServerFile,
  getServerLogs,
  restartServer,
  exportServer,
  importServer,
  getServerDiskUsage,
  searchModrinthProjects,
  getModrinthProjectDetails,
  listModrinthVersions,
  listModrinthInstalls,
  installModrinthProject,
  updateModrinthInstall,
  removeModrinthInstall,
  checkForUpdates,
  createBackup,
  getBackups,
  deleteBackup,
  restoreBackup,
  checkAndRunAutoBackups,
  cancelBackup,
  getBackupStatus,
  isBackupInProgress,
  getAnalyticsData,
  getAnalyticsSnapshot,
  getSystemInfo,
  getAppPreferences,
  updateAppPreferences,
  getAiAssistantSettings,
  updateAiAssistantSettings,
  sendAiAssistantMessage,
  applyAiAssistantAction,
  updatePlayerCapacityString,
  updateServerStatus,
  shouldConfirmClose
} from "@/lib";
import {
  installNgrok,
  stopNgrokTunnel,
  getNgrokStatus,
  stopAllTunnels,
  getLocalIp,
  configureNgrokAuthtoken,
  isAuthtokenConfigured,
  validateNgrokAuthtoken,
  getNgrokAuthtokenCensored,
  isNgrokEnabled,
  setNgrokEnabled,
  removeNgrokAuthtoken
} from "@/lib/ngrok-manager";
import {
  GetVersionsFn,
  WindowControlAction,
  CreateServerParams,
  ServerProperty,
  AppPreferences,
  AiAssistantAction,
  AiAssistantChatRequest,
  AiAssistantSettingsUpdate,
} from "@shared/types";
import { getSafeExternalUrl } from "@/lib/safety";

// Only windows created by Catalyst may invoke privileged main-process handlers.
const trustedRenderers = new WeakMap<WebContents, string>();

function isTrustedIpc(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const expected = trustedRenderers.get(event.sender);
  const frame = event.senderFrame;
  return !!expected && !!frame && frame.parent === null && isTrustedRendererUrl(frame.url, expected);
}

let exitAfterShutdown = false;
let shutdownPromise: Promise<void> | null = null;
let closePromptInProgress = false;

async function stopServicesBeforeExit(): Promise<void> {
  const results = await Promise.allSettled([stopAllServers(), stopAllTunnels()]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("Failed during shutdown cleanup:", result.reason);
    }
  }
}

async function shutdownAndExit(): Promise<void> {
  if (!shutdownPromise) {
    shutdownPromise = stopServicesBeforeExit();
  }

  try {
    await shutdownPromise;
  } finally {
    exitAfterShutdown = true;
    app.exit(0);
  }
}

async function confirmWindowClose(mainWindow: BrowserWindow): Promise<boolean> {
  const preferences = await getAppPreferences();
  const runningServerCount = getRunningServerCount();
  if (!shouldConfirmClose(preferences, runningServerCount)) {
    return true;
  }

  const result = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    buttons: ["Close Catalyst", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    checkboxLabel: "Do not show this warning again",
    checkboxChecked: false,
    title: "Close Catalyst?",
    message: "Close Catalyst?",
    detail:
      runningServerCount === 1
        ? "1 running Minecraft server and any public tunnels will be stopped before the app closes."
        : `${runningServerCount} running Minecraft servers and any public tunnels will be stopped before the app closes.`,
    noLink: true,
  });

  const shouldClose = result.response === 0;
  if (shouldClose && result.checkboxChecked) {
    await updateAppPreferences({ askBeforeClose: false });
  }

  return shouldClose;
}

function createWindow(): void {
  // Create the browser window.
  const mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    minWidth: 800,
    minHeight: 500,
    title: "catalyst",
    frame: false,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    vibrancy: "under-window",
    icon,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: is.dev,
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.maximize();
    mainWindow.show();
  });

  mainWindow.on("close", async (event) => {
    if (exitAfterShutdown) return;

    event.preventDefault();
    if (closePromptInProgress || shutdownPromise) return;

    closePromptInProgress = true;
    try {
      const shouldClose = await confirmWindowClose(mainWindow);
      if (!shouldClose) return;
      await shutdownAndExit();
    } finally {
      closePromptInProgress = false;
    }
  });

  if (is.dev) {
    mainWindow.webContents.on("console-message", (_event, level, message, line, sourceId) => {
      console.log(`[renderer:${level}] ${message} (${sourceId}:${line})`);
    });

    mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
      console.error(`[renderer:load-failed] ${errorCode} ${errorDescription} ${validatedURL}`);
    });

    mainWindow.webContents.on("render-process-gone", (_event, details) => {
      console.error("[renderer:gone]", details);
    });
  }

  const sendWindowState = () => {
    mainWindow.webContents.send("windowStateChanged", {
      isMaximized: mainWindow.isMaximized()
    });
  };

  mainWindow.on("maximize", sendWindowState);
  mainWindow.on("unmaximize", sendWindowState);
  mainWindow.on("restore", sendWindowState);
  mainWindow.on("ready-to-show", sendWindowState);

  mainWindow.webContents.setWindowOpenHandler((details) => {
    const safeUrl = getSafeExternalUrl(details.url);
    if (safeUrl) {
      shell.openExternal(safeUrl);
    }
    return { action: "deny" };
  });

  const devUrl = is.dev ? process.env["ELECTRON_RENDERER_URL"] : undefined;
  const rendererFile = join(__dirname, "../renderer/index.html");
  const expectedUrl = devUrl || pathToFileURL(rendererFile).href;
  trustedRenderers.set(mainWindow.webContents, expectedUrl);
  const windowId = mainWindow.webContents.id;
  const releaseConsole = () => consoleLog.release(windowId);
  mainWindow.webContents.on("did-navigate", releaseConsole);
  mainWindow.webContents.on("render-process-gone", releaseConsole);
  mainWindow.webContents.once("destroyed", releaseConsole);

  // The renderer uses hash routing. Remote documents must never inherit its preload bridge.
  const guardNavigation = (event: Electron.Event, url: string) => {
    if (!isTrustedRendererUrl(url, expectedUrl)) event.preventDefault();
  };
  mainWindow.webContents.on("will-navigate", guardNavigation);
  mainWindow.webContents.on("will-redirect", guardNavigation);
  mainWindow.webContents.on("will-attach-webview", event => event.preventDefault());

  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(rendererFile);
  }
}

// This method will be called when Electron has finished
// initialization and is ready to create browser windows.
// Some APIs can only be used after this event occurs.
app.whenReady().then(() => {
  // Set app user model id for windows
  electronApp.setAppUserModelId("com.electron");

  // DevTools disabled
  // app.on("browser-window-created", (_, window) => {
  //   optimizer.watchWindowShortcuts(window);
  // });

  createWindow();

  // Run auto backups checks (every 15 minutes to reduce overhead)
  const autoBackupInterval = setInterval(() => {
    checkAndRunAutoBackups();
  }, 15 * 60 * 1000);

  // Clean up interval on app quit
  app.on("will-quit", () => clearInterval(autoBackupInterval));

  // Reconcile stale statuses in parallel with loading the renderer.
  const mainWin = BrowserWindow.getAllWindows()[0];
  const initialStatuses = mainWin && refreshServerStatuses(mainWin).catch(error => {
    console.error("Could not reconcile server statuses at startup", error);
  });

  app.on("activate", function () {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  // Centralized sender validation: keep the existing channel-specific signatures.
  const handleTrusted = (channel: string, handler: Parameters<typeof ipcMain.handle>[1]) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedIpc(event)) throw new Error("Untrusted IPC sender");
      return handler(event, ...args);
    });
  };

  // IPC events
  handleTrusted(
    "getVersions",
    (_, ...args: Parameters<GetVersionsFn>) => getVersions(...args)
  );

  handleTrusted("triggerIPC", () => triggerIPC());

  handleTrusted("resizeWindow", async () => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) return;

    if (!mainWindow.isMaximized()) {
      mainWindow.maximize();
    }
  });

  handleTrusted("setAlwaysOnTop", (_event, value: boolean) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) return;
    mainWindow.setAlwaysOnTop(Boolean(value));
  });

  handleTrusted("getWindowState", () => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) return { isMaximized: false };
    return { isMaximized: mainWindow.isMaximized() };
  });

  handleTrusted("getAppPreferences", () => {
    return getAppPreferences();
  });

  handleTrusted("updateAppPreferences", (_event, updates: Partial<AppPreferences>) => {
    return updateAppPreferences(updates);
  });

  handleTrusted("getAiAssistantSettings", () => {
    return getAiAssistantSettings();
  });

  handleTrusted("updateAiAssistantSettings", (_event, updates: AiAssistantSettingsUpdate) => {
    return updateAiAssistantSettings(updates);
  });

  handleTrusted("sendAiAssistantMessage", (_event, request: AiAssistantChatRequest) => {
    return sendAiAssistantMessage(request);
  });

  handleTrusted("applyAiAssistantAction", (_event, action: AiAssistantAction) => {
    return applyAiAssistantAction(action);
  });

  handleTrusted("windowControl", (_event, action: WindowControlAction) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) return;

    switch (action) {
      case "minimize":
        mainWindow.minimize();
        break;
      case "toggle-maximize":
        mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
        break;
      case "close":
        mainWindow.close();
        break;
      default:
        break;
    }
  });

  // Server management IPC
  handleTrusted("listServerVersions", (_event, platform: string) => listServerVersions(platform));
  handleTrusted("updateCardboard", (_event, id: string, action: "update" | "rollback") =>
    updateCardboard(id, action, () => isRunning(id) || isBackupInProgress(id)));
  handleTrusted("listFabricLoaders", (_event, version: string) => fabricLoaderService.list(version));
  handleTrusted("updateFabricLoader", (_event, id: string, selection: string) => {
    if (typeof id !== "string" || typeof selection !== "string") return { success: false, error: "Invalid Fabric update request" };
    return updateFabricLoader(id, selection, () => isRunning(id) || isBackupInProgress(id));
  });

  handleTrusted("createServer", async (_event, params: CreateServerParams) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    const result = await createServer(params, mainWindow);
    if (result.success && result.server && params.proxyId && result.server.framework !== "Velocity") {
      const link = await changeVelocityNetwork(await getServers(), params.proxyId, {type:"attach",backendId:result.server.id}, id=>isRunning(id)||isBackupInProgress(id));
      if (!link.success) return {...result,warning:"Server created, but proxy connection failed: "+link.error};
      return {...result,server:await getServer(result.server.id) ?? result.server};
    }
    return result;
  });

  handleTrusted("changeVelocityNetwork", async (_event, proxyId:string, action:NetworkAction) => {
    return changeVelocityNetwork(await getServers(),proxyId,action,id=>isRunning(id)||isBackupInProgress(id));
  });

  handleTrusted("getServers", async () => {
    return getServers();
  });

  handleTrusted("deleteServer", async (_event, serverId: string) => {
    if (await isNetworkMember(serverId)) return {success:false,error:"Detach this server from its Velocity network before deleting it"};
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (isRunning(serverId)) {
      const stopResult = await stopServer(serverId, mainWindow);
      if (!stopResult.success) {
        return stopResult;
      }
    } else if (mainWindow) {
      await refreshServerStatuses(mainWindow);
    }
    const result = await deleteServer(serverId);
    if (result.success) consoleLog.clear(serverId);
    return result;
  });

  handleTrusted("getServer", async (_event, id: string) => {
    return getServer(id);
  });

  handleTrusted("startServer", async (_event, id: string) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    return startServer(id, mainWindow);
  });

  handleTrusted("stopServer", async (_event, id: string) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    return stopServer(id, mainWindow);
  });

  handleTrusted("restartServer", async (_event, id: string) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    return restartServer(id, mainWindow);
  });

  handleTrusted("sendCommand", async (_event, id: string, command: string) => {
    // Intercept restart command to handle it properly on all platforms
    if (/^\s*restart\s*$/i.test(command)) {
      const mainWindow = BrowserWindow.getAllWindows()[0];
      if (!mainWindow) {
        return { success: false, error: "No window available" };
      }
      return restartServer(id, mainWindow);
    }
    return sendCommand(id, command)
      ? { success: true }
      : { success: false, error: "Command not sent. Check that the server is running." };
  });

  handleTrusted("getVelocityProperties", async (_event, id:string) => {
    const server=await getServer(id);
    return server ? getVelocityProperties(server) : {success:false,error:"Proxy not found"};
  });
  handleTrusted("saveVelocityProperties", async (_event,id:string,revision:string,edits:VelocityPropertyEdit[]) => {
    const release=acquireServerLifecycleLock(id);
    if(!release)return {success:false,error:"Another server operation is in progress"};
    try{
      const server=await getServer(id);
      if(!server||server.framework!=="Velocity")return {success:false,error:"Proxy not found"};
      if(isRunning(id)||isBackupInProgress(id)||!["Offline","Idle"].includes(server.status))return {success:false,error:"Stop Velocity before changing its configuration"};
      return await saveVelocityProperties(server,await getServers(),revision,edits);
    }catch(error){return {success:false,error:error instanceof Error?error.message:String(error)};}
    finally{release();}
  });
  handleTrusted("getServerProperties", async (_event, id: string) => {
    const server = await getServer(id);
    if (!server) return [];
    return getServerProperties(server.serverPath, server.framework);
  });

  handleTrusted("saveServerProperties", async (_event, id: string, properties: ServerProperty[]) => {
    const release=acquireServerLifecycleLock(id);
    if(!release)return {success:false,error:"Another server operation is in progress"};
    try {
    await assertNetworkTransactionClear();
    const server = await getServer(id);
    if (!server) return { success: false, error: "Server not found" };
    if (server.framework === "Velocity") return { success: false, error: "Edit velocity.toml instead of server.properties" };
    if (server.proxyLink) return {success:false,error:"Properties are managed by the Velocity network. Detach before editing."};
    const result = await saveServerProperties(server.serverPath, properties);
    if (result.success) {
      const maxPlayers = properties.find((property) => property.key === "max-players")?.value;
      if (maxPlayers !== undefined) {
        await updateServerStatus(
          id,
          server.status,
          updatePlayerCapacityString(server.players, maxPlayers)
        );
      }
    }
    return result;
    }catch(error){return {success:false,error:error instanceof Error?error.message:String(error)};}finally{release();}
  });

  handleTrusted("getWhitelist", async (_event, id: string) => {
    const server = await getServer(id);
    if (!server) return [];
    return getWhitelist(server.serverPath);
  });

  handleTrusted("saveWhitelist", async (_event, id: string, players: string[]) => {
    const server = await getServer(id);
    if (!server) return { success: false, error: "Server not found" };
    return saveWhitelist(server.serverPath, players);
  });

  handleTrusted("getBanlist", async (_event, id: string) => {
    const server = await getServer(id);
    if (!server) return [];
    return getBanlist(server.serverPath);
  });

  handleTrusted("saveBanlist", async (_event, id: string, players: string[]) => {
    const server = await getServer(id);
    if (!server) return { success: false, error: "Server not found" };
    return saveBanlist(server.serverPath, players);
  });

  handleTrusted("updateServerSettings", async (_event, id: string, settings: { ramMB?: number; javaPath?: string; backupConfig?: any; useNgrok?: boolean; ngrokUrl?: string; name?: string }) => {
    return updateServerSettings(id, settings);
  });

  handleTrusted("openServerFolder", async (_event, id: string) => {
    const server = await getServer(id);
    if (server) {
      shell.openPath(server.serverPath);
    }
  });

  handleTrusted("exportServer", async (_event, id: string) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    return exportServer(id, mainWindow);
  });

  handleTrusted("importServer", async (_event, zipPath: string, customName: string) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    return importServer(zipPath, customName, mainWindow);
  });

  handleTrusted("openImportDialog", async () => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Select Server Export",
      filters: [{ name: "Zip Files", extensions: ["zip"] }],
      properties: ["openFile"]
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, error: "No file selected" };
    }
    return { success: true, filePath: result.filePaths[0] };
  });

  handleTrusted("getServerDiskUsage", async (_event, serverId: string) => {
    return getServerDiskUsage(serverId);
  });

  handleTrusted("acceptEula", async (_event, serverId: string) => {
    return acceptEula(serverId);
  });

  handleTrusted("listServerFiles", async (_event, serverId: string, relativePath: string) => {
    return listServerFiles(serverId, relativePath);
  });

  handleTrusted("readServerFile", async (_event, serverId: string, relativePath: string) => {
    return readServerFile(serverId, relativePath);
  });

  handleTrusted("readConsole", (event, id: string, reader: number, after?: number) => {
    if (typeof id !== "string" || !id || !Number.isSafeInteger(reader) ||
        (after !== undefined && (!Number.isSafeInteger(after) || after < 0))) {
      throw new Error("Invalid console request");
    }
    return consoleLog.read(event.sender.id, id, reader, after);
  });

  handleTrusted("releaseConsole", (event, reader: number) => {
    if (Number.isSafeInteger(reader)) consoleLog.release(event.sender.id, reader);
  });

  handleTrusted("getServerLogs", async (_event, serverId: string) => {
    return getServerLogs(serverId);
  });

  handleTrusted("writeServerFile", async (_event, serverId: string, relativePath: string, content: string) => {
    return writeServerFile(serverId, relativePath, content);
  });

  handleTrusted("deleteServerFile", async (_event, serverId: string, relativePath: string) => {
    return deleteServerFile(serverId, relativePath);
  });

  handleTrusted("renameServerFile", async (_event, serverId: string, relativePath: string, newName: string) => {
    return renameServerFile(serverId, relativePath, newName);
  });

  handleTrusted("copyServerFile", async (_event, serverId: string, relativePath: string, newName: string) => {
    return copyServerFile(serverId, relativePath, newName);
  });

  async function hybridScope(id: string, type: ModrinthProjectType) {
    const server = await getServer(id);
    if (!server || server.framework !== "Cardboard") throw new Error("Cardboard server not found");
    const { systems } = await readCardboardState(server.serverPath, server.version);
    return { target: cardboardTarget(type, server.version), hybrid: { systems } };
  }

  async function hybridMutation(server: ServerRecord, projectId: string, type: ModrinthProjectType) {
    if (server.status !== "Offline" || isRunning(server.id) || isBackupInProgress(server.id)) {
      throw new Error("Stop the server before changing Cardboard content");
    }
    if (typeof projectId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(projectId) || isSystemProject(projectId)) {
      throw new Error("Invalid project or protected system component");
    }
    const target = cardboardTarget(type, server.version);
    const state = await verifyCardboard(server.serverPath, server.version, server.jarFile);
    const java = server.javaPath ? await getJavaVersion(server.javaPath) : await getRequiredJavaVersion(server.version);
    if (!java) throw new Error("Cannot verify Java");
    return { target, runtime: { minecraft: server.version, fabricloader: state.loader, java: String(java),
      includeLoaderLibraries: true, hybrid: { systems: state.systems } } };
  }

  handleTrusted("searchModrinth", async (_event, params) => {
    if (params.serverId !== undefined) {
      const { target, hybrid } = await hybridScope(params.serverId, params.projectType);
      return searchModrinthProjects({ ...params, ...target }, hybrid);
    }
    return searchModrinthProjects(params);
  });

  handleTrusted("getModrinthProject", async (_event, projectId: string) => {
    return getModrinthProjectDetails(projectId);
  });

  handleTrusted("listModrinthVersions", async (_event, projectId: string, loader?: string, gameVersion?: string, scope?: { serverId: string; projectType: ModrinthProjectType }) => {
    if (scope) {
      const { target, hybrid } = await hybridScope(scope.serverId, scope.projectType);
      return listModrinthVersions(projectId, target.loader, target.gameVersion, hybrid);
    }
    return listModrinthVersions(projectId, loader, gameVersion);
  });

  handleTrusted("listModrinthInstalls", async (_event, id: string, projectType) => {
    const server = await getServer(id);
    if (!server) return [];
    return listModrinthInstalls(server.serverPath, projectType);
  });

  handleTrusted("previewFabricInstall", async (_event, id: string, request) => {
    const release = acquireServerLifecycleLock(id);
    if (!release) throw new Error("Another server operation is in progress");
    try {
      const server = await getServer(id);
      if (server?.framework === "Cardboard") {
        const { target, runtime } = await hybridMutation(server, request?.projectId, request?.projectType);
        return await previewFabricInstall(server.serverPath, { ...request, ...target }, runtime);
      }
      if (!server || server.framework !== "Fabric" || !server.fabricLoaderVersion) throw new Error("Recognized Fabric launcher required");
      if (isRunning(id) || isBackupInProgress(id) || server.status !== "Offline") throw new Error("Stop the Fabric server before changing mods");
      if (!request || request.projectType !== "mod") throw new Error("Invalid Fabric mod request");
      const runtime = { minecraft: server.version, fabricloader: server.fabricLoaderVersion, java: server.javaPath ? undefined : String(await getRequiredJavaVersion(server.version)), includeLoaderLibraries: true };
      return await previewFabricInstall(server.serverPath, { ...request, loader: "fabric", gameVersion: server.version }, runtime);
    } finally { release(); }
  });

  handleTrusted("installModrinthProject", async (_event, id: string, request) => {
    const release = acquireServerLifecycleLock(id);
    if (!release) return { success: false, error: "Another server operation is in progress" };
    try {
      const server = await getServer(id);
      if (!server) return { success: false, error: "Server not found" };
      await assertNoPendingRestore(server.serverPath);
      if (server.framework === "Cardboard") {
        const { target, runtime } = await hybridMutation(server, request?.projectId, request?.projectType);
        return await installModrinthProject(server.serverPath, { ...request, ...target }, runtime);
      }
      if (server.framework === "Fabric") {
        if (isRunning(id) || isBackupInProgress(id) || server.status !== "Offline") throw new Error("Stop the Fabric server before changing mods");
        if (!request || request.projectType !== "mod" || typeof request.projectId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(request.projectId)) throw new Error("Invalid Fabric mod request");
        if (!server.fabricLoaderVersion) throw new Error("Recognized Fabric launcher required");
        const runtime: FabricRuntime = { minecraft: server.version, fabricloader: server.fabricLoaderVersion, java: server.javaPath ? undefined : String(await getRequiredJavaVersion(server.version)), includeLoaderLibraries: true };
        request = { ...request, loader: "fabric", gameVersion: server.version };
        return await installModrinthProject(server.serverPath, request, runtime);
      }
      if (server.framework === "Velocity") {
        if (isRunning(id) || isBackupInProgress(id) || server.status !== "Offline") throw new Error("Stop Velocity before changing plugins");
        if (!request || request.projectType !== "plugin" || typeof request.projectId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(request.projectId)) throw new Error("Invalid Velocity plugin request");
        request = { ...request, projectType:"plugin", loader:"velocity", gameVersion:undefined };
      }
      return await installModrinthProject(server.serverPath, request);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    } finally { release(); }
  });

  handleTrusted("updateModrinthInstall", async (_event, id: string, request) => {
    const release = acquireServerLifecycleLock(id);
    if (!release) return { success: false, updated: false, error: "Another server operation is in progress" };
    try {
      const server = await getServer(id);
      if (!server) return { success: false, updated: false, error: "Server not found" };
      await assertNoPendingRestore(server.serverPath);
      if (server.framework === "Cardboard") {
        const { target, runtime } = await hybridMutation(server, request?.projectId, request?.projectType);
        return await updateModrinthInstall(server.serverPath, { ...request, ...target }, runtime);
      }
      if (server.framework === "Fabric") {
        if (isRunning(id) || isBackupInProgress(id) || server.status !== "Offline") throw new Error("Stop the Fabric server before changing mods");
        if (!request || request.projectType !== "mod" || typeof request.projectId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(request.projectId)) throw new Error("Invalid Fabric mod request");
        if (!server.fabricLoaderVersion) throw new Error("Recognized Fabric launcher required");
        const runtime: FabricRuntime = { minecraft: server.version, fabricloader: server.fabricLoaderVersion, java: server.javaPath ? undefined : String(await getRequiredJavaVersion(server.version)), includeLoaderLibraries: true };
        request = { ...request, loader: "fabric", gameVersion: server.version };
        return await updateModrinthInstall(server.serverPath, request, runtime);
      }
      if (server.framework === "Velocity") {
        if (isRunning(id) || isBackupInProgress(id) || server.status !== "Offline") throw new Error("Stop Velocity before changing plugins");
        if (!request || request.projectType !== "plugin" || typeof request.projectId !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(request.projectId)) throw new Error("Invalid Velocity plugin request");
        request = { ...request, projectType:"plugin", loader:"velocity", gameVersion:undefined };
      }
      return await updateModrinthInstall(server.serverPath, request);
    } catch (error) {
      return { success: false, updated: false, error: error instanceof Error ? error.message : String(error) };
    } finally { release(); }
  });

  handleTrusted("checkForUpdates", () => {
    return checkForUpdates();
  });

  handleTrusted("removeModrinthInstall", async (_event, id: string, projectId: string, projectType: ModrinthProjectType) => {
    const release = acquireServerLifecycleLock(id);
    if (!release) return { success: false, error: "Another server operation is in progress" };
    try {
      const server = await getServer(id);
      if (!server) return { success: false, error: "Server not found" };
      await assertNoPendingRestore(server.serverPath);
      if (server.framework === "Velocity" && (isRunning(id) || isBackupInProgress(id) || server.status !== "Offline")) throw new Error("Stop Velocity before changing plugins");
      if (server.framework === "Cardboard") {
        const { runtime } = await hybridMutation(server, projectId, projectType);
        return await removeModrinthInstall(server.serverPath, projectId, projectType, runtime);
      }
      return await removeModrinthInstall(server.serverPath, projectId, projectType);
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    } finally { release(); }
  });

  handleTrusted("openExternal", async (_event, url: string) => {
    const safeUrl = typeof url === "string" ? getSafeExternalUrl(url) : null;
    if (!safeUrl) {
      return;
    }
    await shell.openExternal(safeUrl);
  });

  // Backup IPC handlers - Fire and Forget pattern
  handleTrusted("createBackup", async (event, serverId: string, name?: string) => {
    console.log("[ipc] createBackup", { serverId, name });
    // Fire and forget - returns immediately with { started: true }
    // Progress updates come via 'backupProgress' event
    return createBackup(serverId, name, event.sender);
  });

  handleTrusted("cancelBackup", async (_event, serverId: string) => {
    console.log("[ipc] cancelBackup", { serverId });
    return { success: cancelBackup(serverId) };
  });

  handleTrusted("getBackupStatus", async (_event, serverId: string) => {
    return getBackupStatus(serverId);
  });

  handleTrusted("isBackupInProgress", async (_event, serverId: string) => {
    return isBackupInProgress(serverId);
  });

  ipcMain.on("rendererLog", (_event, payload: { message: string; data?: unknown }) => {
    if (!isTrustedIpc(_event)) return;
    console.log("[renderer]", payload?.message, payload?.data ?? "");
  });

  handleTrusted("getBackups", async (_event, serverId: string) => {
    return getBackups(serverId);
  });

  handleTrusted("deleteBackup", async (_event, serverId: string, filename: string) => {
    return deleteBackup(serverId, filename);
  });

  handleTrusted("restoreBackup", async (_event, serverId: string, filename: string) => {
    return restoreBackup(serverId, filename);
  });

  // Ngrok IPC handlers
  handleTrusted("installNgrok", async () => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) {
      return { success: false, error: "No window available" };
    }
    return installNgrok(mainWindow, (percent) => {
      mainWindow.webContents.send("ngrokInstallProgress", { percent });
    });
  });

  handleTrusted("startNgrok", async (_event, serverId: string, port?: number) => {
    const mainWindow = BrowserWindow.getAllWindows()[0];
    if (!mainWindow) return { success: false, error: "No window available" };
    return startServerTunnel(serverId, mainWindow, port);
  });

  handleTrusted("stopNgrok", async (_event, serverId: string) => {
    return stopNgrokTunnel(serverId);
  });

  handleTrusted("getNgrokStatus", async (_event, serverId: string) => {
    return getNgrokStatus(serverId);
  });

  handleTrusted("getLocalIp", () => {
    return getLocalIp();
  });

  handleTrusted("configureNgrokAuthtoken", async (_event, authtoken: string) => {
    return configureNgrokAuthtoken(authtoken);
  });

  handleTrusted("isNgrokAuthtokenConfigured", async () => {
    return isAuthtokenConfigured();
  });

  handleTrusted("validateNgrokAuthtoken", async (_event, authtoken: string) => {
    return validateNgrokAuthtoken(authtoken);
  });

  handleTrusted("getNgrokAuthtokenCensored", async () => {
    return getNgrokAuthtokenCensored();
  });

  handleTrusted("isNgrokEnabled", async () => {
    return isNgrokEnabled();
  });

  handleTrusted("setNgrokEnabled", async (_event, enabled: boolean) => {
    return setNgrokEnabled(enabled);
  });

  handleTrusted("removeNgrokAuthtoken", async () => {
    return removeNgrokAuthtoken();
  });

  handleTrusted("getAnalyticsSnapshot", (_event, serverId: string, knownRevision?: string) =>
    getAnalyticsSnapshot(serverId, knownRevision)
  );

  handleTrusted("getAnalyticsData", async (_event, serverId: string) => {
    return getAnalyticsData(serverId);
  });

  // System info IPC handler (for RAM limit validation)
  handleTrusted("getSystemInfo", () => {
    return getSystemInfo();
  });

  handleTrusted("app:ready", async () => {
    await initialStatuses;
    return { ready: true };
  });

});

// Graceful shutdown: stop all running MC servers before quitting
app.on("before-quit", async (e) => {
  if (exitAfterShutdown) return;
  e.preventDefault();
  await shutdownAndExit();
});

// Quit when all windows are closed, except on macOS. There, it's common
// for applications and their menu bar to stay active until the user quits
// explicitly with Cmd + Q.
app.on("window-all-closed", async () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// In this file you can include the rest of your app"s specific main process
// code. You can also put them in separate files and require them here.
