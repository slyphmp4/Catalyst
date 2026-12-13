/**
 * Backup Manager - Asynchronous Implementation with Progress Reporting
 * 
 * This module provides backup operations using adm-zip with proper async
 * yielding to prevent UI blocking in Electron.
 */

import fs from 'fs';
import path from 'path';
import { extractBackupArchive } from './backup-extract';
import { Worker } from 'worker_threads';
import { BackupEntry } from '@shared/types';
import { getServer, updateServerSettings, getServers } from './server-manager';
import { WebContents } from 'electron';
import { isRunning } from './server-runner';
import { resolveSafeServerPath, sanitizeDownloadFileName, renameWithoutOverwrite, assertRegularServerFile } from './safety';
import { acquireServerLifecycleLock } from './server-lifecycle-lock';
import { isNetworkMember, assertNetworkTransactionClear } from './velocity-network';
import { replaceServerFiles, RestoreRollbackError } from './backup-restore';
import { assertNoPendingRestore, markRestorePending, clearPendingRestore } from './restore-guard';

const BACKUP_DIR_NAME = 'backups';

// Backup status tracking for UI updates
interface BackupStatus {
  serverId: string;
  inProgress: boolean;
  percent: number;
  stage: 'idle' | 'calculating' | 'archiving' | 'complete' | 'error';
  error?: string;
}

type ActiveBackup = {
  worker: Worker;
  webContents?: WebContents;
  cancelled: boolean;
};

// Active backups registry to track ongoing backups
const activeBackups = new Map<string, ActiveBackup>();
const backupStatuses = new Map<string, BackupStatus>();
const backupReservations = new Set<string>();
const activeRestores = new Set<string>();

/**
 * Send progress update to the renderer process
 */
function sendProgress(webContents: WebContents | undefined, serverId: string, data: {
  percent: number;
  stage?: string;
  processedFiles?: number;
  totalFiles?: number;
}): void {
  if (webContents && !webContents.isDestroyed()) {
    webContents.send('backupProgress', {
      serverId,
      percent: data.percent,
      stage: data.stage,
      processedFiles: data.processedFiles,
      totalFiles: data.totalFiles
    });
  }
  
  // Update local status
  const status = backupStatuses.get(serverId);
  if (status) {
    status.percent = data.percent;
    if (data.stage) {
      status.stage = data.stage as BackupStatus['stage'];
    }
  }
}

export async function createBackup(
  serverId: string, 
  name?: string, 
  webContents?: WebContents,
  type: 'manual' | 'auto' = 'manual'
): Promise<{ success: boolean; error?: string; backup?: BackupEntry; started?: boolean }> {
  if (activeRestores.has(serverId)) {
    return { success: false, error: 'A restore is in progress for this server' };
  }
  const release = acquireServerLifecycleLock(serverId);
  if (!release) return { success: false, error: 'Another server operation is in progress' };
  try { return await createBackupInternal(serverId, name, webContents, type); }
  finally { release(); }
}

