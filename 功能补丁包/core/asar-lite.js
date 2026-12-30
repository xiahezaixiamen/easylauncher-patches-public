'use strict';
process.noAsar = true;
const fs = require('fs');
const path = require('path');

function readHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const sizeBuf = Buffer.alloc(16);
    if (fs.readSync(fd, sizeBuf, 0, 16, 0) !== 16) {
      throw new Error('app.asar 文件头不完整');
    }
    const headerSize = sizeBuf.readUInt32LE(4);
    const strLen = sizeBuf.readUInt32LE(12);
    if (headerSize < 8 || strLen === 0 || strLen > headerSize) {
      throw new Error('app.asar 文件头格式异常');
    }
    const jsonBuf = Buffer.alloc(strLen);
    if (fs.readSync(fd, jsonBuf, 0, strLen, 16) !== strLen) {
      throw new Error('app.asar 索引读取失败');
    }
    const header = JSON.parse(jsonBuf.toString('utf8'));
    return { header, dataOffset: 8 + headerSize };
  } finally {
    fs.closeSync(fd);
  }
}

function listFiles(asarPath) {
  const { header } = readHeader(asarPath);
  const out = [];
  function walk(node, prefix) {
    const files = node.files || {};
    const names = Object.keys(files);
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      const entry = files[name];
      const rel = prefix ? prefix + '/' + name : name;
      if (entry.files) walk(entry, rel);
      else out.push({ path: rel, entry });
    }
  }
  walk(header, '');
  return out;
}

function readFileEntry(asarPath, relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/');
  const { header, dataOffset } = readHeader(asarPath);
  let node = header;
  for (let i = 0; i < parts.length; i++) {
    if (!node || !node.files || !node.files[parts[i]]) return null;
    node = node.files[parts[i]];
  }
  if (!node || node.files || node.unpacked || node.link) return null;
  const size = Number(node.size || 0);
  if (size === 0) return Buffer.alloc(0);
  const offset = dataOffset + Number(node.offset);
  const fd = fs.openSync(asarPath, 'r');
  try {
    const buf = Buffer.alloc(size);
    let readTotal = 0;
    while (readTotal < size) {
      const n = fs.readSync(fd, buf, readTotal, size - readTotal, offset + readTotal);
      if (n <= 0) break;
      readTotal += n;
    }
    return readTotal === size ? buf : buf.slice(0, readTotal);
  } finally {
    fs.closeSync(fd);
  }
}

function hasFile(asarPath, relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/');
  const { header } = readHeader(asarPath);
  let node = header;
  for (let i = 0; i < parts.length; i++) {
    if (!node || !node.files || !node.files[parts[i]]) return false;
    node = node.files[parts[i]];
  }
  return !!(node && !node.files);
}

function extractAll(asarPath, destDir) {
  const { header, dataOffset } = readHeader(asarPath);
  fs.mkdirSync(destDir, { recursive: true });
  const fd = fs.openSync(asarPath, 'r');
  const chunkBuf = Buffer.alloc(1024 * 1024);
  try {
    function walk(node, curDir, prefix) {
      const files = node.files || {};
      const names = Object.keys(files);
      for (let i = 0; i < names.length; i++) {
        const name = names[i];
        const entry = files[name];
        const target = path.join(curDir, name);
        const rel = prefix ? prefix + '/' + name : name;
        if (entry.files) {
          fs.mkdirSync(target, { recursive: true });
          walk(entry, target, rel);
          continue;
        }
        if (entry.unpacked) {
          throw new Error('不支持的 app.asar 结构（包含 unpacked 文件）：' + rel);
        }
        if (entry.link) {
          throw new Error('不支持的 app.asar 结构（包含符号链接）：' + rel);
        }
        const size = Number(entry.size || 0);
        if (size === 0) {
          fs.writeFileSync(target, Buffer.alloc(0));
          continue;
        }
        const outFd = fs.openSync(target, 'w');
        try {
          let remaining = size;
          let pos = dataOffset + Number(entry.offset);
          while (remaining > 0) {
            const toRead = Math.min(remaining, chunkBuf.length);
            const n = fs.readSync(fd, chunkBuf, 0, toRead, pos);
            if (n <= 0) throw new Error('解包文件中断：' + rel);
            fs.writeSync(outFd, chunkBuf, 0, n);
            pos += n;
            remaining -= n;
          }
        } finally {
          fs.closeSync(outFd);
        }
      }
    }
    walk(header, destDir, '');
  } finally {
    fs.closeSync(fd);
  }
}

function createPackage(srcDir, outAsarPath) {
  const fileList = [];
  let offset = 0;

  function buildNode(dir) {
    const node = { files: {} };
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort(function (a, b) {
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
    });
    for (let i = 0; i < entries.length; i++) {
      const ent = entries[i];
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        node.files[ent.name] = buildNode(full);
      } else if (ent.isFile()) {
        const stat = fs.statSync(full);
        node.files[ent.name] = { size: stat.size, offset: String(offset) };
        fileList.push({ full, size: stat.size });
        offset += stat.size;
      }
    }
    return node;
  }

  const header = buildNode(srcDir);
  const jsonBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const strLen = jsonBuf.length;
  const pad = (4 - (strLen % 4)) % 4;
  const alignedStrLen = strLen + pad;
  const headerPayloadSize = 4 + alignedStrLen;
  const headerPickleSize = 4 + headerPayloadSize; // 8 + alignedStrLen

  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(headerPickleSize, 4);
  prefix.writeUInt32LE(headerPayloadSize, 8);
  prefix.writeUInt32LE(strLen, 12);

  const outFd = fs.openSync(outAsarPath, 'w');
  const chunkBuf = Buffer.alloc(1024 * 1024);
  try {
    fs.writeSync(outFd, prefix);
    fs.writeSync(outFd, jsonBuf);
    if (pad > 0) fs.writeSync(outFd, Buffer.alloc(pad));
    for (let i = 0; i < fileList.length; i++) {
      const item = fileList[i];
      if (item.size === 0) continue;
      const inFd = fs.openSync(item.full, 'r');
      try {
        let remaining = item.size;
        while (remaining > 0) {
          const toRead = Math.min(remaining, chunkBuf.length);
          const n = fs.readSync(inFd, chunkBuf, 0, toRead, null);
          if (n <= 0) throw new Error('打包文件读取失败：' + item.full);
          fs.writeSync(outFd, chunkBuf, 0, n);
          remaining -= n;
        }
      } finally {
        fs.closeSync(inFd);
      }
    }
  } finally {
    fs.closeSync(outFd);
  }
}

module.exports = { readHeader, listFiles, readFileEntry, hasFile, extractAll, createPackage };
