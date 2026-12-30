'use strict';
// 倍速区间定时面板：从倍速下拉菜单的「区间定时…」打开，沿用 EasyLauncher 原生玻璃态面板样式。
// 每条区间 = 星期多选 + 开始时间 + 倍率 + 结束时间；开始时刻设为该倍率，结束时刻还原 1x。
(function () {
  const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const RATES = [0.5, 2, 4, 6, 10];
  const MAX_RULES = 24;

  let panel = null;
  let backdrop = null;
  let listBox = null;
  let statusLine = null;
  let nextLine = null;
  let msgLine = null;
  let enableBox = null;
  let addBtn = null;
  let countLabel = null;

  let draft = { enabled: true, rules: [] };
  let status = null;
  let invokeFn = null;
  let onCloseCb = null;
  let pollTimer = null;
  let saveTimer = null;
  let saving = false;
  let saveAgain = false;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function invoke() {
    const args = Array.prototype.slice.call(arguments);
    if (typeof invokeFn === 'function') return invokeFn.apply(null, args);
    if (window.easyIPC) return window.easyIPC.invoke.apply(window.easyIPC, args);
    return Promise.reject(new Error('当前页面不支持此操作'));
  }

  function toMinutes(text) {
    if (typeof text !== 'string') return null;
    const matched = /^\s*(\d{1,2}):(\d{1,2})\s*$/.exec(text);
    if (!matched) return null;
    const hour = Number(matched[1]), minute = Number(matched[2]);
    if (!(hour >= 0 && hour <= 23) || !(minute >= 0 && minute <= 59)) return null;
    return hour * 60 + minute;
  }

  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function clockText(date) { return pad2(date.getHours()) + ':' + pad2(date.getMinutes()); }

  function newId() {
    return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function ruleSummary(rule) {
    const ordered = DAY_ORDER.filter(day => rule.days.indexOf(day) !== -1).map(day => DAY_NAMES[day]);
    const daysText = ordered.length === 7 ? '每天' : (ordered.length ? ordered.join('、') : '未选星期');
    const s = toMinutes(rule.start), e = toMinutes(rule.end);
    if (s === null || e === null) return daysText + '：请填写完整的开始和结束时间';
    if (s === e) return daysText + '：开始和结束时间不能相同';
    const nextDay = e <= s ? '次日 ' : '';
    return daysText + ' ' + rule.start + ' 开启 ' + rule.rate + 'x，' + nextDay + rule.end + ' 还原 1x';
  }

  function setMessage(text) {
    if (msgLine) msgLine.textContent = text || '';
  }

  function paintStatus() {
    if (!panel) return;
    const activeId = status && status.active ? status.active.ruleId : null;
    let mainText;
    if (!draft.enabled) {
      mainText = '总开关已关闭：所有区间都不会生效。';
    } else if (status && status.active) {
      const end = new Date(status.active.endsAt);
      mainText = '生效中：' + status.active.rate + 'x，至 ' + clockText(end) + ' 自动还原 1x';
    } else {
      mainText = '当前没有生效的区间，游戏保持手动设置的倍速。';
    }
    statusLine.textContent = mainText;
    if (status && status.nextChangeAt) {
      const at = new Date(status.nextChangeAt);
      nextLine.textContent = '下次切换：' + DAY_NAMES[at.getDay()] + ' ' + clockText(at);
    } else {
      nextLine.textContent = draft.rules.length ? '当前设置不会触发倍速切换。' : '尚未设置区间。';
    }
    const cards = listBox.querySelectorAll('[data-rule-id]');
    for (const card of cards) {
      card.classList.toggle('is-active', card.dataset.ruleId === activeId);
    }
    countLabel.textContent = draft.rules.length ? '共 ' + draft.rules.length + ' 条' : '';
  }

  function renderRule(rule) {
    const card = el('div', 'ss-rule' + (rule.enabled === false ? ' is-disabled' : ''));
    card.dataset.ruleId = rule.id;

    const top = el('div', 'ss-rule-top');
    const enable = el('input');
    enable.type = 'checkbox';
    enable.checked = rule.enabled !== false;
    enable.title = '启用这条区间';
    enable.setAttribute('aria-label', '启用这条区间');
    enable.onchange = function () {
      rule.enabled = enable.checked;
      card.classList.toggle('is-disabled', !rule.enabled);
      updateCard(card, rule);
      scheduleSave();
    };
    top.appendChild(enable);
    top.appendChild(el('span', 'ss-day-label', '星期'));

    const daysWrap = el('div', 'ss-days');
    DAY_ORDER.forEach(function (day) {
      const button = el('button', 'ss-day', DAY_NAMES[day].slice(1));
      button.type = 'button';
      button.title = DAY_NAMES[day];
      button.setAttribute('aria-pressed', String(rule.days.indexOf(day) !== -1));
      button.setAttribute('aria-label', DAY_NAMES[day]);
      button.onclick = function () {
        const at = rule.days.indexOf(day);
        if (at === -1) rule.days.push(day); else rule.days.splice(at, 1);
        rule.days.sort(function (a, b) { return a - b; });
        button.setAttribute('aria-pressed', String(rule.days.indexOf(day) !== -1));
        updateCard(card, rule);
        scheduleSave();
      };
      daysWrap.appendChild(button);
    });
    top.appendChild(daysWrap);

    const del = el('button', 'ss-del', '×');
    del.type = 'button';
    del.title = '删除这条区间';
    del.setAttribute('aria-label', '删除这条区间');
    del.onclick = function () {
      const index = draft.rules.indexOf(rule);
      if (index !== -1) draft.rules.splice(index, 1);
      renderAll();
      scheduleSave();
    };
    top.appendChild(del);
    card.appendChild(top);

    const row = el('div', 'ss-rule-row');
    row.appendChild(el('span', null, '开始'));
    const startInput = el('input', 'ss-time');
    startInput.type = 'time';
    startInput.step = '60';
    startInput.value = rule.start || '';
    startInput.setAttribute('aria-label', '开始时间');
    startInput.onchange = function () {
      rule.start = startInput.value;
      updateCard(card, rule);
      scheduleSave();
    };
    row.appendChild(startInput);

    row.appendChild(el('span', null, '倍率'));
    const select = el('select', 'ss-rate');
    select.setAttribute('aria-label', '区间内倍率');
    RATES.forEach(function (rate) {
      const option = el('option', null, rate + 'x');
      option.value = String(rate);
      select.appendChild(option);
    });
    select.value = String(rule.rate);
    select.onchange = function () {
      rule.rate = Number(select.value);
      updateCard(card, rule);
      scheduleSave();
    };
    row.appendChild(select);

    row.appendChild(el('span', null, '结束'));
    const endInput = el('input', 'ss-time');
    endInput.type = 'time';
    endInput.step = '60';
    endInput.value = rule.end || '';
    endInput.setAttribute('aria-label', '结束时间');
    endInput.onchange = function () {
      rule.end = endInput.value;
      updateCard(card, rule);
      scheduleSave();
    };
    row.appendChild(endInput);

    row.appendChild(el('span', null, '后还原 1x'));
    card.appendChild(row);

    const summary = el('div', 'ss-summary');
    summary.dataset.ruleSummary = '1';
    summary.textContent = ruleSummary(rule);
    card.appendChild(summary);
    return card;
  }

  function updateCard(card, rule) {
    const summary = card.querySelector('[data-rule-summary]');
    if (summary) summary.textContent = ruleSummary(rule);
  }

  function renderAll() {
    if (!panel) return;
    listBox.replaceChildren();
    if (!draft.rules.length) {
      listBox.appendChild(el('div', 'ss-empty',
        '还没有区间。示例：周一 11:05 开启 6x，11:10 还原 1x。点下方「新增区间」开始设置。'));
    } else {
      draft.rules.forEach(function (rule) { listBox.appendChild(renderRule(rule)); });
    }
    addBtn.disabled = draft.rules.length >= MAX_RULES;
    paintStatus();
  }

  function validateDraft() {
    if (draft.rules.length > MAX_RULES) return '最多只能设置 ' + MAX_RULES + ' 条区间';
    for (let i = 0; i < draft.rules.length; i++) {
      const rule = draft.rules[i], label = '第 ' + (i + 1) + ' 条区间';
      const s = toMinutes(rule.start), e = toMinutes(rule.end);
      if (s === null || e === null) return label + '：请填写完整的开始和结束时间';
      if (s === e) return label + '：开始和结束时间不能相同';
      if (!rule.days.length) return label + '：至少选一个星期';
      if (RATES.indexOf(Number(rule.rate)) === -1) return label + '：倍率无效';
    }
    return '';
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saveTimer = null;
      pushSave();
    }, 150);
  }

  function pushSave() {
    const problem = validateDraft();
    if (problem) { setMessage(problem); return Promise.resolve(false); }
    if (saving) { saveAgain = true; return Promise.resolve(false); }
    saving = true;
    setMessage('正在保存…');
    const payload = {
      enabled: !!draft.enabled,
      rules: draft.rules.map(function (rule) {
        return { id: rule.id, enabled: rule.enabled !== false, days: rule.days.slice(), start: rule.start, end: rule.end, rate: Number(rule.rate) };
      })
    };
    return invoke('speed-schedule', 'save', payload).then(function (res) {
      if (res && res.status) status = res.status;
      setMessage('已保存');
      paintStatus();
      return true;
    }).catch(function (error) {
      setMessage('保存失败：' + ((error && error.message) || '未知错误'));
      return false;
    }).then(function (ok) {
      saving = false;
      if (saveAgain) { saveAgain = false; pushSave(); }
      return ok;
    });
  }

  function refreshStatus() {
    if (!panel || !panel.classList.contains('open')) return;
    invoke('speed-schedule', 'get').then(function (res) {
      if (!res) return;
      status = res.status || null;
      paintStatus();
    }).catch(function () {});
  }

  function adopt(res) {
    const source = res && typeof res === 'object' ? res : {};
    draft = {
      enabled: source.enabled !== false,
      rules: (Array.isArray(source.rules) ? source.rules : []).map(function (rule) {
        return {
          id: rule.id, enabled: rule.enabled !== false,
          days: Array.isArray(rule.days) ? rule.days.slice().sort(function (a, b) { return a - b; }) : [],
          start: rule.start || '', end: rule.end || '', rate: Number(rule.rate)
        };
      })
    };
    status = source.status || null;
    enableBox.checked = draft.enabled;
  }

  function position() {
    if (!panel) return;
    const anchor = document.getElementById('speed-select');
    const rect = anchor ? anchor.getBoundingClientRect() : { bottom: 44, right: window.innerWidth - 16 };
    const width = panel.offsetWidth || 462;
    const height = panel.offsetHeight || 320;
    let left = rect.right - width;
    if (left < 8) left = 8;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    let top = rect.bottom + 8;
    if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8);
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
  }

  function closePeers() {
    try {
      ['speedMenu', 'speedBackdrop', 'moreMenu', 'moreBackdrop'].forEach(function (id) {
        const node = document.getElementById(id);
        if (node) node.classList.remove('open');
      });
      const speedButton = document.getElementById('speed-select');
      if (speedButton) speedButton.setAttribute('aria-expanded', 'false');
      if (window.EasyRefreshPanel && typeof window.EasyRefreshPanel.isOpen === 'function' && window.EasyRefreshPanel.isOpen()) {
        window.EasyRefreshPanel.close();
      }
    } catch (_) {}
  }

  function build() {
    if (panel) return;
    backdrop = el('div', 'menu-backdrop speed-schedule-backdrop');
    backdrop.onclick = close;

    panel = el('div', 'menu-popover speed-schedule-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '倍速定时');

    const head = el('div', 'ss-head');
    head.appendChild(el('strong', null, '倍速定时'));
    countLabel = el('span', 'ss-count');
    head.appendChild(countLabel);
    const closeBtn = el('button', 'daily-close', '×');
    closeBtn.type = 'button';
    closeBtn.title = '关闭';
    closeBtn.setAttribute('aria-label', '关闭倍速定时');
    closeBtn.onclick = close;
    head.appendChild(closeBtn);
    panel.appendChild(head);

    panel.appendChild(el('p', 'ss-explain',
      '到开始时刻自动把游戏倍速设为所选倍率，到结束时刻还原 1x。结束时间早于开始时间表示跨到次日。所有已打开的游戏标签一起生效。'));

    const enableRow = el('label', 'ss-enable');
    enableRow.appendChild(el('span', null, '启用区间定时'));
    enableBox = el('input');
    enableBox.type = 'checkbox';
    enableBox.onchange = function () {
      draft.enabled = enableBox.checked;
      paintStatus();
      scheduleSave();
    };
    enableRow.appendChild(enableBox);
    panel.appendChild(enableRow);

    const statusBox = el('div', 'ss-status-box');
    statusLine = el('p', 'ss-status');
    nextLine = el('p', 'ss-next');
    statusBox.appendChild(statusLine);
    statusBox.appendChild(nextLine);
    panel.appendChild(statusBox);

    listBox = el('div', 'ss-list');
    panel.appendChild(listBox);

    const addRow = el('div', 'ss-add-row');
    addBtn = el('button', 'ss-add-btn', '+ 新增区间');
    addBtn.type = 'button';
    addBtn.onclick = function () {
      if (draft.rules.length >= MAX_RULES) return;
      const rule = { id: newId(), enabled: true, days: [new Date().getDay()], start: '11:05', end: '11:10', rate: 6 };
      draft.rules.push(rule);
      renderAll();
      scheduleSave();
    };
    addRow.appendChild(addBtn);
    addRow.appendChild(el('span', 'ss-hint', '默认 11:05 开启 6x，11:10 还原 1x，可自行修改'));
    panel.appendChild(addRow);

    msgLine = el('p', 'ss-msg');
    panel.appendChild(msgLine);

    document.body.appendChild(backdrop);
    document.body.appendChild(panel);
  }

  function open(options) {
    const opts = options || {};
    build();
    invokeFn = opts.invoke || null;
    onCloseCb = opts.onClose || null;
    draft = { enabled: true, rules: [] };
    status = null;
    saving = false;
    saveAgain = false;
    setMessage('');
    closePeers();
    renderAll();
    panel.classList.add('open');
    backdrop.classList.add('open');
    position();
    window.addEventListener('resize', position);
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(refreshStatus, 1000);
    invoke('speed-schedule', 'get').then(function (res) {
      adopt(res);
      renderAll();
      position();
    }).catch(function (error) {
      setMessage('读取设置失败：' + ((error && error.message) || '未知错误'));
    });
  }

  function close() {
    if (!panel) return;
    panel.classList.remove('open');
    backdrop.classList.remove('open');
    window.removeEventListener('resize', position);
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      pushSave();
    }
    const callback = onCloseCb;
    onCloseCb = null;
    if (typeof callback === 'function') { try { callback(); } catch (_) {} }
  }

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && panel && panel.classList.contains('open')) {
      event.stopPropagation();
      close();
    }
  }, true);

  window.EasySpeedSchedulePanel = {
    open: open,
    close: close,
    isOpen: function () { return !!(panel && panel.classList.contains('open')); }
  };
})();
