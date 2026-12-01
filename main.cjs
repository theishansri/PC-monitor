const { app, BrowserWindow, dialog, Menu, Notification, shell, Tray, ipcMain, nativeImage } = require('electron');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { removeScannedTemporaryFiles, scanTemporaryFiles } = require('./temp-cleaner.cjs');

const SAMPLE_INTERVAL_MS = 3000;
const CPU_LIMIT_PERCENT = 15;
const CPU_SUSTAINED_SAMPLES = 5;
const MEMORY_LIMIT_BYTES = Math.max(1024 ** 3, os.totalmem() * 0.1);
const CLEANUP_PREVIEW_TTL_MS = 10 * 60 * 1000;
const POWERSHELL_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  'while ($true) {',
  '  $items = @(Get-Process | ForEach-Object {',
  '    try {',
  '      [pscustomobject]@{ id = $_.Id; name = $_.ProcessName; cpuSeconds = [double]$_.CPU; memoryBytes = [long]$_.WorkingSet64 }',
  '    } catch {}',
  '  })',
  '  [pscustomobject]@{ items = $items } | ConvertTo-Json -Compress -Depth 3',
  '  Start-Sleep -Milliseconds 3000',
  '}'
].join('\r\n');

let mainWindow;
let tray;
let monitorProcess;
let quitting = false;
let previousSample;
let lastSamplesByPid = new Map();
let cpuHighCountsByName = new Map();
let activeAlerts = new Set();
let latestSnapshot = { apps: [], sampledAt: null, error: null };
let stdoutBuffer = '';
let lastCleanupScan;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 650,
    minWidth: 700,
    minHeight: 480,
    show: !process.argv.includes('--hidden'),
    title: 'PC Resource Watch',
    backgroundColor: '#f4f6fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function createTray() {
  const iconSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><rect x="3" y="3" width="26" height="26" rx="8" fill="#4263eb"/><path d="M8 17h4l2.5-6 4 11 2.5-5H24" fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>';
  tray = new Tray(nativeImage.createFromBuffer(Buffer.from(iconSvg)));
  tray.setToolTip('PC Resource Watch is monitoring this PC');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open PC Resource Watch', click: () => mainWindow.show() },
    { label: 'Hide window', click: () => mainWindow.hide() },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]));
  tray.on('click', () => {
    if (mainWindow.isVisible()) mainWindow.hide();
    else mainWindow.show();
  });
}

function publishSnapshot(snapshot) {
  latestSnapshot = snapshot;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('monitor:update', snapshot);
  }
}

function handleSample(sample) {
  const now = performance.now();
  const currentPids = new Set();
  const appsByName = new Map();
  const items = Array.isArray(sample.items) ? sample.items : sample.items ? [sample.items] : [];

  for (const item of items) {
    const pid = Number(item.id);
    const cpuSeconds = Number(item.cpuSeconds);
    const memoryBytes = Number(item.memoryBytes);
    if (!Number.isFinite(pid) || !Number.isFinite(cpuSeconds) || !Number.isFinite(memoryBytes)) continue;
    currentPids.add(pid);
    const previous = lastSamplesByPid.get(pid);
    const elapsedSeconds = previous ? (now - previous.sampledAt) / 1000 : 0;
    const cpuPercent = previous && elapsedSeconds > 0
      ? Math.max(0, ((cpuSeconds - previous.cpuSeconds) / elapsedSeconds / os.cpus().length) * 100)
      : 0;
    lastSamplesByPid.set(pid, { cpuSeconds, sampledAt: now });

    const name = String(item.name || 'Unknown process');
    const key = name.toLowerCase();
    const group = appsByName.get(key) || { name, cpuPercent: 0, memoryBytes: 0, instances: 0 };
    group.cpuPercent += cpuPercent;
    group.memoryBytes += memoryBytes;
    group.instances += 1;
    appsByName.set(key, group);
  }

  for (const pid of lastSamplesByPid.keys()) {
    if (!currentPids.has(pid)) lastSamplesByPid.delete(pid);
  }

  const apps = [];
  const currentAlerts = new Set();
  for (const [key, group] of appsByName) {
    group.cpuPercent = Math.min(100, group.cpuPercent);
    const priorCount = cpuHighCountsByName.get(key) || 0;
    const cpuHighCount = group.cpuPercent >= CPU_LIMIT_PERCENT ? priorCount + 1 : 0;
    cpuHighCountsByName.set(key, cpuHighCount);

    const signals = [];
    if (cpuHighCount >= CPU_SUSTAINED_SAMPLES) signals.push('Sustained CPU');
    if (group.memoryBytes >= MEMORY_LIMIT_BYTES) signals.push('High memory');
    const app = { ...group, signals };
    apps.push(app);

    if (signals.length) {
      currentAlerts.add(key);
      if (!activeAlerts.has(key) && Notification.isSupported()) {
        new Notification({
          title: `${group.name} is using significant resources`,
          body: signals.join(' and '),
          silent: true
        }).show();
      }
    }
  }

  for (const key of cpuHighCountsByName.keys()) {
    if (!appsByName.has(key)) cpuHighCountsByName.delete(key);
  }
  activeAlerts = currentAlerts;
  apps.sort((a, b) => Number(b.signals.length > 0) - Number(a.signals.length > 0)
    || b.cpuPercent - a.cpuPercent
    || b.memoryBytes - a.memoryBytes);
  publishSnapshot({
    apps,
    sampledAt: new Date().toISOString(),
    error: null,
    memoryLimitBytes: MEMORY_LIMIT_BYTES,
    cpuLimitPercent: CPU_LIMIT_PERCENT,
    sustainedSamples: CPU_SUSTAINED_SAMPLES,
    sampleIntervalMs: SAMPLE_INTERVAL_MS
  });
}

