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
    const roleConfigs = Object.create(null);
    let prefsLoaded = false;
    let loadPromise = null;

    const core = () => window.EasyRefreshCore;
    const currentTab = () => {
      const id = getActiveTabId();
      return getTabs().find(t => t.id === id) || null;
    };

    function roleKeyForTab(tab) {
      if (!tab) return '';
      const rawQq = tab._authIdentity?.qq || tab._account?.qq || '';
      const qq = String(rawQq).trim().replace(/^o/i, '').replace(/^0+/, '');
      const zone = String(tab._authIdentity?.zoneId || tab._account?.zoneId || '').trim();
      if (!/^\d{4,12}$/.test(qq) || !/^\d{1,8}$/.test(zone)) return '';
      return qq + ':' + zone;
    }

    function roleConfigForTab(tab) {
      const key = roleKeyForTab(tab);
      return (key && roleConfigs[key]) ? roleConfigs[key] : null;
    }

    function persistRole(tab, patch) {
      const key = roleKeyForTab(tab);
      if (!key) return;
      const prev = roleConfigs[key] || {
        enabled: false,
        mode: prefs.mode,
        minutes: prefs.intervalMinutes,
        days: prefs.days.slice(),
        times: prefs.times.slice(),
        time: prefs.times[0] || '06:00',
      };
      const merged = { ...prev, ...patch };
      if (Array.isArray(merged.times) && merged.times.length) merged.time = merged.times[0];
      roleConfigs[key] = merged;
      invoke('refresh-schedule', 'save-role', { roleKey: key, ...merged }).catch(() => {});
    }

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

    function startFor(tabId, minutes, opts) {
      const api = core();
      const tab = findTab(tabId);
      const every = api ? api.clampMinutes(minutes) : Number(minutes);
      if (!every) throw new Error('刷新间隔需在 1 到 720 分钟之间');
      const silent = !!(opts && opts.silent);
      dispose(tabId);
      const entry = {
        tabId, mode: 'interval', minutes: every,
        days: (opts && Array.isArray(opts.days) && opts.days.length ? opts.days : prefs.days).slice(),
        times: (opts && Array.isArray(opts.times) && opts.times.length ? opts.times : prefs.times).slice(),
        nextAt: Date.now() + every * 60000,
        lastRefreshAt: 0,
        last: (opts && opts.last) || '已开启，等待首次刷新',
        timer: null,
      };
      schedules.set(tabId, entry);
      if (!silent) {
        persistRole(tab, { enabled: true, mode: 'interval', minutes: every, days: entry.days.slice(), times: entry.times.slice() });
      }
      arm(entry);
      syncButton();
      repaint();
      return true;
    }

    function startClockFor(tabId, spec, opts) {
      const api = core();
      const tab = findTab(tabId);
      const days = api ? api.clampDays(spec && spec.days) : [];
      if (!days.length) throw new Error('请至少选择一个星期');
      const list = api ? api.parseTimes(spec && spec.times !== undefined ? spec.times : (spec && spec.time)) : [];
      if (!list.length) throw new Error('请至少添加一个时刻');
      const nextAt = api.nextClockAtList(Date.now(), days, list);
      if (nextAt === null) throw new Error('无法计算下次刷新时刻');
      const times = list.slice();
      const silent = !!(opts && opts.silent);
      dispose(tabId);
      const entry = {
        tabId, mode: 'clock', minutes: (opts && opts.minutes) || prefs.intervalMinutes,
        days, times, time: times[0],
        nextAt, lastRefreshAt: 0,
        last: (opts && opts.last) || ('已开启，下次 ' + api.describeClock(days, times)),
        timer: null,
      };
      schedules.set(tabId, entry);
      if (!silent) {
        persistRole(tab, { enabled: true, mode: 'clock', minutes: entry.minutes, days: days.slice(), times: times.slice() });
      }
      arm(entry);
      syncButton();
      repaint();
      return true;
    }

    function loadPrefs() {
      if (prefsLoaded) return Promise.resolve({ ...prefs, times: prefs.times.slice() });
      if (loadPromise) return loadPromise;
      loadPromise = invoke('refresh-schedule', 'get').then(saved => {
        if (saved && typeof saved === 'object') {
          const api = core();
          if (saved.mode) prefs.mode = api ? api.normalizeMode(saved.mode) : 'interval';
          if (saved.intervalMinutes) prefs.intervalMinutes = saved.intervalMinutes;
          if (Array.isArray(saved.days) && saved.days.length) prefs.days = api ? api.clampDays(saved.days) : saved.days.slice();
          const list = api ? api.parseTimes(Array.isArray(saved.times) ? saved.times : (saved.time || [])) : [];
          if (list.length) prefs.times = list;
          prefs.skipWhileDaily = saved.skipWhileDaily !== false;
          if (saved.roles && typeof saved.roles === 'object') {
            for (const [k, v] of Object.entries(saved.roles)) {
              if (!v || typeof v !== 'object') continue;
              if (!roleConfigs[k]) roleConfigs[k] = { ...v, days: (v.days || []).slice(), times: (v.times || []).slice() };
            }
          }
          prefsLoaded = true;
        }
        return { ...prefs, times: prefs.times.slice() };
      }).catch(() => ({ ...prefs, times: prefs.times.slice() })).finally(() => { loadPromise = null; });
      return loadPromise;
    }

    function restoreTab(tab) {
      if (!tab || schedules.has(tab.id)) return Promise.resolve(false);
      const key = roleKeyForTab(tab);
      if (!key) return Promise.resolve(false);
      return loadPrefs().then(() => {
        const alive = getTabs().find(t => t.id === tab.id);
        if (!alive || (!alive._webview && !alive._refreshPending) || schedules.has(alive.id)) return false;
        const currentKey = roleKeyForTab(alive);
        if (!currentKey) return false;
        const cfg = roleConfigs[currentKey];
        if (!cfg || !cfg.enabled) return false;
        // 避免同角色重复开启多个定时刷新
        for (const existingId of schedules.keys()) {
          const other = getTabs().find(t => t.id === existingId);
          if (other && other.id !== alive.id && roleKeyForTab(other) === currentKey) return false;
        }
        try {
          if (cfg.mode === 'clock') {
            return startClockFor(alive.id, { days: cfg.days, times: cfg.times }, {
              silent: true, minutes: cfg.minutes,
              last: '已自动恢复（' + ((core() && core().describeClock(cfg.days, cfg.times)) || (cfg.times || []).join('、')) + '）'
            });
          }
          return startFor(alive.id, cfg.minutes || prefs.intervalMinutes, {
            silent: true, days: cfg.days, times: cfg.times,
            last: '已自动恢复（每 ' + (cfg.minutes || prefs.intervalMinutes) + ' 分钟）'
          });
        } catch (_) { return false; }
      });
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
      restoreTab,
      snapshot() {
        const tab = currentTab();
        const entry = tab ? schedules.get(tab.id) : null;
        const savedRole = roleConfigForTab(tab);
        const api = core();
        const defMode = savedRole ? (api ? api.normalizeMode(savedRole.mode) : savedRole.mode) : (api ? api.normalizeMode(prefs.mode) : prefs.mode);
        const defMinutes = (savedRole && savedRole.minutes) || prefs.intervalMinutes || 15;
        const defDays = ((savedRole && savedRole.days && savedRole.days.length) ? savedRole.days : (prefs.days || [])).slice();
        const defTimes = ((savedRole && savedRole.times && savedRole.times.length) ? savedRole.times : (prefs.times || [])).slice();
        const base = {
          hasTab: !!(tab && (tab._webview || tab._refreshPending)),
          on: !!entry,
          activeCount: schedules.size,
          skipWhileDaily: prefs.skipWhileDaily !== false,
          defaultMode: defMode,
          defaultMinutes: defMinutes,
          defaultDays: defDays,
          defaultTimes: defTimes,
          defaultTime: defTimes[0] || '06:00',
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
      stop() {
        const tab = currentTab();
        if (tab) persistRole(tab, { enabled: false });
        dispose(getActiveTabId());
      },
      stopAll() {
        for (const k of Object.keys(roleConfigs)) {
          if (roleConfigs[k]) roleConfigs[k] = { ...roleConfigs[k], enabled: false };
        }
        invoke('refresh-schedule', 'stop-all-roles').catch(() => {});
        disposeAll();
      },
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
