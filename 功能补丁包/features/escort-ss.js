'use strict';

// AVM2 instruction operand formats for escort.abc relocation
const OP_FMT = {
  0x03: '', 0x04: 'u', 0x05: 'u', 0x08: 'u', 0x09: '',
  0x0c: 'j', 0x0d: 'j', 0x0e: 'j', 0x0f: 'j', 0x10: 'j', 0x11: 'j', 0x12: 'j',
  0x13: 'j', 0x14: 'j', 0x15: 'j', 0x16: 'j', 0x17: 'j', 0x18: 'j', 0x19: 'j', 0x1a: 'j',
  0x1c: '', 0x1d: '', 0x1e: '', 0x1f: '', 0x20: '', 0x21: '', 0x23: '',
  0x24: 'b', 0x25: 'u', 0x26: '', 0x27: '', 0x28: '', 0x29: '', 0x2a: '', 0x2b: '',
  0x2c: 'u', 0x2d: 'u', 0x2e: 'u', 0x2f: 'u', 0x30: '', 0x32: 'uu',
  0x40: 'u', 0x41: 'u', 0x42: 'u', 0x43: 'uu', 0x44: 'uu', 0x45: 'uu', 0x46: 'uu',
  0x47: '', 0x48: '', 0x49: 'u', 0x4a: 'uu', 0x4c: 'uu', 0x4e: 'uu', 0x4f: 'uu',
  0x55: 'u', 0x56: 'u', 0x57: '', 0x58: 'u', 0x59: 'u', 0x5a: 'u', 0x5d: 'u', 0x5e: 'u',
  0x60: 'u', 0x61: 'u', 0x62: 'u', 0x63: 'u', 0x64: '', 0x65: 'b', 0x66: 'u', 0x68: 'u',
  0x6a: 'u', 0x6c: 'u', 0x6d: 'u', 0x70: '', 0x73: '', 0x74: '', 0x75: '', 0x76: '',
  0x78: '', 0x80: 'u', 0x82: '', 0x85: '', 0x86: 'u', 0x87: '', 0x90: '', 0x91: '',
  0x92: 'u', 0x93: '', 0x94: 'u', 0x95: '', 0x96: '', 0x97: '', 0xa0: '', 0xa1: '',
  0xa2: '', 0xa3: '', 0xa4: '', 0xa5: '', 0xa6: '', 0xa7: '', 0xa8: '', 0xa9: '',
  0xaa: '', 0xab: '', 0xac: '', 0xad: '', 0xae: '', 0xaf: '', 0xb0: '', 0xb1: '',
  0xb2: 'u', 0xb3: '', 0xb4: '', 0xc0: '', 0xc1: '', 0xc2: 'u', 0xc3: 'u', 0xc5: '',
  0xc6: '', 0xc7: '', 0xd0: '', 0xd1: '', 0xd2: '', 0xd3: '', 0xd4: '', 0xd5: '',
  0xd6: '', 0xd7: '', 0xef: 'dbg', 0xf0: 'u', 0xf1: 'u',
};

function encodeU30(v) {
  const out = [];
  let n = v >>> 0;
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Buffer.from(out);
}

function encodeS24(v) {
  const n = v < 0 ? (v + 0x1000000) : v;
  return Buffer.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff]);
}

