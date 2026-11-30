// Packs dist/linux-unpacked into an AppImage and a .tar.gz without Linux tools, so it also works
// on Windows (electron-builder's AppImage step needs symlink rights there, and its tarball loses
// the executable bits).
// An AppImage is the type-2 runtime (a small ELF) followed by a SquashFS image of the app folder.
// This writes a plain SquashFS 4.0 image: zstd blocks, no fragments, no xattrs, all files owned by root.
//
//   node package-linux.js   -> dist/LightsOut-<version>-x86_64.AppImage
//                              dist/LightsOut-<version>-x64.tar.gz
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const here = __dirname;
const pkg = require('./package.json');
const unpacked = path.join(here, 'dist', 'linux-unpacked');
const runtimeUrl = 'https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64';
const runtimeFile = path.join(here, 'build-res', 'runtime-x86_64');
const out = path.join(here, 'dist', `LightsOut-${pkg.version}-x86_64.AppImage`);
const tarOut = path.join(here, 'dist', `LightsOut-${pkg.version}-x64.tar.gz`);

const BLOCK = 131072, BLOCK_LOG = 17, META = 8192;
const EXEC = new Set(['AppRun', 'lights-out', 'chrome-sandbox', 'chrome_crashpad_handler']);
const MTIME = Math.floor(Date.now() / 1000);

// ---------- build the AppDir tree in memory ----------
// node: { name, dir:true, children:[] } | { name, data:()=>Buffer, size, mode }
function scan(dir, name) {
  const node = { name, dir: true, children: [] };
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) node.children.push(scan(p, e.name));
    else if (e.isFile()) node.children.push(fileNode(e.name, () => fs.readFileSync(p), fs.statSync(p).size));
  }
  return node;
}
function fileNode(name, data, size) {
  const exec = EXEC.has(name) || /\.so(\.\d+)*$/.test(name);
  return { name, data, size, mode: exec ? 0o755 : 0o644 };
}
const bufNode = (name, buf, mode) => Object.assign(fileNode(name, () => buf, buf.length), mode ? { mode } : {});

const appRun = Buffer.from([
  '#!/bin/sh',
  'HERE="$(dirname "$(readlink -f "$0")")"',
  '# Only local, bundled content is ever loaded, and the Chromium sandbox helper cannot be',
  '# setuid inside an AppImage, so run without it (as most Electron AppImages do).',
  'exec "$HERE/lights-out" --no-sandbox "$@"', ''
].join('\n'));
const desktop = Buffer.from([
  '[Desktop Entry]', 'Type=Application', 'Name=Lights Out', 'Comment=Retro screensavers and control panel',
  'Exec=AppRun %U', 'Icon=lights-out', 'Categories=Utility;', 'Keywords=screensaver;screen saver;retro;',
  'StartupWMClass=Lights Out', 'X-AppImage-Version=' + pkg.version, ''
].join('\n'));
const icon = fs.readFileSync(path.join(here, 'build-res', 'icon.png'));

// ---------- SquashFS writer ----------
class Meta { // metadata stream stored as uncompressed 8 KiB blocks
  constructor() { this.bytes = []; this.len = 0; }
  ref() { return { block: Math.floor(this.len / META) * (META + 2), offset: this.len % META }; }
  push(buf) { this.bytes.push(buf); this.len += buf.length; }
  encode() {
    const all = Buffer.concat(this.bytes), parts = [];
    for (let i = 0; i < all.length; i += META) {
      const chunk = all.subarray(i, i + META), h = Buffer.alloc(2);
      h.writeUInt16LE(chunk.length | 0x8000); // 0x8000 = stored uncompressed
      parts.push(h, chunk);
    }
    return Buffer.concat(parts);
  }
}

