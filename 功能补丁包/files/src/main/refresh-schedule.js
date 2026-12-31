'use strict';
// 定时刷新的持久化存储：
// - 全局默认偏好存在 daily-plans.json 的 timed.__global.refreshPrefs
// - 各角色开启状态与各自刷新设置存在 daily-plans.json 的 timed[qq:zone].refreshSchedule
// - 自动兼容迁移旧版 data/refresh-schedules.json
const fs = require('fs');
const { atomicWrite } = require('./settings');

const FORMAT = 3;
const ROLE_KEY_RE = /^\d{4,12}:\d{1,8}$/;
const MIN_MINUTES = 1;
const MAX_MINUTES = 720;
const MAX_TIMES = 24;
const MODES = ['interval', 'clock'];
const DEFAULT_DAYS = [0, 1, 2, 3, 4, 5, 6];
const DEFAULT_TIME = '06:00';
const DEFAULTS = Object.freeze({
  mode: 'interval',
  intervalMinutes: 15,
  days: DEFAULT_DAYS.slice(),
  times: [DEFAULT_TIME],
  time: DEFAULT_TIME,
  skipWhileDaily: true
});

function clampMinutes(value) {
  const n = Number(value);
  if (!isFinite(n)) return DEFAULTS.intervalMinutes;
  const rounded = Math.round(n);
  if (rounded < MIN_MINUTES) return MIN_MINUTES;
  if (rounded > MAX_MINUTES) return MAX_MINUTES;
  return rounded;
}

function clampDays(value) {
  const list = Array.isArray(value) ? value : [];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const n = Number(list[i]);
    if (!Number.isInteger(n) || n < 0 || n > 6) continue;
    if (out.indexOf(n) === -1) out.push(n);
  }
  out.sort((a, b) => a - b);
  return out.length ? out : DEFAULT_DAYS.slice();
}

function normalizeTime(value) {
  if (typeof value !== 'string') return null;
  const matched = /^\s*(\d{1,2})\s*:\s*(\d{1,2})\s*$/.exec(value);
  if (!matched) return null;
  const hour = Number(matched[1]);
  const minute = Number(matched[2]);
  if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59)) return null;
  const pad = n => (n < 10 ? '0' + n : String(n));
  return pad(hour) + ':' + pad(minute);
}

// 兼容两种入参：数组，或 "06:00, 12:00 18:00" 这样的文本
function clampTimes(value) {
  let raw = [];
  if (Array.isArray(value)) raw = value;
  else if (typeof value === 'string') raw = value.split(/[\s,，、;；|]+/);
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const text = normalizeTime(raw[i]);
    if (!text || out.indexOf(text) !== -1) continue;
    out.push(text);
  }
  out.sort();
  return out.length ? out.slice(0, MAX_TIMES) : [DEFAULT_TIME];
}

function clampTime(value) {
  const list = clampTimes([value]);
  return list[0];
}

function normalizePrefs(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  // times 是主字段；旧数据只有 time，就当作单元素列表读进来
  const timesSource = 'times' in source ? source.times : ('time' in source ? [source.time] : DEFAULTS.times);
  const times = clampTimes(timesSource);
  return {
    mode: MODES.indexOf(source.mode) === -1 ? DEFAULTS.mode : source.mode,
    intervalMinutes: clampMinutes('intervalMinutes' in source ? source.intervalMinutes : DEFAULTS.intervalMinutes),
    days: clampDays('days' in source ? source.days : DEFAULTS.days),
    times: times,
    // time 保留为列表首项，让只认单时刻的旧读取方仍能工作
    time: times[0],
    skipWhileDaily: typeof source.skipWhileDaily === 'boolean' ? source.skipWhileDaily : DEFAULTS.skipWhileDaily
  };
}

function normalizeRoleConfig(raw, fallbackPrefs) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const fb = fallbackPrefs || DEFAULTS;
  const timesSource = 'times' in source ? source.times : ('time' in source ? [source.time] : fb.times);
  const times = clampTimes(timesSource);
  return {
    enabled: source.enabled === true,
    mode: MODES.indexOf(source.mode) === -1 ? fb.mode : source.mode,
    minutes: clampMinutes('minutes' in source ? source.minutes : ('intervalMinutes' in source ? source.intervalMinutes : fb.intervalMinutes)),
    days: clampDays('days' in source ? source.days : fb.days),
    times: times,
    time: times[0]
  };
}

function copy(data) {
  const roles = {};
  if (data.roles && typeof data.roles === 'object') {
    for (const [k, v] of Object.entries(data.roles)) {
      if (!ROLE_KEY_RE.test(k) || !v) continue;
      roles[k] = { ...v, days: v.days.slice(), times: v.times.slice() };
    }
  }
  return {
    mode: data.mode,
    intervalMinutes: data.intervalMinutes,
    days: data.days.slice(),
    times: data.times.slice(),
    time: data.time,
    skipWhileDaily: data.skipWhileDaily,
    roles
  };
}

