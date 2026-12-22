import type { ReadConsole, ReleaseConsole } from "@shared/console";
import {
  GetVersionsFn,
  GetWindowStateFn,
  OnWindowStateChangedFn,
  OnResizeStepFn,
  ResizeWindowFn,
  SetAlwaysOnTopFn,
  GetAppPreferencesFn,
  UpdateAppPreferencesFn,
  GetAiAssistantSettingsFn,
  UpdateAiAssistantSettingsFn,
  SendAiAssistantMessageFn,
  ApplyAiAssistantActionFn,
  WindowControlFn,
  CreateServerFn,
  GetServersFn,
  GetServerFn,
  DeleteServerFn,
  OnServerCreationProgressFn,
  StartServerFn,
  StopServerFn,
  RestartServerFn,
  ExportServerFn,
  ImportServerFn,
  SendCommandFn,
  OnServerStatusFn,
  GetServerPropertiesFn,
  SaveServerPropertiesFn,
  GetWhitelistFn,
  SaveWhitelistFn,
  GetBanlistFn,
  SaveBanlistFn,
  UpdateServerSettingsFn,
  OpenServerFolderFn,
  OnServerStatsFn,
  AcceptEulaFn,
  ListServerFilesFn,
  ReadServerFileFn,
  WriteServerFileFn,
  DeleteServerFileFn,
  RenameServerFileFn,
  CopyServerFileFn,
  GetServerLogsFn,
  SearchModrinthFn,
  GetModrinthProjectFn,
  ListModrinthVersionsFn,
  ListModrinthInstallsFn,
  InstallModrinthProjectFn,
  UpdateModrinthInstallFn,
  RemoveModrinthInstallFn,
  OpenExternalFn,
  CheckForUpdatesFn,
  CreateBackupFn,
  GetBackupsFn,
  DeleteBackupFn,
  RestoreBackupFn,
  CancelBackupFn,
  GetBackupStatusFn,
  IsBackupInProgressFn,
  OnBackupProgressFn,
  OnBackupCompletedFn,
  LogToMainFn,
  InstallNgrokFn,
  StartNgrokFn,
  StopNgrokFn,
  GetNgrokStatusFn,
  OnNgrokUrlChangedFn,
  GetLocalIpFn,
  GetAnalyticsDataFn,
  GetAnalyticsSnapshotFn,
} from "@shared/types";

