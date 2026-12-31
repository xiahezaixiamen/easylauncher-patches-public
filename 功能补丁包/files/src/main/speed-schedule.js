'use strict';
// 倍速区间定时：按「星期 + 开始时间 + 倍率 + 结束时间」在指定区间内自动把游戏倍速设为
// 指定倍率，区间结束后还原为 1x。
// 本文件只做纯逻辑与文件存储，不依赖 Electron，便于单独测试。
// 规则使用半开区间 [开始, 结束)：到开始时刻立即生效，到结束时刻立即还原。
// 结束时间小于开始时间视为跨午夜（例如 23:50 → 00:10 表示次日 00:10 结束）。
const fs = require('fs');
const crypto = require('crypto');
const { atomicWrite } = require('./settings');

const FORMAT = 1;
const ALLOWED_RATES = Object.freeze([0.5, 2, 4, 6, 10]);
const MAX_RULES = 24;
const RETRY_MS = 5000;

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

// '11:05' / '9:5' → 分钟数；非法返回 null
function parseTime(text) {
  if (typeof text !== 'string') return null;
  const matched = /^\s*(\d{1,2})\s*:\s*(\d{1,2})\s*$/.exec(text);
  if (!matched) return null;
  const hour = Number(matched[1]);
  const minute = Number(matched[2]);
  if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59)) return null;
  return hour * 60 + minute;
}

function formatTime(minutes) {
  const m = Number(minutes);
  if (!isFinite(m)) return '00:00';
  const wrapped = ((Math.round(m) % 1440) + 1440) % 1440;
  return pad2(Math.floor(wrapped / 60)) + ':' + pad2(wrapped % 60);
}

function normalizeDays(days) {
  const list = Array.isArray(days) ? days : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const n = Number(list[i]);
    if (!Number.isInteger(n) || n < 0 || n > 6) continue;
    if (out.indexOf(n) === -1) out.push(n);
  }
  out.sort((a, b) => a - b);
  return out;
}

function newId() {
  return 'r' + crypto.randomBytes(4).toString('hex');
}

function normalizeRule(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const start = parseTime(raw.start);
  const end = parseTime(raw.end);
  if (start === null || end === null || start === end) return null;
  const days = normalizeDays(raw.days);
  if (!days.length) return null;
  const rate = Number(raw.rate);
  if (ALLOWED_RATES.indexOf(rate) === -1) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 40) : newId();
  return { id, enabled: raw.enabled !== false, days, start: formatTime(start), end: formatTime(end), rate };
}

// 从磁盘或网络读入：非法条目直接丢弃，保证运行代码只看到干净数据
function normalizeState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const list = Array.isArray(source.rules) ? source.rules : [];
  const rules = [];
  const ids = new Set();
  for (let i = 0; i < list.length && rules.length < MAX_RULES; i++) {
    const rule = normalizeRule(list[i]);
    if (!rule) continue;
    if (ids.has(rule.id)) rule.id = newId();
    ids.add(rule.id);
    rules.push(rule);
  }
  return { enabled: typeof source.enabled === 'boolean' ? source.enabled : true, rules };
}

// 面板保存时使用：任何一条不合法都报错，不静默丢用户数据
function validateState(input) {
  if (!input || typeof input !== 'object') throw new Error('无效的倍速定时设置');
  const list = Array.isArray(input.rules) ? input.rules : [];
  if (list.length > MAX_RULES) throw new Error('最多只能设置 ' + MAX_RULES + ' 条区间');
  const rules = [];
  const ids = new Set();
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    const label = '第 ' + (i + 1) + ' 条区间';
    if (!raw || typeof raw !== 'object') throw new Error(label + '格式不对');
    const start = parseTime(raw.start);
    if (start === null) throw new Error(label + '的开始时间无效');
    const end = parseTime(raw.end);
    if (end === null) throw new Error(label + '的结束时间无效');
    if (start === end) throw new Error(label + '的开始和结束时间不能相同');
    const days = normalizeDays(raw.days);
    if (!days.length) throw new Error(label + '至少要选一个星期');
    const rate = Number(raw.rate);
    if (ALLOWED_RATES.indexOf(rate) === -1) throw new Error(label + '的倍率只能是 ' + ALLOWED_RATES.join('、') + 'x 之一');
    let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 40) : '';
    if (!id || ids.has(id)) id = newId();
    ids.add(id);
    rules.push({ id, enabled: raw.enabled !== false, days, start: formatTime(start), end: formatTime(end), rate });
  }
  return { enabled: typeof input.enabled === 'boolean' ? input.enabled : true, rules };
}