function buildSquashfs(root) {
  // inode numbers: breadth-first so siblings are close together
  let n = 0;
  const queue = [root];
  while (queue.length) { const x = queue.shift(); x.ino = ++n; if (x.dir) { x.children.sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name))); queue.push(...x.children); } }
  const inodeCount = n;

  const chunks = [Buffer.alloc(96)]; // superblock first, filled in at the end
  let pos = 96;
  const inodes = new Meta(), dirs = new Meta();

  function header(type, mode, ino) {
    const b = Buffer.alloc(16);
    b.writeUInt16LE(type, 0); b.writeUInt16LE(mode, 2); b.writeUInt16LE(0, 4); b.writeUInt16LE(0, 6);
    b.writeUInt32LE(MTIME, 8); b.writeUInt32LE(ino, 12);
    return b;
  }

  function writeFile(node) {
    const data = node.data();
    if (data.length !== node.size) throw new Error('size changed: ' + node.name);
    if (data.length > 0xffffffff) throw new Error('file too large: ' + node.name);
    const start = pos, sizes = [];
    for (let i = 0; i < data.length; i += BLOCK) {
      const raw = data.subarray(i, i + BLOCK);
      const z = zlib.zstdCompressSync(raw, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 } });
      if (z.length < raw.length) { chunks.push(z); pos += z.length; sizes.push(z.length); }
      else { chunks.push(raw); pos += raw.length; sizes.push(raw.length | 0x1000000); } // bit 24 = uncompressed
    }
    node.ref = inodes.ref();
    const body = Buffer.alloc(16 + 4 * sizes.length);
    body.writeUInt32LE(start, 0); body.writeUInt32LE(0xffffffff, 4); body.writeUInt32LE(0, 8); body.writeUInt32LE(data.length, 12);
    sizes.forEach((s, i) => body.writeUInt32LE(s >>> 0, 16 + 4 * i));
    inodes.push(Buffer.concat([header(2, node.mode, node.ino), body]));
  }

  function writeDir(node, parentIno) {
    for (const c of node.children) c.dir ? writeDir(c, node.ino) : writeFile(c);
    // directory listing: runs of entries whose inodes share one metadata block
    const start = dirs.ref(), parts = [];
    let i = 0;
    while (i < node.children.length) {
      const first = node.children[i];
      let j = i;
      while (j < node.children.length && j - i < 256 && node.children[j].ref.block === first.ref.block &&
             Math.abs(node.children[j].ino - first.ino) < 32767) j++;
      const h = Buffer.alloc(12);
      h.writeUInt32LE(j - i - 1, 0); h.writeUInt32LE(first.ref.block, 4); h.writeUInt32LE(first.ino, 8);
      parts.push(h);
      for (let k = i; k < j; k++) {
        const c = node.children[k], name = Buffer.from(c.name), e = Buffer.alloc(8);
        e.writeUInt16LE(c.ref.offset, 0); e.writeInt16LE(c.ino - first.ino, 2);
        e.writeUInt16LE(c.dir ? 1 : 2, 4); e.writeUInt16LE(name.length - 1, 6);
        parts.push(e, name);
      }
      i = j;
    }
    const listing = Buffer.concat(parts);
    if (listing.length + 3 > 0xffff) throw new Error('directory too large: ' + node.name);
    dirs.push(listing);
    node.ref = inodes.ref();
    const body = Buffer.alloc(16);
    body.writeUInt32LE(start.block, 0);
    body.writeUInt32LE(2 + node.children.filter(c => c.dir).length, 4);
    body.writeUInt16LE(listing.length + 3, 8); body.writeUInt16LE(start.offset, 10);
    body.writeUInt32LE(parentIno, 12);
    inodes.push(Buffer.concat([header(1, 0o755, node.ino), body]));
  }

  writeDir(root, inodeCount + 1);

  const inodeTable = pos; const ib = inodes.encode(); chunks.push(ib); pos += ib.length;
  const dirTable = pos; const db = dirs.encode(); chunks.push(db); pos += db.length;
  const fragTable = pos; // empty
  const idBlockPos = pos; const ids = Buffer.from([4, 0x80, 0, 0, 0, 0]); chunks.push(ids); pos += ids.length; // one uncompressed block holding uid/gid 0
  const idTable = pos; const idx = Buffer.alloc(8); idx.writeBigUInt64LE(BigInt(idBlockPos)); chunks.push(idx); pos += 8;
  const bytesUsed = pos;
  const pad = (4096 - (pos % 4096)) % 4096; chunks.push(Buffer.alloc(pad));

  const sb = chunks[0], NONE = 0xffffffffffffffffn;
  sb.writeUInt32LE(0x73717368, 0); sb.writeUInt32LE(inodeCount, 4); sb.writeUInt32LE(MTIME, 8);
  sb.writeUInt32LE(BLOCK, 12); sb.writeUInt32LE(0, 16);
  sb.writeUInt16LE(6, 20);              // compression: zstd
  sb.writeUInt16LE(BLOCK_LOG, 22);
  sb.writeUInt16LE(0x0010 | 0x0200 | 0x0001 | 0x0800, 24); // no fragments, no xattrs, inodes + ids stored uncompressed
  sb.writeUInt16LE(1, 26); sb.writeUInt16LE(4, 28); sb.writeUInt16LE(0, 30);
  sb.writeBigUInt64LE(BigInt(root.ref.block) << 16n | BigInt(root.ref.offset), 32);
  sb.writeBigUInt64LE(BigInt(bytesUsed), 40);
  sb.writeBigUInt64LE(BigInt(idTable), 48);
  sb.writeBigUInt64LE(NONE, 56);        // xattr table
  sb.writeBigUInt64LE(BigInt(inodeTable), 64);
  sb.writeBigUInt64LE(BigInt(dirTable), 72);
  sb.writeBigUInt64LE(BigInt(fragTable), 80);
  sb.writeBigUInt64LE(NONE, 88);        // export table
  return Buffer.concat(chunks);
}


