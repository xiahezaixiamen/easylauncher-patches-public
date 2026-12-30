'use strict';
// 定时刷新的纯逻辑核心：不碰 DOM、不碰 Electron，便于单独测试。
// 两种模式并存：
//   interval —— 每隔 N 分钟刷新一次（原有能力，保留）
//   clock    —— 每周指定周几的若干时刻各刷新一次（同一天可多个时刻）
(function (global) {
  const MIN_MINUTES = 1;
  const MAX_MINUTES = 720;
  const PRESETS = [5, 10, 15, 30, 60];
  // 手动刷新后的保护窗口：这段时间内不再自动刷新，避免与用户操作叠加
  const RECENT_GUARD_MS = 5000;

  // 索引与 Date#getDay() 一致：0 是周日
  const DAY_NAMES = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
  // 界面按周一开头的习惯排列，存储仍用 getDay() 的索引
  const DAY_ORDER = Object.freeze([1, 2, 3, 4, 5, 6, 0]);
  const WEEKDAYS = Object.freeze([1, 2, 3, 4, 5]);
  const WEEKEND = Object.freeze([0, 6]);

  const MODES = Object.freeze(['interval', 'clock']);
  const DEFAULT_MODE = 'interval';
  const DEFAULT_CLOCK_DAYS = Object.freeze([0, 1, 2, 3, 4, 5, 6]);
  const DEFAULT_CLOCK_TIME = '06:00';
  // 单日时刻数量上限：24 个足够覆盖"每小时一次"，再多就该用按间隔
  const MAX_TIMES = 24;

  function clampMinutes(value) {
    const n = Number(value);
    if (!isFinite(n)) return null;
    const rounded = Math.round(n);
    if (rounded < MIN_MINUTES || rounded > MAX_MINUTES) return null;
    return rounded;
  }

  function periodMs(minutes) {
    const m = clampMinutes(minutes);
    return m === null ? null : m * 60000;
  }

  function nextDueAt(now, minutes, from) {
    const period = periodMs(minutes);
    if (period === null) return null;
    const base = Number.isFinite(Number(from)) ? Number(from) : Number(now);
    return base + period;
  }

  function remainingMs(now, nextAt) {
    const left = Number(nextAt) - Number(now);
    if (!isFinite(left) || left <= 0) return 0;
    return left;
  }

  function formatRemaining(ms) {
    const total = Math.max(0, Math.round(Number(ms) / 1000) || 0);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const pad = value => (value < 10 ? '0' + value : String(value));
    if (hours > 0) return hours + ':' + pad(minutes) + ':' + pad(seconds);
    return minutes + ':' + pad(seconds);
  }

  // ---------- 时间点模式 ----------

  function normalizeMode(value) {
    return MODES.indexOf(value) === -1 ? DEFAULT_MODE : value;
  }

  // 只接受 HH:MM（00:00–23:59）；也接受 H:MM 这种少写前导零的写法
  function parseClock(text) {
    if (typeof text !== 'string') return null;
    const matched = /^\s*(\d{1,2})\s*:\s*(\d{1,2})\s*$/.exec(text);
    if (!matched) return null;
    const hour = Number(matched[1]);
    const minute = Number(matched[2]);
    if (!(hour >= 0 && hour <= 23)) return null;
    if (!(minute >= 0 && minute <= 59)) return null;
    return { hour: hour, minute: minute };
  }

  function formatClock(hour, minute) {
    const pad = value => (value < 10 ? '0' + value : String(value));
    const h = Number(hour);
    const m = Number(minute);
    if (!isFinite(h) || !isFinite(m)) return DEFAULT_CLOCK_TIME;
    if (h < 0 || h > 23 || m < 0 || m > 59) return DEFAULT_CLOCK_TIME;
    return pad(Math.floor(h)) + ':' + pad(Math.floor(m));
  }

  // 把数组、或 "06:00, 12:30 18:00" 这类文本归一成去重升序的 HH:MM 数组。
  // 非法项直接剔除；全部非法时返回空数组，由调用方决定回落值。
  function parseTimes(value) {
    let raw = [];
    if (Array.isArray(value)) raw = value;
    else if (typeof value === 'string') raw = value.split(/[\s,，、;；|]+/);
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const parsed = parseClock(raw[i]);
      if (!parsed) continue;
      const text = formatClock(parsed.hour, parsed.minute);
      if (out.indexOf(text) === -1) out.push(text);
    }
    out.sort();
    return out.slice(0, MAX_TIMES);
  }

  // 单个时刻与时刻列表的统一展示：超过 3 个时缩写，避免提示文字过长
  function formatTimeList(times) {
    const list = parseTimes(times);
    if (!list.length) return DEFAULT_CLOCK_TIME;
    if (list.length <= 3) return list.join('、');
    return list.slice(0, 3).join('、') + ' 等 ' + list.length + ' 个时刻';
  }

  function clampDays(days) {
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

  // 从 after 之后找第一个落在 days 里、且时刻为该列表某一项的时间戳。
  // 逐日推进，同一天内取"最近且未过"的那个时刻；月份的进位交给 Date。
  function nextClockAtList(after, days, times) {
    const dayList = clampDays(days);
    const timeList = parseTimes(times);
    if (!dayList.length || !timeList.length) return null;
    const base = Number(after);
    if (!isFinite(base)) return null;
    const slots = [];
    for (let i = 0; i < timeList.length; i++) {
      const parsed = parseClock(timeList[i]);
      if (parsed) slots.push(parsed);
    }
    if (!slots.length) return null;
    const origin = new Date(base);
    let best = null;
    for (let offset = 0; offset <= 7; offset++) {
      const year = origin.getFullYear();
      const month = origin.getMonth();
      const day = origin.getDate() + offset;
      if (dayList.indexOf(new Date(year, month, day).getDay()) === -1) continue;
      for (let i = 0; i < slots.length; i++) {
        const at = new Date(year, month, day, slots[i].hour, slots[i].minute, 0, 0).getTime();
        if (at > base && (best === null || at < best)) best = at;
      }
      // 日期是递增的，当天已有可用时刻就一定是最近的
      if (best !== null) return best;
    }
    return best;
  }

  // 单时刻版本，保留给需要 pinpoint 的调用
  function nextClockAt(after, days, hour, minute) {
    const h = Number(hour);
    const m = Number(minute);
    if (!(h >= 0 && h <= 23) || !(m >= 0 && m <= 59)) return null;
    return nextClockAtList(after, days, [formatClock(h, m)]);
  }

  function describeClock(days, times) {
    const list = clampDays(days);
    if (!list.length) return '未选择星期';
    const label = formatTimeList(typeof times === 'string' ? parseTimes(times) : times);
    if (list.length === 7) return '每天 ' + label;
    if (list.length === 5 && WEEKDAYS.every(day => list.indexOf(day) !== -1)) return '工作日 ' + label;
    if (list.length === 2 && WEEKEND.every(day => list.indexOf(day) !== -1)) return '周末 ' + label;
    return list.map(day => DAY_NAMES[day]).join('、') + ' ' + label;
  }

  const SKIP_TEXT = Object.freeze({
    off: '未开启',
    gone: '标签已关闭',
    loading: '页面正在加载',
    'queue-active': '自动日常运行中',
    'queue-unknown': '无法确认自动日常状态',
    recent: '刚刷新过'
  });

  // 返回跳过原因；返回 null 表示可以执行刷新
  function skipReason(check) {
    const c = check || {};
    if (!c.on) return 'off';
    if (!c.tabAlive || !c.webview) return 'gone';
    if (c.loading) return 'loading';
    if (c.skipWhileDaily) {
      if (c.queueUnknown) return 'queue-unknown';
      if (c.queueActive) return 'queue-active';
    }
    const now = Number(c.now);
    const last = Number(c.lastRefreshAt);
    if (isFinite(now) && isFinite(last) && now - last < RECENT_GUARD_MS) return 'recent';
    return null;
  }

  const api = {
    MIN_MINUTES, MAX_MINUTES, PRESETS, RECENT_GUARD_MS, MAX_TIMES,
    DAY_NAMES, DAY_ORDER, WEEKDAYS, WEEKEND, MODES, DEFAULT_MODE,
    DEFAULT_CLOCK_DAYS, DEFAULT_CLOCK_TIME,
    clampMinutes, periodMs, nextDueAt, remainingMs, formatRemaining, skipReason, SKIP_TEXT,
    normalizeMode, parseClock, formatClock, parseTimes, formatTimeList,
    clampDays, nextClockAt, nextClockAtList, describeClock
  };

  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (global) global.EasyRefreshCore = api;
})(typeof window !== 'undefined' ? window : null);
