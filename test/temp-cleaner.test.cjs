const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { afterEach, test } = require('node:test');
const { removeScannedTemporaryFiles, scanTemporaryFiles } = require('../temp-cleaner.cjs');

let testRoot;

afterEach(async () => {
  if (testRoot) {
    await fs.rm(testRoot, { recursive: true, force: true });
    testRoot = undefined;
  }
});

async function createTempRoot() {
  testRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-resource-watch-test-'));
  return testRoot;
}

async function setOld(filePath) {
  const oldDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  await fs.utimes(filePath, oldDate, oldDate);
}

test('scans and removes only old regular files under the user temp folder', async () => {
  const root = await createTempRoot();
  const oldFile = path.join(root, 'old.tmp');
  const nestedFolder = path.join(root, 'nested');
  const nestedOldFile = path.join(nestedFolder, 'nested-old.tmp');
  const recentFile = path.join(root, 'recent.tmp');
  await fs.mkdir(nestedFolder);
  await fs.writeFile(oldFile, 'old');
  await fs.writeFile(nestedOldFile, 'nested-old');
  await fs.writeFile(recentFile, 'recent');
  await setOld(oldFile);
  await setOld(nestedOldFile);

  const scan = await scanTemporaryFiles({ tempRoot: root, homeDir: os.homedir() });
  assert.equal(scan.candidates.length, 2);

  const result = await removeScannedTemporaryFiles(scan);
  assert.equal(result.deleted, 2);
  assert.equal(result.reclaimedBytes, 13);
  await assert.rejects(fs.access(oldFile));
  await assert.rejects(fs.access(nestedOldFile));
  await fs.access(recentFile);
});

test('skips a file changed after it was scanned', async () => {
  const root = await createTempRoot();
  const filePath = path.join(root, 'changed.tmp');
  await fs.writeFile(filePath, 'same size');
  await setOld(filePath);

  const scan = await scanTemporaryFiles({ tempRoot: root, homeDir: os.homedir() });
  await fs.utimes(filePath, new Date(), new Date());
  const result = await removeScannedTemporaryFiles(scan);

  assert.equal(result.deleted, 0);
  assert.equal(result.skipped, 1);
  await fs.access(filePath);
});

test('refuses to scan a folder outside the user profile', async () => {
  const root = await createTempRoot();
  await assert.rejects(
    scanTemporaryFiles({ tempRoot: root, homeDir: path.join(path.dirname(root), 'other-home') }),
    /outside your user profile/
  );
});