function createRefreshSchedule(file, getDailyPlans) {
  const getStore = typeof getDailyPlans === 'function' ? getDailyPlans : null;
  let cache = null;

  function persist(state) {
    const store = getStore ? getStore() : null;
    if (store && typeof store.saveAll === 'function') {
      const nextTimed = { ...(store.timed || {}) };
      const globalEntry = nextTimed.__global && typeof nextTimed.__global === 'object' ? { ...nextTimed.__global } : {};
      globalEntry.refreshPrefs = {
        mode: state.mode,
        intervalMinutes: state.intervalMinutes,
        days: state.days.slice(),
        times: state.times.slice(),
        time: state.times[0] || DEFAULT_TIME,
        skipWhileDaily: state.skipWhileDaily !== false
      };
      nextTimed.__global = globalEntry;
      const roleKeys = new Set(Object.keys(state.roles || {}));
      for (const [k, entry] of Object.entries(nextTimed)) {
        if (ROLE_KEY_RE.test(k) && entry && entry.refreshSchedule) roleKeys.add(k);
      }
      for (const k of roleKeys) {
        if (!ROLE_KEY_RE.test(k)) continue;
        const rc = state.roles && state.roles[k];
        const prev = nextTimed[k] && typeof nextTimed[k] === 'object' ? { ...nextTimed[k] } : {};
        if (rc) {
          prev.refreshSchedule = {
            enabled: !!rc.enabled,
            mode: rc.mode,
            minutes: rc.minutes,
            days: rc.days.slice(),
            times: rc.times.slice()
          };
          nextTimed[k] = prev;
        } else {
          delete prev.refreshSchedule;
          if (Object.keys(prev).length) nextTimed[k] = prev;
          else delete nextTimed[k];
        }
      }
      store.saveAll(store.plans, store.templates, nextTimed);
      return;
    }
    if (file) {
      atomicWrite(file, JSON.stringify({ format: FORMAT, ...copy(state) }, null, 2) + '\n');
    }
  }

  function read() {
    if (cache) return cache;
    const store = getStore ? getStore() : null;
    let foundInStore = false;
    let prefs = normalizePrefs(null);
    const roles = {};
    if (store && store.timed && typeof store.timed === 'object') {
      const gp = store.timed.__global && store.timed.__global.refreshPrefs;
      if (gp && typeof gp === 'object') {
        prefs = normalizePrefs(gp);
        foundInStore = true;
      }
      for (const [k, entry] of Object.entries(store.timed)) {
        if (!ROLE_KEY_RE.test(k) || !entry || typeof entry !== 'object' || !entry.refreshSchedule) continue;
        roles[k] = normalizeRoleConfig(entry.refreshSchedule, prefs);
        foundInStore = true;
      }
    }
    if (!foundInStore && file) {
      try {
        const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
        prefs = normalizePrefs(legacy);
        if (legacy && legacy.roles && typeof legacy.roles === 'object') {
          for (const [k, v] of Object.entries(legacy.roles)) {
            if (ROLE_KEY_RE.test(k) && v && typeof v === 'object') roles[k] = normalizeRoleConfig(v, prefs);
          }
        }
        cache = { ...prefs, roles };
        if (store) {
          try { persist(cache); } catch (_) {}
        }
        return cache;
      } catch (_) {}
    }
    cache = { ...prefs, roles };
    return cache;
  }

  return {
    read() {
      return copy(read());
    },
    save(patch) {
      const cur = read();
      const merged = { ...cur, ...(patch && typeof patch === 'object' ? patch : {}) };
      if (patch && 'time' in patch && !('times' in patch)) merged.times = [patch.time];
      const nextPrefs = normalizePrefs(merged);
      const next = { ...nextPrefs, roles: cur.roles };
      persist(next);
      cache = next;
      return copy(next);
    },
    saveRole(roleKey, patch) {
      const key = String(roleKey || '').trim();
      if (!ROLE_KEY_RE.test(key)) return copy(read());
      const cur = read();
      const prev = cur.roles[key] || {
        enabled: false,
        mode: cur.mode,
        minutes: cur.intervalMinutes,
        days: cur.days.slice(),
        times: cur.times.slice(),
        time: cur.time
      };
      const merged = { ...prev, ...(patch && typeof patch === 'object' ? patch : {}) };
      if (patch && 'time' in patch && !('times' in patch)) merged.times = [patch.time];
      const nextRoles = { ...cur.roles, [key]: normalizeRoleConfig(merged, cur) };
      const next = { ...cur, roles: nextRoles };
      persist(next);
      cache = next;
      return copy(next);
    },
    stopAllRoles() {
      const cur = read();
      const nextRoles = {};
      let changed = false;
      for (const [k, v] of Object.entries(cur.roles || {})) {
        if (v && v.enabled) changed = true;
        nextRoles[k] = { ...v, enabled: false };
      }
      if (!changed) return copy(cur);
      const next = { ...cur, roles: nextRoles };
      persist(next);
      cache = next;
      return copy(next);
    }
  };
}

module.exports = {
  createRefreshSchedule, normalizePrefs, normalizeRoleConfig, DEFAULTS,
  MIN_MINUTES, MAX_MINUTES, MAX_TIMES, DEFAULT_DAYS, DEFAULT_TIME, clampTimes, clampTime
};
