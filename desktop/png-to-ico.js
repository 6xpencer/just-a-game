/**
 * Minimal PNG → .ICO wrapper (no dependencies).
 * Produces a Vista+ style ICO that embeds the PNG bytes directly.
 * The PNG should be 256x256 (encoded as width/height = 0 in the entry).
 *
 * Usage: node png-to-ico.js icon.png icon.ico
 */
const fs = require('fs');

const [, , pngPath, icoPath] = process.argv;
if (!pngPath || !icoPath) {
  console.error('usage: node png-to-ico.js <in.png> <out.ico>');
  process.exit(1);
}

const png = fs.readFileSync(pngPath);
if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) {
  console.error('not a PNG file:', pngPath);
  process.exit(1);
}

const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(1, 4); // image count

const entry = Buffer.alloc(16);
entry.writeUInt8(0, 0); // width  (0 = 256)
entry.writeUInt8(0, 1); // height (0 = 256)
entry.writeUInt8(0, 2); // palette size
entry.writeUInt8(0, 3); // reserved
entry.writeUInt16LE(1, 4); // color planes
entry.writeUInt16LE(32, 6); // bits per pixel
entry.writeUInt32LE(png.length, 8); // image size
entry.writeUInt32LE(22, 12); // image offset (6 + 16)

fs.writeFileSync(icoPath, Buffer.concat([header, entry, png]));
console.log(`wrote ${icoPath} (${png.length} byte png)`);