function parseEscortAbc(buf) {
  let pos = 4; // minor(2) + major(2)
  const u8 = () => buf[pos++];
  const u30 = () => {
    let r = 0, sh = 0;
    for (let i = 0; i < 5; i++) {
      const b = buf[pos++];
      r |= (b & 0x7f) << sh;
      if (!(b & 0x80)) break;
      sh += 7;
    }
    return r >>> 0;
  };
  for (let i = 1, n = u30(); i < n; i++) u30(); // ints
  for (let i = 1, n = u30(); i < n; i++) u30(); // uints
  for (let i = 1, n = u30(); i < n; i++) pos += 8; // doubles
  const strings = [''];
  for (let i = 1, n = u30(); i < n; i++) {
    const len = u30();
    strings.push(buf.toString('utf8', pos, pos + len));
    pos += len;
  }
  const ns = [{ kind: 0, name: '' }];
  for (let i = 1, n = u30(); i < n; i++) ns.push({ kind: u8(), name: strings[u30()] });
  for (let i = 1, n = u30(); i < n; i++) {
    for (let c = u30(); c > 0; c--) u30();
  }
  const mnames = ['*'];
  for (let i = 1, n = u30(); i < n; i++) {
    const k = u8();
    if (k === 0x07 || k === 0x0d) {
      const nsName = ns[u30()].name;
      const nm = strings[u30()];
      mnames.push(nsName ? nsName + ':' + nm : nm);
    } else if (k === 0x0f || k === 0x10) {
      mnames.push(strings[u30()]);
    } else if (k === 0x11 || k === 0x12) {
      mnames.push('RTQNameL');
    } else if (k === 0x09 || k === 0x0e) {
      const nm = strings[u30()]; u30();
      mnames.push(nm);
    } else if (k === 0x1b || k === 0x1c) {
      u30(); mnames.push('MultinameL');
    } else if (k === 0x1d) {
      const b = mnames[u30()];
      const ps = [];
      for (let c = u30(); c > 0; c--) ps.push(mnames[u30()]);
      mnames.push(b + '<' + ps.join(',') + '>');
    } else {
      throw new Error('[escort-abc] 未知 multiname 类型: ' + k);
    }
  }
  const methods = [];
  for (let i = 0, n = u30(); i < n; i++) {
    const pc = u30(); u30();
    for (let j = 0; j < pc; j++) u30();
    const name = strings[u30()];
    const flags = u8();
    if (flags & 0x08) { for (let c = u30(); c > 0; c--) { u30(); u8(); } }
    if (flags & 0x80) { for (let j = 0; j < pc; j++) u30(); }
    methods.push(name);
  }
  for (let i = 0, n = u30(); i < n; i++) {
    u30();
    for (let c = u30() * 2; c > 0; c--) u30();
  }
  function skipTraits() {
    for (let c = u30(); c > 0; c--) {
      u30();
      const ka = u8(), k = ka & 0x0f;
      if (k === 0 || k === 6) { u30(); u30(); if (u30()) u8(); }
      else if (k >= 1 && k <= 5) { u30(); u30(); }
      if (ka & 0x40) { for (let m = u30(); m > 0; m--) u30(); }
    }
  }
  const ccnt = u30();
  for (let i = 0; i < ccnt; i++) {
    u30(); u30();
    const fl = u8();
    if (fl & 0x08) u30();
    for (let c = u30(); c > 0; c--) u30();
    u30(); skipTraits();
  }
  for (let i = 0; i < ccnt; i++) { u30(); skipTraits(); }
  for (let i = 0, n = u30(); i < n; i++) { u30(); skipTraits(); }

  let runBody = null;
  for (let i = 0, n = u30(); i < n; i++) {
    const mid = u30();
    u30(); u30(); u30(); u30(); // max_stack, local_count, init_scope_depth, max_scope_depth
    const codeLenStart = pos;
    const codeLen = u30();
    const codeStart = pos;
    const codeEnd = pos + codeLen;
    pos = codeEnd;
    const excStart = pos;
    const excCount = u30();
    const excs = [];
    for (let e = 0; e < excCount; e++) {
      excs.push([u30(), u30(), u30(), u30(), u30()]);
    }
    const excEnd = pos;
    skipTraits();
    if (methods[mid] === 'EasyEscort/run') {
      runBody = { mid, codeLenStart, codeStart, codeEnd, excStart, excEnd, excs };
    }
  }
  if (!runBody) throw new Error('[escort-abc] 未找到 EasyEscort/run 方法体');
  return { mnames, runBody };
}

function decodeInsns(code) {
  const insns = [];
  let p = 0;
  const ru30 = () => {
    let r = 0, sh = 0;
    for (let i = 0; i < 5; i++) {
      const b = code[p++];
      r |= (b & 0x7f) << sh;
      if (!(b & 0x80)) break;
      sh += 7;
    }
    return r >>> 0;
  };
  while (p < code.length) {
    const off = p;
    const op = code[p++];
    const fmt = OP_FMT[op];
    if (fmt === undefined) throw new Error('[escort-abc] 未支持的操作码 0x' + op.toString(16) + ' @' + off);
    let arg1 = 0, target = -1;
    if (fmt === 'b') { arg1 = code[p++]; }
    else if (fmt === 'u') { arg1 = ru30(); }
    else if (fmt === 'uu') { arg1 = ru30(); ru30(); }
    else if (fmt === 'j') {
      let d = code[p] | (code[p + 1] << 8) | (code[p + 2] << 16);
      p += 3;
      if (d & 0x800000) d -= 0x1000000;
      target = p + d;
    } else if (fmt === 'dbg') {
      p++; ru30(); p++; ru30();
    }
    insns.push({ off, len: p - off, op, fmt, arg1, target, bytes: code.subarray(off, p) });
  }
  return insns;
}

