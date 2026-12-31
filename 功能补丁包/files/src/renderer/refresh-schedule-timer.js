'use strict';
// 定时刷新调度引擎（纯渲染层）：
// 支持按间隔（interval）与按星期+多时刻（clock）两种模式；
// 计时按绝对到期时间推进，避免窗口最小化导致的定时器节流漂移。
(function () {
  window.createEasyRefreshTimer = function createEasyRefreshTimer({
    getTabs,
    getActiveTabId,
    button,
    guestIdFor,
    watchGameLoad,
    relaunchByCard,
    invoke,
  }) {
    const schedules = new Map();
    const prefs = {
      mode: 'interval',
      intervalMinutes: 15,
      days: [0, 1, 2, 3, 4, 5, 6],
      times: ['06:00'],
      skipWhileDaily: true,
    };
    let prefsLoaded = false;

    const core = () => window.EasyRefreshCore;
    const currentTab = () => {
      const id = getActiveTabId();
      return getTabs().find(t => t.id === id) || null;
    };

    function entryLabel(entry) {
      const api = core();
      if (!entry) return '';
      if (entry.mode === 'clock') {
        return api ? api.describeClock(entry.days, entry.times) : (entry.times || []).join('、');
      }
      return '每 ' + entry.minutes + ' 分钟';
    }

    function syncButton() {
      if (!button) return;
      const tab = currentTab();
      const entry = tab ? schedules.get(tab.id) : null;
      button.disabled = !(tab && (tab._webview || tab._refreshPending));
      button.setAttribute('aria-pressed', String(!!entry));
      button.classList.toggle('active', !!entry);
      let title = '定时刷新';
      if (entry) title += '：' + entryLabel(entry);
      if (schedules.size > 1) title += '（已开启 ' + schedules.size + ' 个标签）';
      button.title = title;
    }

    function repaint() {
      if (window.EasyRefreshPanel && window.EasyRefreshPanel.isOpen()) window.EasyRefreshPanel.paint();
    }

    function dispose(tabId) {
      const entry = schedules.get(tabId);
      if (!entry) return;
      if (entry.timer) clearTimeout(entry.timer);
      schedules.delete(tabId);
      syncButton();
      repaint();
    }

    function disposeAll() {
      schedules.forEach(entry => { if (entry.timer) clearTimeout(entry.timer); });
      schedules.clear();
      syncButton();
    }

    function clockText() {
      const d = new Date();
      const pad = v => (v < 10 ? '0' + v : String(v));
      return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    }

    async function performRefresh(tab) {
      if (!tab?._webview || tab._refreshPending || tab._manualRefresh) return 'busy';
      if (Date.now() - (tab._lastRefreshAt || 0) < 5000) return 'busy';
      let loading = false;
      try { loading = !!tab._webview.isLoading(); } catch (_) { return 'cancel'; }
      if (loading) return 'busy';
      tab._refreshPending = true;
      tab._manualRefresh = true;
      tab._lastRefreshAt = Date.now();
      try {
        if (typeof relaunchByCard === 'function') {
          const outcome = await relaunchByCard(tab);
          if (outcome === 'card' || outcome === 'card-cleared') {
            clearTimeout(tab._manualRefreshTimer);
            tab._manualRefreshTimer = setTimeout(() => { tab._manualRefresh = false; }, 4000);
            return outcome;
          }
          if (outcome !== 'fallback') {
            tab._manualRefresh = false;
            return outcome;
          }
        }
        if (!tab._webview) {
          tab._manualRefresh = false;
          return 'cancel';
        }
        watchGameLoad(tab);
        try { tab._webview.reloadIgnoringCache(); }
        catch (_) { tab._webview.reload(); }
        clearTimeout(tab._manualRefreshTimer);
        tab._manualRefreshTimer = setTimeout(() => { tab._manualRefresh = false; }, 4000);
        return 'frame';
      } catch (_) {
        tab._manualRefresh = false;
        return 'cancel';
      } finally {
        tab._refreshPending = false;
        syncButton();
      }
    }

    function nextAtFor(entry, now) {
      const api = core();
      if (entry.mode === 'clock') {
        const next = api ? api.nextClockAtList(now, entry.days, entry.times) : null;
        return next === null ? now + 60000 : next;
      }
      const at = api ? api.nextDueAt(now, entry.minutes) : null;
      return at === null ? now + (entry.minutes || 15) * 60000 : at;
    }

    function arm(entry) {
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      const api = core();
      if (!api) return;
      function step() {
        if (schedules.get(entry.tabId) !== entry) return;
        const remaining = api.remainingMs(Date.now(), entry.nextAt);
        if (remaining > 0) {
          entry.timer = setTimeout(step, Math.min(remaining, 30000));
          return;
        }
        entry.timer = null;
        run(entry).catch(error => { entry.last = '刷新失败：' + error.message; }).finally(() => {
          if (schedules.get(entry.tabId) !== entry) return;
          entry.nextAt = nextAtFor(entry, Date.now());
          arm(entry);
          syncButton();
          repaint();
        });
      }
      entry.timer = setTimeout(step, Math.max(1, Math.min(api.remainingMs(Date.now(), entry.nextAt), 30000)));
    }

    async function run(entry) {
      const api = core();
      const tab = getTabs().find(t => t.id === entry.tabId);
      const check = {
        on: schedules.get(entry.tabId) === entry,
        tabAlive: !!tab,
        webview: !!(tab && tab._webview),
        loading: false,
        skipWhileDaily: prefs.skipWhileDaily !== false,
        queueActive: false,
        queueUnknown: false,
        lastRefreshAt: Math.max(entry.lastRefreshAt, tab?._lastRefreshAt || 0),
        now: Date.now(),
      };
      if (tab && tab._webview) { try { check.loading = !!tab._webview.isLoading(); } catch (_) {} }
      if (check.on && check.tabAlive && check.webview && check.skipWhileDaily) {
        const guestId = guestIdFor(tab);
        if (guestId) {
          try {
            const state = await invoke('daily-queue', 'state', guestId);
            check.queueActive = !!(state?.active || state?.stopping);
          } catch (_) { check.queueUnknown = true; }
        }
      }
      if (schedules.get(entry.tabId) !== entry) return;
      const reason = api ? api.skipReason(check) : null;
      if (reason === 'gone') { dispose(entry.tabId); return; }
      if (reason) {
        entry.last = '跳过：' + ((api && api.SKIP_TEXT[reason]) || reason);
        return;
      }
      const result = await performRefresh(tab);
      if (result === 'card') {
        entry.lastRefreshAt = Date.now();
        entry.last = '已按卡片凭证重进（' + clockText() + '）';
      } else if (result === 'card-cleared') {
        entry.lastRefreshAt = Date.now();
        entry.last = '凭证已清除，已重开入口（' + clockText() + '）';
      } else if (result === 'frame' || result === 'outer') {
        entry.lastRefreshAt = Date.now();
        entry.last = '已普通刷新（无已保存凭证，' + clockText() + '）';
      } else {
        entry.last = ({ busy: '跳过：页面正在恢复或刷新', cancel: '跳过：页面状态已变化' })[result] || '跳过：页面状态已变化';
      }
    }

    function findTab(tabId) {
      const tab = getTabs().find(t => t.id === tabId);
      if (!tab || (!tab._webview && !tab._refreshPending)) throw new Error('请先打开一个游戏标签页');
      return tab;
    }

    function startFor(tabId, minutes) {
      const api = core();
      findTab(tabId);
      const every = api ? api.clampMinutes(minutes) : Number(minutes);
      if (!every) throw new Error('刷新间隔需在 1 到 720 分钟之间');
      dispose(tabId);
      const entry = {
        tabId, mode: 'interval', minutes: every,
        days: prefs.days.slice(), times: prefs.times.slice(),
        nextAt: Date.now() + every * 60000,
        lastRefreshAt: 0, last: '已开启，等待首次刷新', timer: null,
      };
      schedules.set(tabId, entry);
      arm(entry);
      syncButton();
      return true;
    }

    function startClockFor(tabId, spec) {
      const api = core();
      findTab(tabId);
      const days = api ? api.clampDays(spec && spec.days) : [];
      if (!days.length) throw new Error('请至少选择一个星期');
      const list = api ? api.parseTimes(spec && spec.times !== undefined ? spec.times : (spec && spec.time)) : [];
      if (!list.length) throw new Error('请至少添加一个时刻');
      const nextAt = api.nextClockAtList(Date.now(), days, list);
      if (nextAt === null) throw new Error('无法计算下次刷新时刻');
      const times = list.slice();
      dispose(tabId);
      const entry = {
        tabId, mode: 'clock', minutes: prefs.intervalMinutes,
        days, times, time: times[0],
        nextAt, lastRefreshAt: 0,
        last: '已开启，下次 ' + api.describeClock(days, times), timer: null,
      };
      schedules.set(tabId, entry);
      arm(entry);
      syncButton();
      return true;
    }

    function loadPrefs() {
      if (prefsLoaded) return Promise.resolve({ ...prefs, times: prefs.times.slice() });
      return invoke('refresh-schedule', 'get').then(saved => {
        if (saved && typeof saved === 'object') {
          const api = core();
          if (saved.mode) prefs.mode = api ? api.normalizeMode(saved.mode) : 'interval';
          if (saved.intervalMinutes) prefs.intervalMinutes = saved.intervalMinutes;
          if (Array.isArray(saved.days) && saved.days.length) prefs.days = api ? api.clampDays(saved.days) : saved.days.slice();
          const list = api ? api.parseTimes(Array.isArray(saved.times) ? saved.times : (saved.time || [])) : [];
          if (list.length) prefs.times = list;
          prefs.skipWhileDaily = saved.skipWhileDaily !== false;
          prefsLoaded = true;
        }
        return { ...prefs, times: prefs.times.slice() };
      }).catch(() => ({ ...prefs, times: prefs.times.slice() }));
    }

    function savePrefs(patch) {
      Object.assign(prefs, patch);
      invoke('refresh-schedule', 'save', patch).catch(() => {});
    }

    function entryToSnapshot(entry) {
      const api = core();
      const times = (entry.times || prefs.times || []).slice();
      return {
        mode: entry.mode,
        minutes: entry.minutes || prefs.intervalMinutes || 15,
        days: (entry.days || prefs.days || []).slice(),
        times,
        time: times[0] || '06:00',
        nextAt: entry.nextAt || 0,
        remainingMs: api ? api.remainingMs(Date.now(), entry.nextAt) : 0,
        label: entryLabel(entry),
        last: entry.last || '',
      };
    }

    return {
      load: loadPrefs,
      sync: syncButton,
      dispose,
      snapshot() {
        const tab = currentTab();
        const entry = tab ? schedules.get(tab.id) : null;
        const api = core();
        const base = {
          hasTab: !!(tab && (tab._webview || tab._refreshPending)),
          on: !!entry,
          activeCount: schedules.size,
          skipWhileDaily: prefs.skipWhileDaily !== false,
          defaultMode: api ? api.normalizeMode(prefs.mode) : prefs.mode,
          defaultMinutes: prefs.intervalMinutes || 15,
          defaultDays: (prefs.days || []).slice(),
          defaultTimes: (prefs.times || []).slice(),
          defaultTime: (prefs.times || [])[0] || '06:00',
        };
        if (!entry) {
          return {
            ...base, mode: base.defaultMode, minutes: base.defaultMinutes,
            days: base.defaultDays, times: base.defaultTimes, time: base.defaultTime,
            remainingMs: 0, label: '', last: '',
          };
        }
        return { ...base, ...entryToSnapshot(entry) };
      },
      start(minutes) {
        const value = minutes || prefs.intervalMinutes || 15;
        savePrefs({ mode: 'interval', intervalMinutes: value });
        return startFor(getActiveTabId(), value);
      },
      startClock(spec) {
        const api = core();
        const days = api ? api.clampDays(spec && spec.days) : [];
        const list = api ? api.parseTimes(spec && spec.times !== undefined ? spec.times : (spec && spec.time)) : [];
        if (list.length) savePrefs({ mode: 'clock', days, times: list });
        else savePrefs({ mode: 'clock', days });
        return startClockFor(getActiveTabId(), spec);
      },
      stop() { dispose(getActiveTabId()); },
      stopAll() { disposeAll(); },
      setMinutes(minutes) {
        savePrefs({ intervalMinutes: minutes });
        const entry = schedules.get(getActiveTabId());
        if (!entry || entry.mode !== 'interval') return;
        startFor(getActiveTabId(), minutes);
      },
      setClock(spec) {
        const api = core();
        const days = api ? api.clampDays(spec && spec.days) : [];
        const list = api ? api.parseTimes(spec && spec.times !== undefined ? spec.times : (spec && spec.time)) : [];
        if (list.length) savePrefs({ days, times: list });
        else savePrefs({ days });
        const entry = schedules.get(getActiveTabId());
        if (!entry || entry.mode !== 'clock') return;
        startClockFor(getActiveTabId(), spec);
      },
      setMode(mode) {
        const api = core();
        savePrefs({ mode: api ? api.normalizeMode(mode) : mode });
      },
      setSkipWhileDaily(value) { savePrefs({ skipWhileDaily: !!value }); },
    };
  };
})();