// Type definition for the preload process
declare global {
  interface Window {
    context: {
      getVersions: GetVersionsFn;
      triggerIPC: () => void;
      resizeWindow: ResizeWindowFn;
      windowControl: WindowControlFn;
      getWindowState: GetWindowStateFn;
      setAlwaysOnTop: SetAlwaysOnTopFn;
      getAppPreferences: GetAppPreferencesFn;
      updateAppPreferences: UpdateAppPreferencesFn;
      getAiAssistantSettings: GetAiAssistantSettingsFn;
      updateAiAssistantSettings: UpdateAiAssistantSettingsFn;
      sendAiAssistantMessage: SendAiAssistantMessageFn;
      applyAiAssistantAction: ApplyAiAssistantActionFn;
      onWindowStateChanged: OnWindowStateChangedFn;
      onResizeStep: OnResizeStepFn;
      listServerVersions: (platform: string) => Promise<import("@shared/types").ServerVersionCatalog>;
      updateCardboard: (id: string, action: "update" | "rollback") => Promise<{ success: boolean; changed?: boolean; error?: string }>;
      listFabricLoaders: (version: string) => Promise<import("@shared/types").FabricLoaderCatalog>;
      updateFabricLoader: (id: string, selection: string) => Promise<{ success: boolean; error?: string }>;
      createServer: CreateServerFn;
      getServers: GetServersFn;
      changeVelocityNetwork: (proxyId:string, action:import("../shared/velocity-network").NetworkAction)=>Promise<import("../shared/velocity-network").NetworkResult>;
      getServer: GetServerFn;
      deleteServer: DeleteServerFn;
      onServerCreationProgress: OnServerCreationProgressFn;
      getServerLogs: GetServerLogsFn;
      startServer: StartServerFn;
      stopServer: StopServerFn;
      restartServer: RestartServerFn;
      sendCommand: SendCommandFn;
      readConsole: ReadConsole;
      releaseConsole: ReleaseConsole;
      onServerStatus: OnServerStatusFn;
      getVelocityProperties: (id:string)=>Promise<import("../shared/velocity-properties").VelocityPropertiesResult>;
      saveVelocityProperties: (id:string,revision:string,edits:import("../shared/velocity-properties").VelocityPropertyEdit[])=>Promise<import("../shared/velocity-properties").VelocityPropertiesResult>;
      getServerProperties: GetServerPropertiesFn;
      saveServerProperties: SaveServerPropertiesFn;
      getWhitelist: GetWhitelistFn;
      saveWhitelist: SaveWhitelistFn;
      getBanlist: GetBanlistFn;
      saveBanlist: SaveBanlistFn;
      updateServerSettings: UpdateServerSettingsFn;
      openServerFolder: OpenServerFolderFn;
      exportServer: ExportServerFn;
      importServer: ImportServerFn;
      openImportDialog: () => Promise<{ success: boolean; error?: string; filePath?: string }>;
      getServerDiskUsage: (serverId: string) => Promise<{ success: boolean; bytes?: number; error?: string }>;
      onServerStats: OnServerStatsFn;
      acceptEula: AcceptEulaFn;
      listServerFiles: ListServerFilesFn;
      readServerFile: ReadServerFileFn;
      writeServerFile: WriteServerFileFn;
      deleteServerFile: DeleteServerFileFn;
      renameServerFile: RenameServerFileFn;
      copyServerFile: CopyServerFileFn;
      searchModrinth: SearchModrinthFn;
      getModrinthProject: GetModrinthProjectFn;
      listModrinthVersions: ListModrinthVersionsFn;
      listModrinthInstalls: ListModrinthInstallsFn;
      previewFabricInstall: (id: string, request: import("@shared/types").ModrinthInstallRequest) => Promise<import("@shared/types").FabricInstallPreview>;
      installModrinthProject: InstallModrinthProjectFn;
      updateModrinthInstall: UpdateModrinthInstallFn;
      removeModrinthInstall: RemoveModrinthInstallFn;
      openExternal: OpenExternalFn;
      checkForUpdates: CheckForUpdatesFn;
      createBackup: CreateBackupFn;
      getBackups: GetBackupsFn;
      deleteBackup: DeleteBackupFn;
      restoreBackup: RestoreBackupFn;
      cancelBackup: CancelBackupFn;
      getBackupStatus: GetBackupStatusFn;
      isBackupInProgress: IsBackupInProgressFn;
      onBackupProgress: OnBackupProgressFn;
      onBackupCompleted: OnBackupCompletedFn;
      logToMain: LogToMainFn;
      installNgrok: InstallNgrokFn;
      startNgrok: StartNgrokFn;
      stopNgrok: StopNgrokFn;
      getNgrokStatus: GetNgrokStatusFn;
      getLocalIp: GetLocalIpFn;
      onNgrokUrlChanged: OnNgrokUrlChangedFn;
      onNgrokInstallProgress: (handler: (data: { percent: number }) => void) => () => void;
      configureNgrokAuthtoken: (authtoken: string) => Promise<{ success: boolean; error?: string }>;
      isNgrokAuthtokenConfigured: () => Promise<boolean>;
      validateNgrokAuthtoken: (authtoken: string) => Promise<{ valid: boolean; error?: string }>;
      getNgrokAuthtokenCensored: () => Promise<string | null>;
      isNgrokEnabled: () => Promise<boolean>;
      setNgrokEnabled: (enabled: boolean) => Promise<void>;
      removeNgrokAuthtoken: () => Promise<{ success: boolean; error?: string }>;
      getAnalyticsData: GetAnalyticsDataFn;
      getAnalyticsSnapshot: GetAnalyticsSnapshotFn;
      getSystemInfo: () => Promise<{ totalMemoryMB: number; maxRamMB: number }>;
      // App readiness
      appReady: () => Promise<{ ready: boolean }>;
    };
  }
}
