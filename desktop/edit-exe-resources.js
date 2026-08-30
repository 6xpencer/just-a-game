/**
 * Injects the app icon + Windows version metadata into a packaged
 * Electron .exe — pure JavaScript via `resedit` (no Wine needed).
 *
 * Usage: NODE_PATH=<resedit node_modules> node edit-exe-resources.js <exe> <ico>
 */
const fs = require('fs');
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');

const [exePath, icoPath] = process.argv.slice(2);
if (!exePath || !icoPath) {
  console.error('usage: node edit-exe-resources.js <app.exe> <icon.ico>');
  process.exit(1);
}

const before = fs.statSync(exePath).size;
const exe = NtExecutable.from(fs.readFileSync(exePath));
const res = NtExecutableResource.from(exe);

// --- icon (replaces the stock Electron icon group #1) ---
const iconFile = Data.IconFile.from(fs.readFileSync(icoPath));
Resource.IconGroupEntry.replaceIconsForResource(
  res.entries,
  1,
  1033,
  iconFile.icons.map((i) => i.data)
);

// --- version info block (what Explorer's Properties dialog shows) ---
const vi = Resource.VersionInfo.createEmpty();
vi.setFileVersion(1, 0, 0, 0);
vi.setProductVersion(1, 0, 0, 0);
vi.setStringValues({ lang: 1033, codepage: 1200 }, {
  ProductName: 'Operation Sandstorm',
  FileDescription: 'Operation Sandstorm — offline-capable desktop FPS',
  CompanyName: 'Task Force 141',
  LegalCopyright: 'Play it loud.',
  OriginalFilename: 'OperationSandstorm.exe',
  ProductVersion: '1.0.0',
  FileVersion: '1.0.0',
});
vi.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));

const after = fs.statSync(exePath).size;
console.log(`    exe resources injected: ${(before / 1048576).toFixed(1)}MB -> ${(after / 1048576).toFixed(1)}MB`);