async function createBackupInternal(
  serverId: string,
  name?: string,
  webContents?: WebContents,
  type: 'manual' | 'auto' = 'manual'
): Promise<{ success: boolean; error?: string; backup?: BackupEntry; started?: boolean }> {
  if (backupReservations.has(serverId)) {
    return { 
      success: false, 
      error: 'A backup is already in progress for this server' 
    };
  }

  backupReservations.add(serverId);
  let stagingDirectory: string | undefined;
  try {
    const server = await getServer(serverId);
    if (!server) {
      return { success: false, error: 'Server not found' };
    }

    const serverPath = path.resolve(server.serverPath);
    await assertNoPendingRestore(serverPath);
    const backupsDir = resolveSafeServerPath(serverPath, BACKUP_DIR_NAME);
    await fs.promises.mkdir(backupsDir, { recursive: true });
    const backupsStat = await fs.promises.lstat(backupsDir);
    if (!backupsStat.isDirectory() || backupsStat.isSymbolicLink()) throw new Error('Invalid backup directory');

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const displayName = name?.trim() || (type === 'auto' ? 'Automatic Backup' : 'Manual Backup');
    const safeName = name?.trim() ? name.replace(/[^a-zA-Z0-9-_]/g, '_').slice(0, 100) : type;
    const filename = sanitizeDownloadFileName(`backup-${timestamp}-${safeName}.zip`);
    const zipPath = path.join(backupsDir, filename);
    stagingDirectory = await fs.promises.mkdtemp(path.join(backupsDir, '.catalyst-backup-'));
    const stagedZip = path.join(stagingDirectory, 'archive.zip');

    backupStatuses.set(serverId, {
      serverId,
      inProgress: true,
      percent: 0,
      stage: 'calculating'
    });

    sendProgress(webContents, serverId, { percent: 0, stage: 'calculating' });

    return await new Promise((resolve) => {
      const worker = new Worker(path.join(__dirname, 'backup-worker.js'), {
        workerData: { serverPath, zipPath: stagedZip, excludeDir: backupsDir }
      });
      const active: ActiveBackup = { worker, webContents, cancelled: false };
      activeBackups.set(serverId, active);
      let completion: { size: number } | undefined;
      let failure: string | undefined;
      let exited = false;

      const notify = (channel: string, data: unknown) => {
        try {
          if (webContents && !webContents.isDestroyed()) webContents.send(channel, data);
        } catch { /* A closed renderer must not change backup outcome. */ }
      };

      worker.on('message', (message: { type: string; data: any }) => {
        if (exited || active.cancelled) return;
        if (message.type === 'progress') {
          try { sendProgress(webContents, serverId, message.data); } catch { /* renderer closed */ }
        } else if (message.type === 'error') {
          failure = message.data?.message ?? 'Backup failed';
        } else if (message.type === 'complete') {
          completion = message.data;
        }
      });

      worker.on('error', error => { failure = error.message; });

      // Wait for the worker to stop before publishing or cleaning up its files.
      worker.once('exit', async code => {
        exited = true;
        activeBackups.delete(serverId);
        backupStatuses.delete(serverId);
        try {
          if (active.cancelled) throw new Error('Backup cancelled');
          if (failure || code !== 0 || !completion) {
            throw new Error(failure ?? `Backup worker exited without completion (code ${code})`);
          }
          const stat = await assertRegularServerFile(stagedZip);
          if (!Number.isSafeInteger(completion.size) || completion.size !== stat.size || stat.size === 0) {
            throw new Error('Backup worker produced an invalid archive');
          }
          await renameWithoutOverwrite(stagedZip, zipPath);
          const backup: BackupEntry = {
            name: displayName, filename, path: zipPath, size: stat.size,
            createdAt: new Date().toISOString(), type
          };
          notify('backupProgress', { serverId, percent: 100, stage: 'complete' });
          notify('backupCompleted', { serverId, backup });
          resolve({ success: true, started: true, backup });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          notify('backupProgress', { serverId, percent: -1, error: message });
          resolve({ success: false, error: message });
        }
      });
    });

  } catch (error) {
    activeBackups.delete(serverId);
    backupStatuses.delete(serverId);

    const errorMessage = error instanceof Error ? error.message : String(error);
    if (webContents && !webContents.isDestroyed()) {
      webContents.send('backupProgress', { 
        serverId, 
        percent: -1, 
        error: errorMessage 
      });
    }
    
    return { success: false, error: errorMessage };
  } finally {
    if (stagingDirectory) await fs.promises.rm(stagingDirectory, { recursive: true, force: true }).catch(console.warn);
    backupReservations.delete(serverId);
  }
}

/**
 * Cancel an ongoing backup
 */
export function cancelBackup(serverId: string): boolean {
  const active = activeBackups.get(serverId);
  if (active) {
    active.cancelled = true;
    // Exit handler owns cleanup; cancellation must not race publication.
    void active.worker.terminate().catch(error => console.warn('[BACKUP] Could not terminate worker:', error));
    if (active.webContents && !active.webContents.isDestroyed()) {
      active.webContents.send('backupProgress', {
        serverId,
        percent: -1,
        error: 'Backup cancelled'
      });
    }
    return true;
  }
  return false;
}

/**
 * Get the current backup status for a server
 */
export function getBackupStatus(serverId: string): BackupStatus | undefined {
  return backupStatuses.get(serverId);
}

/**
 * Check if a backup is in progress for a server
 */
export function isBackupInProgress(serverId: string): boolean {
  return backupReservations.has(serverId);
}