// ---------- tar.gz writer (ustar) ----------
function buildTar(root, top) {
  const parts = [];
  function hdr(name, size, mode, type) {
    const h = Buffer.alloc(512);
    let prefix = '';
    if (Buffer.byteLength(name) > 100) { const cut = name.lastIndexOf('/', 154); prefix = name.slice(0, cut); name = name.slice(cut + 1); }
    h.write(name, 0, 100); h.write(mode.toString(8).padStart(7, '0'), 100); h.write('0000000', 108); h.write('0000000', 116);
    h.write(size.toString(8).padStart(11, '0'), 124); h.write(MTIME.toString(8).padStart(11, '0'), 136);
    h.write('        ', 148); h.write(type, 156); h.write('ustar ', 257); h.write('00', 263);
    h.write('root', 265); h.write('root', 297); h.write(prefix, 345, 155);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '  ', 148);
    return h;
  }
  (function walk(node, rel) {
    if (node.dir) {
      parts.push(hdr(rel + '/', 0, 0o755, '5'));
      for (const c of node.children) walk(c, rel + '/' + c.name);
    } else {
      const data = node.data();
      parts.push(hdr(rel, data.length, node.mode, '0'), data, Buffer.alloc((512 - data.length % 512) % 512));
    }
  })(root, top);
  parts.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(parts), { level: 9 });
}

(async () => {
  if (!fs.existsSync(path.join(unpacked, 'lights-out'))) throw new Error('run electron-builder first (dist/linux-unpacked missing)');
  if (!fs.existsSync(runtimeFile)) {
    const r = await fetch(runtimeUrl);
    if (!r.ok) throw new Error('runtime download failed: ' + r.status);
    fs.writeFileSync(runtimeFile, Buffer.from(await r.arrayBuffer()));
  }
  const runtime = fs.readFileSync(runtimeFile);
  if (runtime.readUInt32BE(0) !== 0x7f454c46) throw new Error('runtime is not an ELF file');

  const tgz = buildTar(scan(unpacked, ''), `LightsOut-${pkg.version}-x64`);
  fs.writeFileSync(tarOut, tgz);
  console.log(`${path.relative(here, tarOut)}  ${(tgz.length / 1048576).toFixed(1)} MB`);
  const root = scan(unpacked, '');
  root.children.push(bufNode('AppRun', appRun, 0o755), bufNode('lights-out.desktop', desktop),
    bufNode('lights-out.png', icon), bufNode('.DirIcon', icon));
  const t = Date.now();
  const fsimg = buildSquashfs(root);
  fs.writeFileSync(out, Buffer.concat([runtime, fsimg]));
  console.log(`${path.relative(here, out)}  ${(fs.statSync(out).size / 1048576).toFixed(1)} MB  (squashfs ${(fsimg.length / 1048576).toFixed(1)} MB, ${((Date.now() - t) / 1000).toFixed(0)} s)`);
})().catch(e => { console.error(e.message); process.exit(1); });
