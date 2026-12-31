'use strict';
process.noAsar = true;
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const Module = require('module');
const asar = require('./asar-lite');
const { FEATURES, SHARED_HUNKS } = require('../features/index');

const PKG_ROOT = path.resolve(__dirname, '..');
const ERR_REPORT = path.join(PKG_ROOT, 'last-patch-error.txt');
const MARKER_FILES = ['src/main/carnival-watch.js', 'src/main/daily-scheduler.js', 'src/main/mine.js', 'src/main/guild-signup.js', 'src/main/bm-probe.js', 'src/main/blackmarket-map.js', 'src/main/escort-rob-alt.js', 'src/main/escort-speed.js', 'src/main/trust-formation.js'];

function log(msg) {
  process.stdout.write(String(msg) + '\n');
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function withRetry(fn, label, retries, delayMs) {
  const max = typeof retries === 'number' ? retries : 12;
  const delay = typeof delayMs === 'number' ? delayMs : 500;
  for (let i = 0; i <= max; i++) {
    try {
      return fn();
    } catch (err) {
      const code = err && err.code;
      if ((code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') || i === max) {
        throw new Error((label || '文件操作') + '失败（' + (code || 'ERR') + '）：' + (err.message || err));
      }
      sleepSync(delay);
    }
  }
}

function rmRf(target) {
  if (!fs.existsSync(target)) return;
  const stat = fs.lstatSync(target);
  if (stat.isDirectory()) {
    const items = fs.readdirSync(target);
    for (let i = 0; i < items.length; i++) {
      rmRf(path.join(target, items[i]));
    }
    withRetry(() => fs.rmdirSync(target), '删除目录 ' + target);
  } else {
    withRetry(() => fs.unlinkSync(target), '删除文件 ' + target);
  }
}

function atomicReplace(srcTmp, dst) {
  withRetry(() => {
    try {
      fs.renameSync(srcTmp, dst);
    } catch (err) {
      if (err && (err.code === 'EEXIST' || err.code === 'EPERM' || err.code === 'EXDEV')) {
        if (fs.existsSync(dst)) fs.unlinkSync(dst);
        fs.copyFileSync(srcTmp, dst);
        fs.unlinkSync(srcTmp);
      } else {
        throw err;
      }
    }
  }, '写入 ' + path.basename(dst));
}

function atomicCopy(src, dst) {
  const tmp = dst + '.tmp-' + process.pid;
  fs.copyFileSync(src, tmp);
  atomicReplace(tmp, dst);
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(n === buf.length ? buf : buf.slice(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function readAsarVersion(asarPath) {
  try {
    const raw = asar.readFileEntry(asarPath, 'package.json');
    if (!raw) return 'unknown';
    return JSON.parse(raw.toString('utf8')).version || 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

function detectExternalFeatures(asarPath) {
  const found = [];
  for (let i = 0; i < FEATURES.length; i++) {
    const f = FEATURES[i];
    if (f.markerFile && asar.hasFile(asarPath, f.markerFile)) {
      found.push(f.id);
    } else if (typeof f.detect === 'function') {
      try {
        if (f.detect(asar, asarPath)) found.push(f.id);
      } catch (_) {}
    }
  }
  return found;
}

function hasAnyMarker(asarPath) {
  for (let i = 0; i < MARKER_FILES.length; i++) {
    if (asar.hasFile(asarPath, MARKER_FILES[i])) return true;
  }
  return detectExternalFeatures(asarPath).length > 0;
}

function getPaths(targetDir) {
  const root = path.resolve(targetDir);
  const exePath = path.join(root, 'EasyLauncher.exe');
  const resourcesDir = path.join(root, 'resources');
  return {
    root,
    exePath,
    resourcesDir,
    asarPath: path.join(resourcesDir, 'app.asar'),
    origPath: path.join(resourcesDir, 'app.asar.orig'),
    metaPath: path.join(resourcesDir, 'app.asar.patch-meta.json'),
  };
}

function readMeta(metaPath) {
  try {
    if (!fs.existsSync(metaPath)) return null;
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function getStatus(targetDir) {
  const p = getPaths(targetDir);
  if (!fs.existsSync(p.exePath) || !fs.existsSync(p.asarPath)) {
    return {
      ok: false,
      error: '未找到 EasyLauncher.exe 或 resources\\app.asar',
      targetDir: p.root,
      features: FEATURES.map(f => ({ id: f.id, name: f.name, desc: f.desc, defaultChecked: f.defaultChecked !== false })),
    };
  }
  const version = readAsarVersion(p.asarPath);
  const curSha = sha256File(p.asarPath);
  const hasBackup = fs.existsSync(p.origPath);
  const backupVersion = hasBackup ? readAsarVersion(p.origPath) : '';
  const meta = readMeta(p.metaPath);
  const external = detectExternalFeatures(p.asarPath);

  let state = 'clean';
  let enabledFeatures = [];
  if (meta && meta.patchedSha === curSha && hasBackup) {
    state = 'patched';
    enabledFeatures = Array.isArray(meta.features) ? meta.features : [];
  } else if (meta && meta.patchedSha !== curSha) {
    state = external.length > 0 ? 'external-patched' : 'upstream-updated';
    enabledFeatures = external.length > 0 ? external : (Array.isArray(meta.features) ? meta.features : []);
  } else if (external.length > 0) {
    state = 'external-patched';
    enabledFeatures = external;
  }

  return {
    ok: true,
    targetDir: p.root,
    version,
    asarSha: curSha,
    hasBackup,
    backupVersion,
    state,
    enabledFeatures,
    features: FEATURES.map(f => ({ id: f.id, name: f.name, desc: f.desc, defaultChecked: f.defaultChecked !== false })),
  };
}

function countOccurrences(text, needle) {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

function replaceOnce(text, needle, replacement, label) {
  const count = countOccurrences(text, needle);
  if (count === 0) throw new Error('[' + label + '] 未找到锚点：' + JSON.stringify(needle));
  if (count > 1) throw new Error('[' + label + '] 锚点出现 ' + count + ' 次（不唯一）：' + JSON.stringify(needle));
  return text.replace(needle, replacement);
}

function replaceRegexOnce(text, regex, replacer, label) {
  const flags = regex.flags.indexOf('g') >= 0 ? regex.flags : regex.flags + 'g';
  const re = new RegExp(regex.source, flags);
  let count = 0;
  while (re.exec(text) !== null) count++;
  if (count === 0) throw new Error('[' + label + '] 未找到正则锚点：' + regex);
  if (count > 1) throw new Error('[' + label + '] 正则锚点出现 ' + count + ' 次（不唯一）：' + regex);
  return text.replace(regex, replacer);
}

function replaceBufferOnce(buf, needle, replacement, label) {
  let count = 0;
  let pos = 0;
  let first = -1;
  while ((pos = buf.indexOf(needle, pos)) !== -1) {
    if (first === -1) first = pos;
    count++;
    pos += needle.length;
  }
  if (count === 0) throw new Error('[' + label + '] 未找到二进制锚点');
  if (count > 1) throw new Error('[' + label + '] 二进制锚点出现 ' + count + ' 次（不唯一）');
  return Buffer.concat([buf.subarray(0, first), replacement, buf.subarray(first + needle.length)]);
}

const helpers = { replaceOnce, replaceRegexOnce, replaceBufferOnce };

function checkJsSyntax(appDir, relFiles) {
  for (let i = 0; i < relFiles.length; i++) {
    const rel = relFiles[i];
    if (!/\.js$/i.test(rel)) continue;
    const full = path.join(appDir, rel);
    const code = fs.readFileSync(full, 'utf8');
    const isCjs = /^src\/(main|preload)\//i.test(rel.replace(/\\/g, '/'));
    const wrapped = isCjs ? Module.wrap(code) : code;
    new vm.Script(wrapped, { filename: rel });
  }
}

function findNearbyContext(text, hint) {
  if (!hint) return '';
  const lines = text.split('\n');
  const tokens = String(hint).match(/[A-Za-z_][A-Za-z0-9_-]{3,}/g) || [];
  if (!tokens.length) return '';
  tokens.sort((a, b) => b.length - a.length);
  const kw = tokens[0];
  const idx = lines.findIndex(l => l.indexOf(kw) !== -1);
  if (idx < 0) return '';
  const start = Math.max(0, idx - 5);
  const end = Math.min(lines.length, idx + 8);
  return lines.slice(start, end).map((l, k) => (start + k + 1) + ': ' + l).join('\n');
}

function applyFeatures(targetDir, selectedIds) {
  const status = getStatus(targetDir);
  if (!status.ok) throw new Error(status.error);

  const uniqueIds = [];
  for (let i = 0; i < selectedIds.length; i++) {
    const id = selectedIds[i].trim();
    if (!id) continue;
    if (uniqueIds.indexOf(id) === -1) uniqueIds.push(id);
  }

  if (uniqueIds.length === 0) {
    if (!status.hasBackup && status.state === 'clean') {
      log('当前已是纯净原版，无需改动。');
      return;
    }
    return restoreOriginal(targetDir);
  }

  const selected = [];
  for (let i = 0; i < uniqueIds.length; i++) {
    const f = FEATURES.find(item => item.id === uniqueIds[i]);
    if (!f) throw new Error('未知的功能模块：' + uniqueIds[i]);
    selected.push(f);
  }

  const p = getPaths(targetDir);
  log('目标目录：' + p.root);
  log('当前版本：v' + status.version + '（状态：' + status.state + '）');
  log('准备启用：' + selected.map(f => f.name).join('、'));

  // 决定基准原版 app.asar
  let createdFreshBackup = false;
  if (status.state === 'patched') {
    log('[1/5] 复用原版备份 app.asar.orig 作为干净基准...');
  } else if (status.state === 'clean' || status.state === 'upstream-updated') {
    log(status.state === 'upstream-updated'
      ? '[1/5] 检测到新版 app.asar，正在刷新原版备份 app.asar.orig...'
      : '[1/5] 正在创建原版备份 app.asar.orig...');
    atomicCopy(p.asarPath, p.origPath);
    if (status.state === 'clean') createdFreshBackup = true;
  } else {
    if (status.hasBackup && !hasAnyMarker(p.origPath) && status.backupVersion === status.version) {
      log('[1/5] 复用同版本原版备份 app.asar.orig...');
    } else {
      throw new Error(
        '检测到当前 app.asar 已包含旧补丁代码，且缺少同版本原版备份（app.asar.orig）。\n' +
        '为避免把已修改的文件误当原版备份，请先用原版 EasyLauncher 覆盖后再运行本补丁包。'
      );
    }
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'el-patch-'));
  try {
    log('[2/5] 正在临时目录解包 app.asar...');
    asar.extractAll(p.origPath, stageDir);
    const origVersion = readAsarVersion(p.origPath);
    const origSha = sha256File(p.origPath);

    log('[3/5] 正在复制独立功能文件并应用补丁...');
    const touchedJs = new Set();
    for (let i = 0; i < selected.length; i++) {
      const f = selected[i];
      for (let j = 0; j < f.files.length; j++) {
        const rel = f.files[j];
        const from = path.join(PKG_ROOT, 'files', rel);
        const to = path.join(stageDir, rel);
        if (!fs.existsSync(from)) throw new Error('补丁包缺少文件：files/' + rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
        if (/\.js$/i.test(rel)) touchedJs.add(rel);
      }
    }

    // 合并所需补丁（按文件分组）
    const byFile = new Map();
    function addEntries(ownerName, entries) {
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (!byFile.has(e.file)) byFile.set(e.file, []);
        const list = byFile.get(e.file);
        for (let j = 0; j < e.hunks.length; j++) {
          list.push({ owner: ownerName, binary: !!e.binary, hunk: e.hunks[j] });
        }
      }
    }
    const addedShared = new Set();
    for (let i = 0; i < selected.length; i++) {
      const shared = selected[i].shared || [];
      for (let j = 0; j < shared.length; j++) {
        if (!addedShared.has(shared[j]) && SHARED_HUNKS[shared[j]]) {
          addedShared.add(shared[j]);
          addEntries('公共依赖', [SHARED_HUNKS[shared[j]]]);
        }
      }
      addEntries(selected[i].name, selected[i].patches(PKG_ROOT, helpers));
    }

    const errors = [];
    let appliedCount = 0;
    let skippedCount = 0;
    const stagedWrites = new Map();

    byFile.forEach((items, relFile) => {
      const full = path.join(stageDir, relFile);
      if (!fs.existsSync(full)) {
        errors.push({ owner: items[0].owner, file: relFile, id: 'file-missing', desc: '目标文件不存在', message: '缺少文件 ' + relFile, context: '' });
        return;
      }
      const isBinary = items.some(item => item.binary);
      if (isBinary) {
        let buf = fs.readFileSync(full);
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (item.hunk.check(buf)) {
            skippedCount++;
            continue;
          }
          try {
            buf = item.hunk.apply(buf);
            appliedCount++;
          } catch (err) {
            errors.push({
              owner: item.owner,
              file: relFile,
              id: item.hunk.id,
              desc: item.hunk.desc,
              message: err.message || String(err),
              context: '',
            });
          }
        }
        stagedWrites.set(full, { binary: true, content: buf });
        return;
      }

      const raw = fs.readFileSync(full, 'utf8');
      const eol = raw.indexOf('\r\n') >= 0 ? '\r\n' : '\n';
      let text = raw.replace(/\r\n/g, '\n');

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.hunk.check(text)) {
          skippedCount++;
          continue;
        }
        try {
          text = item.hunk.apply(text);
          appliedCount++;
        } catch (err) {
          errors.push({
            owner: item.owner,
            file: relFile,
            id: item.hunk.id,
            desc: item.hunk.desc,
            message: err.message || String(err),
            context: findNearbyContext(text, item.hunk.hint || item.hunk.desc),
          });
        }
      }
      stagedWrites.set(full, { binary: false, content: text.replace(/\n/g, eol) });
      if (/\.js$/i.test(relFile)) touchedJs.add(relFile);
    });

    if (errors.length > 0) {
      const failedOwners = [...new Set(errors.map(e => e.owner))].join('、');
      const lines = [
        'EasyLauncher 功能补丁失败报告',
        '时间: ' + new Date().toLocaleString(),
        '目标版本: v' + origVersion,
        '受影响功能: ' + failedOwners,
        '说明: 本次操作已全部回滚，你的 app.asar 与 data/ 均未被修改。',
        '建议: 如仅有一个功能失效，可取消勾选该项先安装其他功能；或将本文件与 features/ 下对应文件发给 AI 修复。',
        '',
      ];
      for (let i = 0; i < errors.length; i++) {
        const e = errors[i];
        lines.push((i + 1) + '. [' + e.owner + '] ' + e.file + ' (' + e.id + ') ' + e.desc);
        lines.push('   原因: ' + e.message);
        if (e.context) {
          lines.push('   --- 新版文件附近参考 ---');
          lines.push(e.context);
          lines.push('   ------------------------');
        }
        lines.push('');
      }
      fs.writeFileSync(ERR_REPORT, lines.join('\r\n'), 'utf8');
      throw new Error('补丁有 ' + errors.length + ' 处失败（受影响：' + failedOwners + '），已安全回滚未改动 app.asar。\n详情已写入：' + ERR_REPORT);
    }

    stagedWrites.forEach((entry, full) => {
      if (entry.binary) fs.writeFileSync(full, entry.content);
      else fs.writeFileSync(full, entry.content, 'utf8');
    });
    log('    补丁完成：成功 ' + appliedCount + ' 处，跳过 ' + skippedCount + ' 处。');

    log('[4/5] 正在校验 JS 语法（' + touchedJs.size + ' 个文件）...');
    checkJsSyntax(stageDir, [...touchedJs]);

    log('[5/5] 正在打包并安全写入 resources\\app.asar...');
    const tmpAsar = p.asarPath + '.tmp-' + process.pid;
    asar.createPackage(stageDir, tmpAsar);
    const patchedSha = sha256File(tmpAsar);
    atomicReplace(tmpAsar, p.asarPath);

    const meta = {
      format: 1,
      patchedAt: new Date().toISOString(),
      version: origVersion,
      origSha,
      patchedSha,
      features: uniqueIds,
    };
    fs.writeFileSync(p.metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    if (fs.existsSync(ERR_REPORT)) { try { fs.unlinkSync(ERR_REPORT); } catch (_) {} }
    createdFreshBackup = false;
    log('完成！已为 EasyLauncher v' + origVersion + ' 启用：' + selected.map(f => f.name).join('、') + '。');
  } finally {
    rmRf(stageDir);
    if (createdFreshBackup && fs.existsSync(p.origPath)) {
      try { fs.unlinkSync(p.origPath); } catch (_) {}
    }
  }
}

function restoreOriginal(targetDir) {
  const p = getPaths(targetDir);
  if (!fs.existsSync(p.origPath)) {
    throw new Error('未找到原版备份（resources\\app.asar.orig），当前可能已是原版或由其他方式安装。');
  }
  log('正在从 app.asar.orig 还原原版 app.asar...');
  atomicCopy(p.origPath, p.asarPath);
  if (fs.existsSync(p.metaPath)) {
    withRetry(() => fs.unlinkSync(p.metaPath), '清理补丁记录');
  }
  withRetry(() => fs.unlinkSync(p.origPath), '清理备份文件');
  log('还原完成！已恢复纯净原版（data/ 目录未改动）。');
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  let targetDir = '';
  let featuresArg = '';
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) targetDir = args[++i];
    else if (args[i] === '--features' && args[i + 1] !== undefined) featuresArg = args[++i];
  }
  if (!targetDir) throw new Error('缺少 --target 参数');
  if (cmd === 'status') {
    process.stdout.write(JSON.stringify(getStatus(targetDir)) + '\n');
  } else if (cmd === 'apply') {
    const list = featuresArg ? featuresArg.split(',').filter(Boolean) : [];
    applyFeatures(targetDir, list);
  } else if (cmd === 'restore') {
    restoreOriginal(targetDir);
  } else {
    throw new Error('未知命令：' + cmd);
  }
}

try {
  main();
} catch (err) {
  process.stderr.write((err && err.message ? err.message : String(err)) + '\n');
  process.exit(1);
}