export async function getBackups(serverId: string): Promise<BackupEntry[]> {
  const server = await getServer(serverId);
  if (!server) return [];

  let backupsDir: string;
  try {
    backupsDir = resolveSafeServerPath(server.serverPath, BACKUP_DIR_NAME);
    const stat = await fs.promises.lstat(backupsDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
  } catch { return []; }

  const files = await fs.promises.readdir(backupsDir);
  const backups: BackupEntry[] = [];

  for (const file of files) {
    if (!file.endsWith('.zip')) continue;
    try {
      const filePath = path.join(backupsDir, file);
      sanitizeDownloadFileName(file);
      const stat = await assertRegularServerFile(filePath);

      let type: 'manual' | 'auto' = 'manual';
      let name = file;

      // Filename format: backup-<timestamp>-<name>.zip
      // or backup-<timestamp>-auto.zip
      if (file.includes('-auto.zip')) {
        type = 'auto';
        name = 'Automatic Backup';
      } else {
        // Remove prefix and extension to get name
        const prefix = 'backup-';
        if (file.startsWith(prefix)) {
          const rest = file.substring(prefix.length);
          const namePart = rest.substring(rest.indexOf('-', 20) + 1).replace('.zip', '');
          name = namePart; 
        }
      }
      
      // Clean up name underscores
      name = name.replace(/_/g, ' ');

      backups.push({
        name,
        filename: file,
        path: filePath,
        size: stat.size,
        createdAt: stat.birthtime.toISOString(),
        type
      });
    } catch (e) {
      console.warn('[BACKUP] Error reading backup file:', file, e);
    }
  }

  return backups.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function deleteBackup(serverId: string, filename: string): Promise<{ success: boolean; error?: string }> {
  const release = acquireServerLifecycleLock(serverId);
  if (!release) return { success: false, error: 'Another server operation is in progress' };
  try {
    const server = await getServer(serverId);
    if (!server) return { success: false, error: 'Server not found' };
    await assertNoPendingRestore(server.serverPath);
    const name = sanitizeDownloadFileName(filename);
    if (!name.toLowerCase().endsWith('.zip')) throw new Error('Invalid backup filename');
    const target = resolveSafeServerPath(server.serverPath, path.join(BACKUP_DIR_NAME, name));
    await assertRegularServerFile(target);
    await fs.promises.unlink(target);
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
  } finally { release(); }
}

export async function restoreBackup(serverId: string, filename: string): Promise<{ success: boolean; error?: string }> {
  const release = acquireServerLifecycleLock(serverId);
  if (!release) return { success: false, error: 'Server startup or restore is already in progress' };
  if (backupReservations.has(serverId)) {
    release();
    return { success: false, error: 'Wait for the current backup to finish' };
  }
  activeRestores.add(serverId);
  let stagingPath: string | undefined;
  let recoveryPath: string | undefined;
  let preserveRecovery = false;
  let marker: string | undefined;
  try {
    const server = await getServer(serverId);
    if (!server) return { success: false, error: 'Server not found' };
    await assertNetworkTransactionClear();
    if (await isNetworkMember(serverId)) return {success:false,error:'Detach the Velocity network before restoring a backup'};
    if (isRunning(serverId)) return { success: false, error: 'Stop the server before restoring a backup' };

    await assertNoPendingRestore(server.serverPath);
    const safeFilename = sanitizeDownloadFileName(filename);
    if (!safeFilename.toLowerCase().endsWith('.zip')) throw new Error('Invalid backup filename');
    const serverPath = path.resolve(server.serverPath);
    const backupsDir = path.join(serverPath, BACKUP_DIR_NAME);
    const zipPath = path.join(backupsDir, safeFilename);
    for (const directory of [serverPath, backupsDir]) {
      const stat = await fs.promises.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid server or backup directory');
    }
    await assertRegularServerFile(zipPath);

    // Fully verify and stage the archive before changing the live server.
    stagingPath = await fs.promises.mkdtemp(path.join(path.dirname(serverPath), '.catalyst-restore-'));
    await extractBackupArchive(zipPath, stagingPath, BACKUP_DIR_NAME);

    const safetyBackup = await createBackupInternal(serverId, `Before restore ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
    if (!safetyBackup.success) {
      throw new Error(`Could not create pre-restore safety backup: ${safetyBackup.error ?? 'Unknown error'}`);
    }
    recoveryPath = await fs.promises.mkdtemp(path.join(path.dirname(serverPath), '.catalyst-recovery-'));
    // Record recovery locations before the first live-file rename. A leftover marker blocks startup.
    preserveRecovery = true;
    marker = await markRestorePending(serverPath, stagingPath, recoveryPath);
    try {
      await replaceServerFiles(serverPath, stagingPath, recoveryPath, BACKUP_DIR_NAME);
    } catch (error) {
      if (error instanceof RestoreRollbackError && !error.rollbackIncomplete) {
        await clearPendingRestore(marker);
        preserveRecovery = false;
      }
      throw error;
    }
    await clearPendingRestore(marker);
    preserveRecovery = false;
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : 'Unknown error' };
  } finally {
    if (!preserveRecovery) {
      if (recoveryPath) await fs.promises.rm(recoveryPath, { recursive: true, force: true }).catch(console.warn);
      if (stagingPath) await fs.promises.rm(stagingPath, { recursive: true, force: true }).catch(console.warn);
    }
    activeRestores.delete(serverId);
    release();
  }
}

export async function checkAndRunAutoBackups() {
  try {
    const servers = await getServers();
    for (const server of servers) {
      if (server.backupConfig?.enabled) {
        const lastBackup = server.backupConfig.lastBackupAt ? new Date(server.backupConfig.lastBackupAt).getTime() : 0;
        const intervalMs = server.backupConfig.intervalHours * 60 * 60 * 1000;
        const now = Date.now();

        if (now - lastBackup > intervalMs) {
          if (!isBackupInProgress(server.id)) {
            console.log(`[AUTO_BACKUP] Running auto backup for server ${server.name}`);
            const result = await createBackup(server.id, undefined, undefined, 'auto');
            if (result.success) {
              await updateServerSettings(server.id, {
                backupConfig: {
                  ...server.backupConfig,
                  lastBackupAt: new Date().toISOString()
                }
              });
            } else {
              console.warn(`[AUTO_BACKUP] Backup failed for ${server.name}: ${result.error}`);
            }
          } else {
            console.log(`[AUTO_BACKUP] Skipping auto backup for ${server.name} - backup already in progress`);
          }
        }
      }
    }
  } catch (error) {
    console.error("[AUTO_BACKUP] Error checking auto backups:", error);
  }
}