function copyState(state) {
  return {
    enabled: state.enabled,
    rules: state.rules.map(rule => ({ id: rule.id, enabled: rule.enabled, days: rule.days.slice(), start: rule.start, end: rule.end, rate: rule.rate }))
  };
}

function toDate(value) {
  return value instanceof Date ? value : new Date(value);
}

// 返回 now 时刻生效的规则（开始时刻最晚的一条优先）；没有则为 null
function activeRule(state, now) {
  if (!state || !state.enabled) return null;
  const date = toDate(now);
  if (!isFinite(date.getTime())) return null;
  const day = date.getDay();
  const minutes = date.getHours() * 60 + date.getMinutes();
  const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  let best = null;
  for (const rule of state.rules) {
    if (!rule.enabled) continue;
    const s = parseTime(rule.start);
    const e = parseTime(rule.end);
    if (s === null || e === null || s === e) continue;
    let startAbs = null;
    let endAbs = null;
    if (e > s) {
      if (rule.days.indexOf(day) !== -1 && minutes >= s && minutes < e) { startAbs = s; endAbs = e; }
    } else {
      if (rule.days.indexOf(day) !== -1 && minutes >= s) { startAbs = s; endAbs = e + 1440; }
      else {
        const previousDay = (day + 6) % 7;
        if (rule.days.indexOf(previousDay) !== -1 && minutes < e) { startAbs = s - 1440; endAbs = e; }
      }
    }
    if (startAbs === null) continue;
    if (!best || startAbs > best.startAbs) best = { rule, startAbs, endAbs, midnight };
  }
  if (!best) return null;
  return { ruleId: best.rule.id, rate: best.rule.rate, endsAt: best.midnight + best.endAbs * 60000 };
}

function desiredRate(state, now) {
  const active = activeRule(state, now);
  return active ? active.rate : 1;
}

// 下一次倍率会发生变化的时间戳；找不到则为 null
function nextChangeAt(state, now) {
  if (!state || !state.enabled) return null;
  const base = Number(now);
  if (!isFinite(base)) return null;
  const current = desiredRate(state, base);
  const origin = new Date(base);
  const candidates = [];
  for (const rule of state.rules) {
    if (!rule.enabled) continue;
    const s = parseTime(rule.start);
    const e = parseTime(rule.end);
    if (s === null || e === null || s === e) continue;
    const duration = e > s ? e - s : 1440 - s + e;
    for (let offset = 0; offset <= 8; offset++) {
      const dayStart = new Date(origin.getFullYear(), origin.getMonth(), origin.getDate() + offset).getTime();
      const weekday = new Date(origin.getFullYear(), origin.getMonth(), origin.getDate() + offset).getDay();
      if (rule.days.indexOf(weekday) === -1) continue;
      const startAt = dayStart + s * 60000;
      const endAt = startAt + duration * 60000;
      if (startAt > base) candidates.push(startAt);
      if (endAt > base) candidates.push(endAt);
    }
  }
  candidates.sort((a, b) => a - b);
  for (const at of candidates) {
    if (desiredRate(state, at) !== current) return at;
  }
  return null;
}

function statusAt(state, now) {
  const active = activeRule(state, now);
  return {
    now,
    enabled: !!(state && state.enabled),
    desiredRate: active ? active.rate : 1,
    active: active ? { ruleId: active.ruleId, rate: active.rate, endsAt: active.endsAt } : null,
    nextChangeAt: nextChangeAt(state, now)
  };
}

class SpeedSchedule {
  constructor(options) {
    const opts = options || {};
    this.file = opts.file;
    this.getDailyPlans = typeof opts.getDailyPlans === 'function' ? opts.getDailyPlans : null;
    this.log = typeof opts.log === 'function' ? opts.log : () => {};
    this.applyFn = opts.apply;
    this.now = typeof opts.now === 'function' ? opts.now : () => Date.now();
    this.retryMs = Number.isFinite(opts.retryMs) ? opts.retryMs : RETRY_MS;
    this.state = { enabled: true, rules: [] };
    this.started = false;
    this.stopped = false;
    this.timer = null;
    this.applied = 1;          // 上一次成功应用的倍率（由本模块设置）
    this.target = 1;           // 当前期望倍率
    this.failed = false;
    this.applying = false;
    this.again = false;
    this.lastAttempt = -Infinity;
    this.lastError = '';
    this.loggedError = '';
    this.running = null;
  }