function isEscortAbcPatched(buf) {
  try {
    const { mnames, runBody } = parseEscortAbc(buf);
    const insns = decodeInsns(buf.subarray(runBody.codeStart, runBody.codeEnd));
    for (let i = 0; i + 10 < insns.length; i++) {
      if (
        insns[i].op === 0x66 && mnames[insns[i].arg1] === 'escortFreeAcceptRemainderNum' &&
        insns[i + 1].op === 0x24 && insns[i + 1].arg1 === 0 &&
        insns[i + 2].op === 0xaf &&
        insns[i + 3].op === 0x2a &&
        insns[i + 4].op === 0x11 &&
        insns[i + 5].op === 0x29 &&
        insns[i + 8].op === 0x66 && mnames[insns[i + 8].arg1] === 'coins' &&
        insns[i + 9].op === 0x24 && insns[i + 9].arg1 === 2 &&
        insns[i + 10].op === 0xab
      ) {
        return true;
      }
    }
    return false;
  } catch (_) {
    return false;
  }
}

function patchEscortAbc(buf) {
  const { mnames, runBody } = parseEscortAbc(buf);
  const code = buf.subarray(runBody.codeStart, runBody.codeEnd);
  const insns = decodeInsns(code);

  // Locate original receive eligibility check:
  //   getproperty hard ; pushbyte 5 ; ifne @else
  //   findpropstrict tasks ; callproperty tasks 0 ; getproperty escortFreeAcceptRemainderNum ; pushbyte 0 ; greaterthan ; jump @join
  //   @else: getscopeobject 1 ; getslot <payload> ; getproperty coins ; convert_b
  let hit = -1;
  for (let i = 0; i + 12 < insns.length; i++) {
    if (
      insns[i].op === 0x66 && mnames[insns[i].arg1] === 'hard' &&
      insns[i + 1].op === 0x24 && insns[i + 1].arg1 === 5 &&
      insns[i + 2].op === 0x14 &&
      insns[i + 5].op === 0x66 && mnames[insns[i + 5].arg1] === 'escortFreeAcceptRemainderNum' &&
      insns[i + 6].op === 0x24 && insns[i + 6].arg1 === 0 &&
      insns[i + 7].op === 0xaf &&
      insns[i + 8].op === 0x10 &&
      insns[i + 9].off === insns[i + 2].target &&
      insns[i + 9].op === 0x65 &&
      insns[i + 10].op === 0x6c &&
      insns[i + 11].op === 0x66 && mnames[insns[i + 11].arg1] === 'coins' &&
      insns[i + 12].op === 0x76
    ) {
      if (hit !== -1) throw new Error('[escort-abc-allow-paid-ss] 目标锚点不唯一');
      hit = i;
    }
  }
  if (hit === -1) throw new Error('[escort-abc-allow-paid-ss] 未找到 EasyEscort/run 的接镖品质校验锚点');

  const scopeBytes = insns[hit + 9].bytes;   // getscopeobject 1
  const payloadBytes = insns[hit + 10].bytes; // getslot 5
  const coinsPropBytes = insns[hit + 11].bytes; // getproperty coins

  // Branch 1 (hard == 5): free > 0 || payload.coins == 2
  const fallbackSsBytes = Buffer.concat([
    Buffer.from([0x29]), // pop
    scopeBytes,
    payloadBytes,
    coinsPropBytes,
    Buffer.from([0x24, 0x02, 0xab]), // pushbyte 2 ; equals
  ]);
  const insertAfterGt = Buffer.concat([
    Buffer.from([0x2a, 0x11]), // dup ; iftrue <skip fallbackSsBytes>
    encodeS24(fallbackSsBytes.length),
    fallbackSsBytes,
  ]);
  // Branch 2 (hard != 5): replace convert_b with (payload.coins == 1) so coins:2 never triggers copper branch
  const replaceConvB = Buffer.from([0x24, 0x01, 0xab]); // pushbyte 1 ; equals

  // Rebuild instruction stream and map every original offset to its new offset
  const oldToNew = new Map();
  const rebuilt = [];
  let cursor = 0;
  for (let idx = 0; idx < insns.length; idx++) {
    const ins = insns[idx];
    oldToNew.set(ins.off, cursor);
    if (idx === hit + 7) {
      // greaterthan followed immediately by (|| payload.coins == 2)
      rebuilt.push({ ins, outBytes: ins.bytes, newOff: cursor });
      cursor += ins.bytes.length;
      rebuilt.push({ ins: null, outBytes: insertAfterGt, newOff: cursor });
      cursor += insertAfterGt.length;
    } else if (idx === hit + 12) {
      // replace convert_b with pushbyte 1 ; equals
      rebuilt.push({ ins: null, outBytes: replaceConvB, newOff: cursor });
      cursor += replaceConvB.length;
    } else {
      rebuilt.push({ ins, outBytes: ins.bytes, newOff: cursor });
      cursor += ins.bytes.length;
    }
  }
  oldToNew.set(code.length, cursor);

  // Relocate all branch targets
  const outParts = [];
  for (const item of rebuilt) {
    if (item.ins && item.ins.fmt === 'j') {
      const newTarget = oldToNew.get(item.ins.target);
      if (newTarget === undefined) throw new Error('[escort-abc-allow-paid-ss] 跳转目标重定位失败: @' + item.ins.target);
      const newNext = item.newOff + 4;
      outParts.push(Buffer.concat([Buffer.from([item.ins.op]), encodeS24(newTarget - newNext)]));
    } else {
      outParts.push(item.outBytes);
    }
  }
  const newCode = Buffer.concat(outParts);

  // Relocate exception table entries
  const excParts = [encodeU30(runBody.excs.length)];
  for (const [from, to, target, excType, varName] of runBody.excs) {
    const nf = oldToNew.get(from);
    const nt = oldToNew.get(to);
    const ng = oldToNew.get(target);
    if (nf === undefined || nt === undefined || ng === undefined) {
      throw new Error('[escort-abc-allow-paid-ss] 异常表偏移重定位失败');
    }
    excParts.push(encodeU30(nf), encodeU30(nt), encodeU30(ng), encodeU30(excType), encodeU30(varName));
  }
  const newExcs = Buffer.concat(excParts);

  return Buffer.concat([
    buf.subarray(0, runBody.codeLenStart),
    encodeU30(newCode.length),
    newCode,
    newExcs,
    buf.subarray(runBody.excEnd),
  ]);
}

