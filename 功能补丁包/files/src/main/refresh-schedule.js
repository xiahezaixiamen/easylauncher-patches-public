'use strict';
// 定时刷新的偏好存储：刷新方式（间隔 / 时间点）、间隔分钟数、周几、时刻列表，
// 以及"自动日常运行中跳过"开关。
// 只存偏好；每个标签页的倒计时属于会话内状态，不落盘。
const fs = require('fs');
const { atomicWrite } = require('./settings');

const FORMAT = 2;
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

function copy(data) {
  return { ...data, days: data.days.slice(), times: data.times.slice() };
}

function createRefreshSchedule(file) {
  let cache = null;
  function read() {
    if (cache) return cache;
    try {
      cache = normalizePrefs(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      cache = normalizePrefs(null);
    }
    return cache;
  }
  return {
    read() {
      return copy(read());
    },
    save(patch) {
      const merged = { ...read(), ...(patch && typeof patch === 'object' ? patch : {}) };
      // 只给了 time 没给 times 时，按单时刻处理，避免旧的调用方被忽略
      if (patch && 'time' in patch && !('times' in patch)) merged.times = [patch.time];
      const next = normalizePrefs(merged);
      atomicWrite(file, JSON.stringify({ format: FORMAT, ...next }, null, 2) + '\n');
      cache = next;
      return copy(next);
    }
  };
}

module.exports = {
  createRefreshSchedule, normalizePrefs, DEFAULTS,
  MIN_MINUTES, MAX_MINUTES, MAX_TIMES, DEFAULT_DAYS, DEFAULT_TIME, clampTimes, clampTime
};
