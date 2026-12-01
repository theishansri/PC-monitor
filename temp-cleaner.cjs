const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const MIN_FILE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SCANNED_FILES = 50000;
const MAX_DIRECTORY_DEPTH = 32;

function isInside(parentPath, targetPath) {
  const relativePath = path.relative(parentPath, targetPath);
  return relativePath !== ''
    && relativePath !== '..'
    && !relativePath.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relativePath);
}

function assertSafeRoot(tempRoot, homeDir) {
  const root = path.resolve(tempRoot);
  const home = path.resolve(homeDir);
  if (!isInside(home, root)) {
    throw new Error('The temporary folder is outside your user profile; safe cleanup is unavailable.');
  }
  return root;
}

async function assertSafeParentDirectories(root, filePath) {
  let current = path.dirname(filePath);
  while (path.resolve(current).toLowerCase() !== path.resolve(root).toLowerCase()) {
    if (!isInside(root, current)) throw new Error('A temporary file path is outside the safe folder.');
    const stats = await fs.lstat(current);
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error('A temporary file parent is no longer a regular folder.');
    }
    current = path.dirname(current);
  }

  const rootStats = await fs.lstat(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new Error('The user Temp folder is no longer a regular folder.');
  }
}

async function scanTemporaryFiles({
  tempRoot = os.tmpdir(),
  homeDir = os.homedir(),
  now = Date.now()
} = {}) {
  const root = assertSafeRoot(tempRoot, homeDir);
  const cutoffTime = now - MIN_FILE_AGE_MS;
  const candidates = [];
  let scannedFileCount = 0;
  let warningCount = 0;
  let limitReached = false;

  async function visit(directory, depth) {
    if (limitReached) return;
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code !== 'ENOENT') warningCount += 1;
      return;
    }

    for (const entry of entries) {
      if (limitReached) return;
      if (entry.isSymbolicLink()) continue;
      const filePath = path.resolve(directory, entry.name);
      if (!isInside(root, filePath)) {
        warningCount += 1;
        continue;
      }

      if (entry.isDirectory()) {
        if (depth >= MAX_DIRECTORY_DEPTH) {
          warningCount += 1;
          continue;
        }
        await visit(filePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (scannedFileCount >= MAX_SCANNED_FILES) {
        limitReached = true;
        return;
      }
      scannedFileCount += 1;

      try {
        const stats = await fs.lstat(filePath);
        if (stats.isFile() && !stats.isSymbolicLink() && stats.mtimeMs < cutoffTime) {
          candidates.push({ filePath, size: stats.size, mtimeMs: stats.mtimeMs });
        }
      } catch (error) {
        if (error.code !== 'ENOENT') warningCount += 1;
      }
    }
  }

  const rootStats = await fs.lstat(root);
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    throw new Error('The user Temp folder is not a regular folder; safe cleanup is unavailable.');
  }
  await visit(root, 0);

  return {
    root,
    cutoffTime,
    scannedAt: now,
    scannedFileCount,
    warningCount,
    limitReached,
    candidates
  };
}

async function removeScannedTemporaryFiles(scan) {
  const result = { deleted: 0, skipped: 0, failed: 0, reclaimedBytes: 0 };

  for (const candidate of scan.candidates) {
    if (!isInside(scan.root, candidate.filePath)) {
      result.skipped += 1;
      continue;
    }

    try {
      await assertSafeParentDirectories(scan.root, candidate.filePath);
      const stats = await fs.lstat(candidate.filePath);
      if (!stats.isFile()
        || stats.isSymbolicLink()
        || stats.size !== candidate.size
        || stats.mtimeMs !== candidate.mtimeMs
        || stats.mtimeMs >= scan.cutoffTime) {
        result.skipped += 1;
        continue;
      }

      await fs.unlink(candidate.filePath);
      result.deleted += 1;
      result.reclaimedBytes += candidate.size;
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES') {
        result.skipped += 1;
      } else {
        result.failed += 1;
      }
    }
  }
  return result;
}

module.exports = { removeScannedTemporaryFiles, scanTemporaryFiles };