function startMonitor() {
  if (process.platform !== 'win32') {
    publishSnapshot({ ...latestSnapshot, error: 'Process monitoring is available only on Windows.' });
    return;
  }

  monitorProcess = spawn('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(POWERSHELL_SCRIPT, 'utf16le').toString('base64')
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });

  monitorProcess.stdout.setEncoding('utf8');
  monitorProcess.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        handleSample(JSON.parse(line));
      } catch (error) {
        publishSnapshot({ ...latestSnapshot, error: `Could not read process data: ${error.message}` });
      }
    }
  });

  monitorProcess.stderr.setEncoding('utf8');
  monitorProcess.stderr.on('data', (chunk) => {
    const detail = chunk.trim();
    if (detail) publishSnapshot({ ...latestSnapshot, error: `Windows process monitor: ${detail}` });
  });
  monitorProcess.on('error', (error) => {
    publishSnapshot({ ...latestSnapshot, error: `Could not start the Windows process monitor: ${error.message}` });
  });
  monitorProcess.on('exit', (code) => {
    if (!quitting && code !== 0) {
      publishSnapshot({ ...latestSnapshot, error: `The Windows process monitor exited (code ${code}). Restart PC Resource Watch to try again.` });
    }
  });
}

ipcMain.handle('monitor:get-initial', () => ({
  ...latestSnapshot,
  startupSupported: app.isPackaged,
  startupEnabled: app.isPackaged && app.getLoginItemSettings().openAtLogin,
  memoryLimitBytes: MEMORY_LIMIT_BYTES,
  cpuLimitPercent: CPU_LIMIT_PERCENT,
  sustainedSamples: CPU_SUSTAINED_SAMPLES,
  sampleIntervalMs: SAMPLE_INTERVAL_MS
}));

ipcMain.handle('monitor:set-startup', (_event, enabled) => {
  if (!app.isPackaged) {
    throw new Error('Sign-in startup can be enabled after installing the Windows app.');
  }
  app.setLoginItemSettings({
    openAtLogin: Boolean(enabled),
    path: process.execPath,
    args: ['--hidden']
  });
  return app.getLoginItemSettings().openAtLogin;
});

ipcMain.handle('cleanup:scan', async () => {
  lastCleanupScan = await scanTemporaryFiles();
  return {
    eligibleFileCount: lastCleanupScan.candidates.length,
    eligibleBytes: lastCleanupScan.candidates.reduce((total, file) => total + file.size, 0),
    scannedFileCount: lastCleanupScan.scannedFileCount,
    warningCount: lastCleanupScan.warningCount,
    limitReached: lastCleanupScan.limitReached,
    expiresAt: lastCleanupScan.scannedAt + CLEANUP_PREVIEW_TTL_MS
  };
});

ipcMain.handle('cleanup:run', async () => {
  if (!lastCleanupScan) {
    throw new Error('Scan temporary files before cleaning.');
  }
  if (Date.now() - lastCleanupScan.scannedAt > CLEANUP_PREVIEW_TTL_MS) {
    lastCleanupScan = undefined;
    throw new Error('The preview expired. Scan again before cleaning.');
  }
  if (lastCleanupScan.candidates.length === 0) {
    return { cancelled: false, deleted: 0, skipped: 0, failed: 0, reclaimedBytes: 0 };
  }

  const fileCount = lastCleanupScan.candidates.length;
  const confirmation = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Clean old temporary files?',
    message: `Remove ${fileCount.toLocaleString()} old temporary ${fileCount === 1 ? 'file' : 'files'}?`,
    detail: 'Only unchanged files older than 7 days in your user Temp folder will be removed. Browser profile caches, Downloads, Windows files, and folders are untouched; files that changed or are in use are skipped.',
    buttons: [`Clean ${fileCount.toLocaleString()} files`, 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  });
  if (confirmation.response !== 0) {
    return { cancelled: true, deleted: 0, skipped: 0, failed: 0, reclaimedBytes: 0 };
  }

  const scan = lastCleanupScan;
  lastCleanupScan = undefined;
  return removeScannedTemporaryFiles(scan);
});

ipcMain.handle('startup:open-settings', async () => {
  if (process.platform !== 'win32') {
    throw new Error('Startup Apps settings are available only on Windows.');
  }
  await shell.openExternal('ms-settings:startupapps');
});

app.on('before-quit', () => {
  quitting = true;
  if (monitorProcess && !monitorProcess.killed) monitorProcess.kill();
});

if (process.platform === 'win32' && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    createWindow();
    createTray();
    startMonitor();
    app.on('activate', () => mainWindow.show());
  });
}