  persist(state) {
    const store = this.getDailyPlans ? this.getDailyPlans() : null;
    if (store && typeof store.saveAll === 'function') {
      const nextTimed = { ...(store.timed || {}) };
      const globalEntry = nextTimed.__global && typeof nextTimed.__global === 'object' ? { ...nextTimed.__global } : {};
      globalEntry.speedSchedule = copyState(state);
      nextTimed.__global = globalEntry;
      store.saveAll(store.plans, store.templates, nextTimed);
      return;
    }
    if (this.file) atomicWrite(this.file, JSON.stringify({ format: FORMAT, ...state }, null, 2) + '\n');
  }

  load() {
    const store = this.getDailyPlans ? this.getDailyPlans() : null;
    const saved = store && store.timed && store.timed.__global && store.timed.__global.speedSchedule;
    if (saved && typeof saved === 'object') {
      this.state = normalizeState(saved);
      return this.state;
    }
    try {
      const legacy = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.state = normalizeState(legacy);
      if (store && (this.state.rules.length || this.state.enabled === false)) {
        try { this.persist(this.state); } catch (_) {}
      }
    } catch (_) {
      this.state = normalizeState(null);
    }
    return this.state;
  }

  read() {
    return copyState(this.state);
  }

  describe() {
    const now = this.now();
    let status;
    try { status = statusAt(this.state, now); }
    catch (_) { status = { now, enabled: false, desiredRate: 1, active: null, nextChangeAt: null }; }
    return {
      ...copyState(this.state),
      status,
      appliedRate: this.applied,
      pending: this.applying || this.failed || this.target !== this.applied
    };
  }

  save(input) {
    const next = validateState(input);
    this.persist(next);
    this.state = next;
    this.lastError = '';
    this.loggedError = '';
    this.lastAttempt = -Infinity;
    // 保存后立即按新规则评估。处于区间内时强制覆盖一遍所有标签（单标签模式下
    // 可能有标签是上一次覆盖之后才打开的）；不在区间内则不打扰当前的倍率。
    this.failed = desiredRate(this.state, this.now()) !== 1;
    this.kick();
    return this.describe();
  }

  start() {
    if (this.started) return;
    this.load();
    this.started = true;
    this.stopped = false;
    this.tick(true);
    this.timer = setInterval(() => this.tick(false), 1000);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(force) {
    if (this.stopped) return;
    const now = this.now();
    const desired = desiredRate(this.state, now);
    this.target = desired;
    if (this.applying) { this.again = true; return; }
    if (!this.failed && desired === this.applied) return;
    if (!force && now - this.lastAttempt < this.retryMs) return;
    this.launch(desired);
  }

  // 立即按当前期望值执行一次（用于应用过程中目标又变了的情况）
  kick() {
    if (this.stopped) return;
    this.tick(true);
  }

  // 新标签页、新窗口、切换控制方式、最后窗口关闭后调用：
  // 若当前正处于某个区间内，即使之前已经应用过同一倍率，也重新覆盖一遍
  // （单标签模式下新开的标签不会自动继承定时倍率）。
  nudge() {
    if (this.stopped) return;
    const desired = desiredRate(this.state, this.now());
    this.target = desired;
    if (desired === 1) return;
    if (this.applying) { this.again = true; return; }
    this.failed = true;
    this.lastAttempt = -Infinity;
    this.tick(true);
  }

  launch(rate) {
    this.applying = true;
    const task = (async () => {
      let next = rate;
      while (next !== null) {
        this.lastAttempt = this.now();
        let ok = false;
        let error = '';
        try { ok = !!(await this.applyFn(next)); }
        catch (err) { error = (err && err.message) || String(err); }
        if (ok) {
          this.applied = next;
          this.failed = false;
          this.lastError = '';
          this.loggedError = '';
        } else {
          this.failed = true;
          this.lastError = error || '应用倍速失败';
          if (this.lastError !== this.loggedError) {
            this.loggedError = this.lastError;
            this.log('倍速定时：' + this.lastError + '（将自动重试）');
          }
        }
        const after = desiredRate(this.state, this.now());
        this.target = after;
        // 只有目标确实变了且新目标尚未达成时才立刻再跑一轮；失败重试交给 tick 的间隔控制
        if (this.stopped || after === this.applied || after === next) next = null;
        else next = after;
      }
      this.applying = false;
      this.running = null;
      if (this.again) {
        this.again = false;
        this.tick(true);
      }
    })();
    this.running = task;
  }

  wait() {
    return this.running || Promise.resolve();
  }
}

module.exports = {
  SpeedSchedule, ALLOWED_RATES, MAX_RULES, RETRY_MS,
  parseTime, formatTime, normalizeDays, normalizeRule, normalizeState, validateState,
  activeRule, desiredRate, nextChangeAt, statusAt
};