module.exports = {
  id: 'escort-ss',
  name: '押镖三 SS',
  desc: '押镖新增「押镖三 SS」选项：免费 2 次 SS 用完后，第 3 次自动用押运许可证或元宝继续押 SS',
  markerFile: null,
  detect(asar, asarPath) {
    try {
      const escortJs = asar.readFileEntry(asarPath, 'src/main/escort.js');
      if (escortJs && escortJs.toString('utf8').includes("afterFree === 'ss'")) return true;
      const dailyTasks = asar.readFileEntry(asarPath, 'src/shared/daily-tasks.js');
      if (dailyTasks && dailyTasks.toString('utf8').includes("{value:'ss',label:'押镖三 SS")) return true;
      const escortAbc = asar.readFileEntry(asarPath, 'src/flash/escort.abc');
      if (escortAbc && isEscortAbcPatched(escortAbc)) return true;
      return false;
    } catch (_) {
      return false;
    }
  },
  shared: [],
  files: [],
  patches(_pkgRoot, { replaceOnce, replaceRegexOnce }) {
    return [
      {
        file: 'src/shared/daily-tasks.js',
        hunks: [
          {
            id: 'dt-escort-triple-ss',
            desc: '在押镖「免费 SS 用完后」选项中新增「押镖三 SS（优先许可证，无证扣元宝）」',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?value:'ss'/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?key:'afterFree'[^\n]*?choices:\[[^\]]*?\{value:'coins',label:'[^']*'\})/,
              (_m, head) => head + ",{value:'ss',label:'押镖三 SS（优先许可证，无证扣元宝）'}",
              'dt-escort-triple-ss'
            ),
          },
          {
            id: 'dt-escort-triple-ss-desc',
            desc: '在押镖任务说明末尾追加「押镖三 SS」行为说明',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?押镖三 SS[^\n]*?押运许可证/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?description:'(?:\\.|[^'\\])*)(')/,
              (_m, head, quote) => head + '\\n\\n选择「押镖三 SS」时，免费 SS 用完后第 3 次继续接取 SS（游戏自动优先消耗押运许可证，无许可证时消耗元宝；免费刷新用完仍无 SS 时停止，不自动花费元宝刷新）。' + quote,
              'dt-escort-triple-ss-desc'
            ),
          },
        ],
      },
      {
        file: 'src/main/escort.js',
        hunks: [
          {
            id: 'escort-payload-ss',
            desc: '在 flashCall payload 中以 coins=2 标识押镖三 SS 模式',
            hint: "afterFree === 'coins'",
            check: t => t.includes("this.options?.afterFree === 'ss' ? 2"),
            apply: t => replaceRegexOnce(
              t,
              /coins:\s*this\.options\?\.afterFree\s*===\s*'coins'/,
              () => "coins: this.options?.afterFree === 'ss' ? 2 : this.options?.afterFree === 'coins'",
              'escort-payload-ss'
            ),
          },
          {
            id: 'escort-validate-ss',
            desc: '在 Escort.start 参数校验中允许 afterFree=ss',
            hint: 'options.afterFree',
            check: t => /\[[^\]]*'ss'[^\]]*\]\.includes\(options\.afterFree\)/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(!\[)([^\]]+)(\]\.includes\(options\.afterFree\))/,
              (_m, pre, list, post) => `${pre}${list}, 'ss'${post}`,
              'escort-validate-ss'
            ),
          },
          {
            id: 'escort-pick-triple-ss',
            desc: '选择押镖三 SS 时，第 3 次（免费用完后）继续匹配接取 SS 并输出清晰日志',
            hint: 'const freeSS = state.free > 0;',
            check: t => t.includes("const paidSS = !freeSS && this.options.afterFree === 'ss';"),
            apply: t => replaceOnce(
              t,
              [
                '      const freeSS = state.free > 0;',
                '      const copper = grade => available.find(task => task.grade === grade && task.cost === 0 && task.money > 0);',
                '      const preferred = freeSS ? available.find(task => task.grade === 5) : copper(4);',
                '      if (!preferred && state.refreshes > 0) {',
                '        this.refreshesBefore = state.refreshes;',
                "        return await this.request('refresh', 'refresh', '正在免费刷新押镖任务', epoch);",
                '      }',
                '      const task = preferred || (!freeSS && copper(3));',
                "      if (!task) return await this.stop(freeSS ? '免费刷新已用完，没有可接取的 SS 押镖' : '没有可接取的免费铜币押镖');",
                '      this.taskId = task.id;',
                "      return await this.request('receive', 'receive', '正在接取「' + task.name + '」', epoch);",
              ].join('\n'),
              [
                '      const freeSS = state.free > 0;',
                "      const paidSS = !freeSS && this.options.afterFree === 'ss';",
                '      const wantSS = freeSS || paidSS;',
                '      const copper = grade => available.find(task => task.grade === grade && task.cost === 0 && task.money > 0);',
                '      const preferred = wantSS ? available.find(task => task.grade === 5) : copper(4);',
                '      if (!preferred && state.refreshes > 0) {',
                '        this.refreshesBefore = state.refreshes;',
                "        return await this.request('refresh', 'refresh', '正在免费刷新押镖任务', epoch);",
                '      }',
                '      const task = preferred || (!wantSS && copper(3));',
                "      if (!task) return await this.stop(paidSS ? '免费刷新已用完，第 3 次未刷出 SS 押镖（不自动花费元宝刷新），已停止' : (freeSS ? '免费刷新已用完，没有可接取的 SS 押镖' : '没有可接取的免费铜币押镖'));",
                '      this.taskId = task.id;',
                "      const receiveMsg = paidSS ? '正在接取第 3 次 SS「' + task.name + '」（优先押运许可证，无证扣元宝）' : '正在接取「' + task.name + '」';",
                "      return await this.request('receive', 'receive', receiveMsg, epoch);",
              ].join('\n'),
              'escort-pick-triple-ss'
            ),
          },
        ],
      },
      {
        file: 'src/flash/escort.abc',
        binary: true,
        hunks: [
          {
            id: 'escort-abc-allow-paid-ss',
            desc: '在 EasyEscort/run 中放行 coins==2 模式的第 3 次 SS 接取（并隔离非 SS 铜币分支）',
            check: isEscortAbcPatched,
            apply: patchEscortAbc,
          },
        ],
      },
    ];
  },
};
