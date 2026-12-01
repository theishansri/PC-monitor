const processList = document.getElementById('process-list');
const startupToggle = document.getElementById('startup-toggle');
const startupHelp = document.getElementById('startup-help');
const monitorError = document.getElementById('monitor-error');
const scanCleanupButton = document.getElementById('scan-cleanup');
const runCleanupButton = document.getElementById('run-cleanup');
const cleanupStatus = document.getElementById('cleanup-status');
const startupSettingsStatus = document.getElementById('startup-settings-status');

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function render(snapshot) {
  const apps = snapshot.apps || [];
  document.getElementById('process-count').textContent = apps.reduce((total, app) => total + app.instances, 0).toLocaleString();
  document.getElementById('attention-count').textContent = apps.filter((app) => app.signals.length > 0).length.toLocaleString();
  document.getElementById('cpu-limit').textContent = `${snapshot.cpuLimitPercent || 15}%`;
  document.getElementById('memory-limit').textContent = formatBytes(snapshot.memoryLimitBytes);
  document.getElementById('live-status').textContent = snapshot.error ? 'Monitor needs attention' : 'Monitoring';
  monitorError.hidden = !snapshot.error;
  monitorError.textContent = snapshot.error || '';

  if (snapshot.sampledAt) {
    document.getElementById('last-updated').textContent = `Updated ${new Date(snapshot.sampledAt).toLocaleTimeString()}`;
  }

  if (!apps.length) {
    processList.innerHTML = '<tr><td class="empty" colspan="5">No process data available yet.</td></tr>';
    return;
  }

  processList.innerHTML = '';
  for (const app of apps) {
    const row = document.createElement('tr');
    const signalText = app.signals.length
      ? app.signals.map((signal) => `<span class="signal${signal === 'High memory' ? ' memory' : ''}">${signal}</span>`).join('')
      : '<span class="no-signal">—</span>';
    row.innerHTML = `<td class="process-name"></td><td>${app.cpuPercent.toFixed(1)}%</td><td>${formatBytes(app.memoryBytes)}</td><td>${app.instances}</td><td>${signalText}</td>`;
    row.firstElementChild.textContent = app.name;
    processList.appendChild(row);
  }
}

scanCleanupButton.addEventListener('click', async () => {
  scanCleanupButton.disabled = true;
  runCleanupButton.disabled = true;
  cleanupStatus.className = 'cleanup-status';
  cleanupStatus.textContent = 'Scanning your user Temp folder…';
  try {
    const scan = await window.pcResourceWatch.scanTempFiles();
    if (scan.eligibleFileCount === 0) {
      cleanupStatus.textContent = 'No eligible files found. Newer temporary files were left untouched.';
    } else {
      cleanupStatus.textContent = `Found ${scan.eligibleFileCount.toLocaleString()} files (${formatBytes(scan.eligibleBytes)}) older than 7 days. Review and confirm to remove them.`;
      runCleanupButton.disabled = false;
    }
    if (scan.warningCount || scan.limitReached) {
      cleanupStatus.textContent += ` Some folders could not be fully scanned${scan.limitReached ? ' because the safety scan limit was reached' : ''}.`;
      cleanupStatus.className = 'cleanup-status warning';
    }
  } catch (error) {
    cleanupStatus.textContent = `Scan failed: ${error.message}`;
    cleanupStatus.className = 'cleanup-status error';
  } finally {
    scanCleanupButton.disabled = false;
  }
});

runCleanupButton.addEventListener('click', async () => {
  runCleanupButton.disabled = true;
  scanCleanupButton.disabled = true;
  cleanupStatus.textContent = 'Waiting for confirmation…';
  try {
    const result = await window.pcResourceWatch.cleanTempFiles();
    if (result.cancelled) {
      cleanupStatus.textContent = 'Cancelled. No files were removed.';
    } else {
      cleanupStatus.textContent = `Removed ${result.deleted.toLocaleString()} files and freed ${formatBytes(result.reclaimedBytes)}. ${result.skipped.toLocaleString()} changed or in-use files were left alone${result.failed ? `; ${result.failed.toLocaleString()} could not be removed` : ''}.`;
      if (result.failed) cleanupStatus.className = 'cleanup-status warning';
    }
  } catch (error) {
    cleanupStatus.textContent = `Cleanup failed: ${error.message}`;
    cleanupStatus.className = 'cleanup-status error';
  } finally {
    runCleanupButton.disabled = true;
    scanCleanupButton.disabled = false;
  }
});

document.getElementById('open-startup-settings').addEventListener('click', async () => {
  startupSettingsStatus.textContent = '';
  try {
    await window.pcResourceWatch.openStartupSettings();
  } catch (error) {
    startupSettingsStatus.textContent = error.message;
    startupSettingsStatus.className = 'cleanup-status error';
  }
});

startupToggle.addEventListener('change', async () => {
  startupToggle.disabled = true;
  try {
    startupToggle.checked = await window.pcResourceWatch.setStartupEnabled(startupToggle.checked);
    startupHelp.textContent = startupToggle.checked
      ? 'This app will start minimized to the system tray when you sign in.'
      : 'This app will not start automatically when you sign in.';
  } catch (error) {
    startupToggle.checked = false;
    startupHelp.textContent = error.message;
  } finally {
    startupToggle.disabled = false;
  }
});

window.pcResourceWatch.onUpdate(render);
window.pcResourceWatch.getInitialData().then((initialData) => {
  startupToggle.disabled = !initialData.startupSupported;
  startupToggle.checked = initialData.startupEnabled;
  if (initialData.startupSupported) {
    startupHelp.textContent = startupToggle.checked
      ? 'This app starts minimized to the system tray when you sign in.'
      : 'Enable this option to start the monitor when you sign in.';
  }
  render(initialData);
}).catch((error) => {
  monitorError.hidden = false;
  monitorError.textContent = `Could not load monitor settings: ${error.message}`;
});
