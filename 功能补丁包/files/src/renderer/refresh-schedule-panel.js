'use strict';
// 定时刷新面板：锚在工具栏刷新按钮右侧，复用现有的 menu-popover / menu-backdrop 层级。
// 两种方式共用一块面板：按间隔（原有）与按时间（每周指定周几 + 若干时刻）。
(function () {
  const engine = () => window.EasyRefreshTimer || null;
  const core = () => window.EasyRefreshCore || null;

  let menu = null;
  let backdrop = null;
  let countLabel = null;
  let modeTabs = null;
  let intervalBox = null;
  let clockBox = null;
  let chipsBox = null;
  let customInput = null;
  let timesBox = null;
  let timeInput = null;
  let addTimeBtn = null;
  let dayBox = null;
  let toggleBtn = null;
  let stopAllBtn = null;
  let statusLine = null;
  let lastLine = null;
  let skipBox = null;
  let ticker = null;

  // 面板里的编辑态（只在本次打开期间有效）
  let pendingMode = 'interval';
  let pendingMinutes = 15;
  let pendingDays = [0, 1, 2, 3, 4, 5, 6];
  let pendingTimes = ['06:00'];
  let notice = '';

  // 用于避免每秒重建 DOM
  let renderedMinutes = null;
  let renderedDays = null;
  let renderedMode = null;
  let renderedTimes = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function build() {
    if (menu) return;
    backdrop = el('div', 'menu-backdrop');
    backdrop.dataset.refreshBackdrop = '1';
    backdrop.onclick = close;

    menu = el('div', 'menu-popover refresh-menu');
    menu.setAttribute('role', 'dialog');
    menu.setAttribute('aria-label', '定时刷新');

    const head = el('div', 'rf-heading');
    head.appendChild(el('strong', null, '定时刷新'));
    countLabel = el('span');
    head.appendChild(countLabel);
    const dismiss = el('button', 'daily-close', '×');
    dismiss.setAttribute('aria-label', '关闭定时刷新');
    dismiss.onclick = close;
    head.appendChild(dismiss);
    menu.appendChild(head);

    // ---- 方式切换 ----
    modeTabs = el('div', 'rf-modes');
    [['interval', '按间隔'], ['clock', '按时间']].forEach(function (pair) {
      const tab = el('button', null, pair[1]);
      tab.type = 'button';
      tab.dataset.mode = pair[0];
      tab.onclick = function () {
        pendingMode = pair[0];
        notice = '';
        const api = engine();
        if (api && typeof api.setMode === 'function') api.setMode(pair[0]);
        paint();
      };
      modeTabs.appendChild(tab);
    });
    menu.appendChild(modeTabs);

    // ---- 按间隔 ----
    intervalBox = el('div', 'rf-box');
    chipsBox = el('div', 'rf-minutes');
    intervalBox.appendChild(chipsBox);

    const customRow = el('div', 'rf-row');
    customRow.appendChild(el('span', null, '自定义'));
    customInput = el('input', 'rf-input-num');
    customInput.type = 'number';
    customInput.min = '1';
    customInput.max = '720';
    customInput.step = '1';
    customInput.setAttribute('aria-label', '自定义刷新间隔（分钟）');
    customInput.addEventListener('change', function () {
      const api = core();
      const minutes = api ? api.clampMinutes(customInput.value) : null;
      if (minutes === null) { customInput.value = String(pendingMinutes || 15); return; }
      applyMinutes(minutes);
    });
    customRow.appendChild(customInput);
    customRow.appendChild(el('span', null, '分钟（1–720）'));
    intervalBox.appendChild(customRow);
    menu.appendChild(intervalBox);

    // ---- 按时间 ----
    clockBox = el('div', 'rf-box');
    clockBox.style.display = 'none';

    const timeHead = el('div', 'rf-time-head');
    timeHead.appendChild(el('span', null, '刷新时刻'));
    timeHead.appendChild(el('small', null, '每天最多可选 24 个时刻'));
    clockBox.appendChild(timeHead);

    timesBox = el('div', 'rf-times');
    clockBox.appendChild(timesBox);

    const addRow = el('div', 'rf-row');
    timeInput = el('input', 'rf-input-time');
    timeInput.type = 'time';
    timeInput.step = '60';
    timeInput.setAttribute('aria-label', '要添加的刷新时刻');
    timeInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') { event.preventDefault(); addTime(timeInput.value); }
    });
    addRow.appendChild(timeInput);
    addTimeBtn = el('button', 'rf-add-btn', '添加时刻');
    addTimeBtn.type = 'button';
    addTimeBtn.onclick = function () { addTime(timeInput.value); };
    addRow.appendChild(addTimeBtn);
    clockBox.appendChild(addRow);

    dayBox = el('div', 'rf-days');
    clockBox.appendChild(dayBox);

    const quickRow = el('div', 'rf-quick');
    quickRow.appendChild(el('span', null, '快速'));
    [['每天', [0, 1, 2, 3, 4, 5, 6]], ['工作日', [1, 2, 3, 4, 5]], ['周末', [0, 6]]].forEach(function (pair) {
      const btn = el('button', 'rf-quick-btn', pair[0]);
      btn.type = 'button';
      btn.onclick = function () { setDays(pair[1]); };
      quickRow.appendChild(btn);
    });
    clockBox.appendChild(quickRow);
    menu.appendChild(clockBox);

    const actions = el('div', 'rf-actions');
    toggleBtn = el('button', 'rf-primary', '对当前标签开启');
    toggleBtn.type = 'button';
    toggleBtn.onclick = function () { toggle(); };
    actions.appendChild(toggleBtn);
    stopAllBtn = el('button', 'rf-stop', '全部停止');
    stopAllBtn.type = 'button';
    stopAllBtn.onclick = function () {
      const api = engine();
      if (api) api.stopAll();
      notice = '';
      paint();
    };
    actions.appendChild(stopAllBtn);

    const statusWrap = el('div', 'rf-status-wrap');
    statusLine = el('p', 'rf-status');
    lastLine = el('p', 'rf-last');
    statusWrap.appendChild(statusLine);
    statusWrap.appendChild(lastLine);
    menu.appendChild(statusWrap);

    const optionRow = el('label', 'rf-option');
    skipBox = el('input');
    skipBox.type = 'checkbox';
    skipBox.onchange = function () {
      const api = engine();
      if (api) api.setSkipWhileDaily(skipBox.checked);
      paint();
    };
    optionRow.appendChild(skipBox);
    optionRow.appendChild(el('span', null, '自动日常运行中跳过刷新'));
    menu.appendChild(optionRow);
    menu.appendChild(actions);

    document.body.appendChild(backdrop);
    document.body.appendChild(menu);
  }

  function current() {
    const api = engine();
    if (!api || typeof api.snapshot !== 'function') {
      return {
        hasTab: false, on: false, mode: pendingMode, minutes: pendingMinutes,
        days: pendingDays.slice(), times: pendingTimes.slice(), time: pendingTimes[0] || '06:00',
        remainingMs: 0, activeCount: 0, label: '', last: '', skipWhileDaily: true,
        defaultMode: 'interval', defaultMinutes: 15, defaultDays: [0, 1, 2, 3, 4, 5, 6],
        defaultTimes: ['06:00'], defaultTime: '06:00'
      };
    }
    return api.snapshot();
  }

  function applyMinutes(minutes) {
    const api = engine();
    const state = current();
    pendingMinutes = minutes;
    notice = '';
    if (api && state.on && state.mode === 'interval') api.setMinutes(minutes);
    paint();
  }

  // 把当前编辑态推给引擎：只在"本标签正跑按时间"时才重排，避免多余动作
  function pushClock() {
    const handle = engine();
    const state = current();
    if (handle && state.on && state.mode === 'clock' && pendingDays.length && pendingTimes.length) {
      try { handle.setClock({ days: pendingDays, times: pendingTimes }); }
      catch (error) { notice = (error && error.message) || '设置失败'; }
    }
  }

  function setDays(days) {
    const api = core();
    pendingDays = api ? api.clampDays(days) : days.slice();
    notice = '';
    pushClock();
    paint();
  }

  function toggleDay(day) {
    const index = pendingDays.indexOf(day);
    const next = pendingDays.slice();
    if (index === -1) next.push(day); else next.splice(index, 1);
    setDays(next);
  }

  function setTimes(times) {
    const api = core();
    pendingTimes = api ? api.parseTimes(times) : times.slice();
    notice = '';
    pushClock();
    paint();
  }

  function addTime(value) {
    const api = core();
    const parsed = api ? api.parseClock(value) : null;
    if (!parsed) {
      notice = '时刻需在 00:00 到 23:59 之间。';
      paint();
      return;
    }
    const text = api.formatClock(parsed.hour, parsed.minute);
    if (pendingTimes.indexOf(text) !== -1) {
      notice = text + ' 已在列表里。';
      paint();
      return;
    }
    if (pendingTimes.length >= (api ? api.MAX_TIMES : 24)) {
      notice = '最多添加 ' + (api ? api.MAX_TIMES : 24) + ' 个时刻。';
      paint();
      return;
    }
    setTimes(pendingTimes.concat([text]));
  }

  function removeTime(value) {
    setTimes(pendingTimes.filter(function (item) { return item !== value; }));
  }

  function toggle() {
    const api = engine();
    if (!api) return;
    const state = current();
    notice = '';
    try {
      if (state.on && state.mode === pendingMode) {
        api.stop();
      } else if (pendingMode === 'interval') {
        api.start(pendingMinutes);
      } else {
        api.startClock({ days: pendingDays, times: pendingTimes });
      }
    } catch (error) {
      notice = (error && error.message) || '开启失败';
    }
    paint();
  }

  function buildChips(minutes) {
    const api = core();
    const presets = api ? api.PRESETS : [5, 10, 15, 30, 60];
    chipsBox.replaceChildren();
    presets.forEach(function (value) {
      const btn = el('button', null, value + ' 分');
      btn.type = 'button';
      btn.dataset.minutes = String(value);
      btn.setAttribute('aria-pressed', String(value === minutes));
      btn.onclick = function () { applyMinutes(value); };
      chipsBox.appendChild(btn);
    });
  }

  function buildTimeChips(times) {
    timesBox.replaceChildren();
    times.forEach(function (value) {
      const chip = el('span', 'rf-time-chip');
      chip.dataset.time = value;
      chip.appendChild(el('span', null, value));
      const del = el('button', 'rf-time-del', '×');
      del.type = 'button';
      del.title = '移除 ' + value;
      del.setAttribute('aria-label', '移除 ' + value);
      del.onclick = function () { removeTime(value); };
      chip.appendChild(del);
      timesBox.appendChild(chip);
    });
  }

  function buildDayChips(days) {
    const api = core();
    const order = api ? api.DAY_ORDER : [1, 2, 3, 4, 5, 6, 0];
    const names = api ? api.DAY_NAMES : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    dayBox.replaceChildren();
    order.forEach(function (day) {
      const on = days.indexOf(day) !== -1;
      const btn = el('button', null, names[day].replace('周', ''));
      btn.type = 'button';
      btn.dataset.day = String(day);
      btn.title = names[day];
      btn.setAttribute('aria-pressed', String(on));
      btn.onclick = function () { toggleDay(day); };
      dayBox.appendChild(btn);
    });
  }

  function paint() {
    if (!menu) return;
    const api = core();
    const state = current();

    // ---- 方式 ----
    if (renderedMode !== pendingMode) {
      renderedMode = pendingMode;
      Array.prototype.forEach.call(modeTabs.children, function (tab) {
        const on = tab.dataset.mode === pendingMode;
  
        tab.setAttribute('aria-pressed', String(on));
      });
      intervalBox.style.display = pendingMode === 'interval' ? 'flex' : 'none';
      clockBox.style.display = pendingMode === 'clock' ? 'flex' : 'none';
    }

    // ---- 间隔 ----
    const minutes = pendingMinutes || state.defaultMinutes || 15;
    if (renderedMinutes !== minutes) { renderedMinutes = minutes; buildChips(minutes); }
    if (document.activeElement !== customInput) customInput.value = String(minutes);

    // ---- 时刻列表与星期 ----
    const timesSig = pendingTimes.join(',');
    if (renderedTimes !== timesSig) { renderedTimes = timesSig; buildTimeChips(pendingTimes); }
    const daysSig = pendingDays.join(',');
    if (renderedDays !== daysSig) { renderedDays = daysSig; buildDayChips(pendingDays); }

    // ---- 按钮 ----
    countLabel.textContent = state.activeCount ? '已开启 ' + state.activeCount + ' 个标签' : '未开启';
    if (state.on && state.mode === pendingMode) toggleBtn.textContent = '关闭本标签定时刷新';
    else if (state.on) toggleBtn.textContent = '改用「' + (pendingMode === 'clock' ? '按时间' : '按间隔') + '」开启';
    else toggleBtn.textContent = '对当前标签开启';
    const blockedDays = pendingMode === 'clock' && !pendingDays.length;
    const blockedTimes = pendingMode === 'clock' && !pendingTimes.length;
    const blocked = blockedDays || blockedTimes;
    toggleBtn.disabled = (!state.hasTab && !state.on) || (blocked && !(state.on && state.mode === pendingMode));
    stopAllBtn.disabled = !state.activeCount;
    toggleBtn.classList.toggle('is-running', state.on && state.mode === pendingMode);
    addTimeBtn.disabled = pendingTimes.length >= (api ? api.MAX_TIMES : 24);

    // ---- 状态行 ----
    if (!state.hasTab) {
      statusLine.textContent = '请先打开一个游戏标签页。';
    } else if (state.on) {
      const next = api ? api.formatRemaining(state.remainingMs) : '';
      statusLine.textContent = next + ' 后刷新 · ' + state.label;
    } else {
      statusLine.textContent = '本标签未开启定时刷新';
    }

    if (notice) {
      lastLine.textContent = notice;
    } else if (blockedDays) {
      lastLine.textContent = '按时间模式请至少勾选一个星期。';
    } else if (blockedTimes) {
      lastLine.textContent = '按时间模式请至少添加一个时刻。';
    } else if (state.last) {
      lastLine.textContent = '最近：' + state.last;
    } else {
      lastLine.textContent = '到点按账号卡片凭证重进本标签（无已保存凭证时普通刷新）。';
    }
    skipBox.checked = state.skipWhileDaily !== false;
  }

  function adopt(state) {
    const api = core();
    pendingMode = state.on ? state.mode : (state.defaultMode || 'interval');
    pendingMinutes = state.on && state.mode === 'interval' ? state.minutes : (state.defaultMinutes || 15);
    const days = state.on && state.mode === 'clock' ? state.days : (state.defaultDays || [0, 1, 2, 3, 4, 5, 6]);
    pendingDays = api ? api.clampDays(days) : days.slice();
    const times = state.on && state.mode === 'clock'
      ? (state.times || [state.time])
      : (state.defaultTimes || [state.defaultTime || '06:00']);
    const list = api ? api.parseTimes(times) : times.slice();
    pendingTimes = list.length ? list : ['06:00'];
    renderedMode = null;
    renderedMinutes = null;
    renderedDays = null;
    renderedTimes = null;
    timeInput.value = pendingTimes[0];
  }

  function open() {
    build();
    notice = '';
    adopt(current());
    paint();
    const api = engine();
    if (api && typeof api.load === 'function') {
      Promise.resolve(api.load()).then(function () {
        if (!current().on) adopt(current());
        paint();
      }).catch(function () {});
    }
    closePeers();
    const anchor = document.getElementById('btn-refresh-timer');
    menu.classList.add('open');
    const right = window.innerWidth - anchor.getBoundingClientRect().right;
    menu.style.right = Math.max(8, Math.min(right, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    menu.querySelector('.daily-close').focus();
    backdrop.classList.add('open');
    if (ticker) clearInterval(ticker);
    ticker = setInterval(paint, 1000);
  }

  function close() {
    if (!menu || !menu.classList.contains('open')) return;
    menu.classList.remove('open');
    const anchor = document.getElementById('btn-refresh-timer');
    anchor.setAttribute('aria-expanded', 'false');
    anchor.focus();
    backdrop.classList.remove('open');
    if (ticker) { clearInterval(ticker); ticker = null; }
  }

  function closePeers() {
    try {
      const more = document.getElementById('moreMenu'), moreBackdrop = document.getElementById('moreBackdrop');
      if (more) more.classList.remove('open');
      if (moreBackdrop) moreBackdrop.classList.remove('open');
      const speed = document.getElementById('speedMenu'), speedBackdrop = document.getElementById('speedBackdrop');
      if (speed) speed.classList.remove('open');
      if (speedBackdrop) speedBackdrop.classList.remove('open');
    } catch (_) {}
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Tab' && menu?.classList.contains('open')) {
      const items = [...menu.querySelectorAll('button:not(:disabled),input')].filter(el => el.getClientRects().length);
      const last = items[items.length - 1];
      if (event.target === (event.shiftKey ? items[0] : last)) {
        event.preventDefault(); (event.shiftKey ? last : items[0]).focus();
      }
    }
    if (event.key === 'Escape' && menu && menu.classList.contains('open')) {
      event.stopPropagation();
      close();
    }
  }, true);

  window.EasyRefreshPanel = {
    open: open,
    close: close,
    paint: paint,
    isOpen: function () { return !!(menu && menu.classList.contains('open')); }
  };
})();
