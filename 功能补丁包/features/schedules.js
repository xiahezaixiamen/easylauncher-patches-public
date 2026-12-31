'use strict';
const fs = require('fs');
const path = require('path');

module.exports = {
  id: 'schedules',
  name: '定时任务',
  desc: '日常定时、定时刷新与倍速区间定时',
  markerFile: 'src/main/daily-scheduler.js',
  shared: ['notification'],
  files: [
    'src/main/daily-scheduler.js',
    'src/main/refresh-schedule.js',
    'src/main/speed-schedule.js',
    'src/renderer/daily-schedule-panel.js',
    'src/renderer/refresh-schedule-core.js',
    'src/renderer/refresh-schedule-timer.js',
    'src/renderer/refresh-schedule-panel.js',
    'src/renderer/speed-schedule-panel.js',
  ],
  patches(pkgRoot, { replaceOnce, replaceRegexOnce }) {
    const SCHEDULES_CSS = fs.readFileSync(path.join(pkgRoot, 'styles', 'schedules.css'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
    return [
      {
        file: "src/main/application.js",
        hunks: [
        {
          id: "app-sched-imports",
          desc: "引入 DailyScheduler 与 SpeedSchedule",
          check: t => t.includes("require('./daily-scheduler')") && t.includes("require('./speed-schedule')"),
          apply: t => replaceOnce(
          t,
          "const { SpeedControl } = require('./speed');",
          "const { SpeedControl } = require('./speed');\nconst { DailyScheduler } = require('./daily-scheduler');\nconst { SpeedSchedule } = require('./speed-schedule');",
          'app-sched-imports'
        ),
        },
        {
          id: "app-sched-init",
          desc: "在 dailyPlans 声明后初始化共享持久化存储、dailyScheduler 与 refreshSchedule",
          check: t => t.includes('const dailyScheduler = new DailyScheduler(') && t.includes('function ensureDailyPlans()'),
          apply: t => replaceOnce(
          t,
          '  let dailyPlans;',
          [
            '  let dailyPlans;',
            '  function ensureDailyPlans() {',
            '    if (dailyPlans) return dailyPlans;',
            "    try { dailyPlans = new (require('./daily-plans').DailyPlans)(path.join(paths.root, 'daily-plans.json')); return dailyPlans; }",
            "    catch (error) { log('读取日常配置存储失败：' + error.message); return null; }",
            '  }',
            "  const dailyScheduler = new DailyScheduler({ file: path.join(paths.root, 'daily-schedules.json'), getDailyPlans: ensureDailyPlans, log,",
            "    getControllers: () => [...visibilityControllers.values()], isEnabled: () => settings.get('dailyTasks'),",
            "    notify: ({ title, body }) => { try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch (error) { log('桌面通知失败：' + error.message); } } });",
            '  dailyScheduler.start();',
            "  const refreshSchedule = require('./refresh-schedule').createRefreshSchedule(path.join(paths.root, 'refresh-schedules.json'), ensureDailyPlans);",
          ].join('\n'),
          'app-sched-init'
        ),
        },
        {
          id: "app-sched-speed-var",
          desc: "声明 speedSchedule 变量",
          hint: "let launcher = null",
          check: t => t.includes('let speedSchedule = null;'),
          apply: t => replaceRegexOnce(
          t,
          /^(  let launcher = null[^\n]*;)$/m,
          (_m, line) => line + '\n  let speedSchedule = null;',
          'app-sched-speed-var'
        ),
        },
        {
          id: "app-sched-speed-apply",
          desc: "定义 applyScheduledSpeed 与 scheduledGuests",
          check: t => t.includes('async function applyScheduledSpeed(rate)'),
          apply: t => replaceOnce(
          t,
          '  function speedGuest(event,id) {',
          [
            '  // 被定时设置过倍率的标签；区间结束时只还原这些标签，不动用户自己调过的其他标签。',
            '  const scheduledGuests = new Set();',
            '  async function applyScheduledSpeed(rate) {',
            "    if (!speed) throw new Error('变速组件尚未就绪');",
            "    if (speed.mode === 'global') {",
            '      await speed.set(rate);',
            '      if (rate === 1) scheduledGuests.clear();',
            '      sendSpeeds();',
            '      return true;',
            '    }',
            "    let ok = true, firstError = '';",
            '    for (const win of games) {',
            '      if (win.isDestroyed()) continue;',
            '      for (const guest of guests.get(win) || []) {',
            '        if (guest.isDestroyed()) continue;',
            '        if (rate === 1 && !scheduledGuests.has(guest.id)) continue;',
            '        try {',
            '          if (rate === 1) { await speed.set(1, guest.id); scheduledGuests.delete(guest.id); }',
            '          else { await speed.set(rate, guest.id); scheduledGuests.add(guest.id); }',
            '        } catch (error) {',
            '          ok = false; if (!firstError) firstError = (error && error.message) || String(error);',
            '          if (rate !== 1) scheduledGuests.add(guest.id);',
            '        }',
            '      }',
            '    }',
            '    sendSpeeds();',
            "    if (!ok) throw new Error(firstError || '部分标签倍速设置失败');",
            '    return true;',
            '  }',
            '  function speedGuest(event,id) {',
          ].join('\n'),
          'app-sched-speed-apply'
        ),
        },
        {
          id: "app-sched-nudge-win",
          desc: "新建游戏窗口时触发 speedSchedule.nudge()",
          check: t => t.includes('games.add(win); guests.set(win, new Set());\n    if (speedSchedule) speedSchedule.nudge();'),
          apply: t => replaceOnce(
          t,
          '    games.add(win); guests.set(win, new Set());',
          '    games.add(win); guests.set(win, new Set());\n    if (speedSchedule) speedSchedule.nudge();',
          'app-sched-nudge-win'
        ),
        },
        {
          id: "app-sched-nudge-guest",
          desc: "单标签模式下新 webview 挂载与 dom-ready 时触发 speedSchedule.nudge()",
          check: t => t.includes('const nudgeSpeedSchedule ='),
          apply: t => replaceOnce(
          t,
          '      speed.track(guest);',
          [
            '      speed.track(guest);',
            "      if (speedSchedule && speed && speed.mode === 'tab') {",
            '        const nudgeSpeedSchedule = () => { try { speedSchedule.nudge(); } catch (_) {} };',
            '        nudgeSpeedSchedule();',
            "        guest.on('dom-ready', nudgeSpeedSchedule);",
            '      }',
          ].join('\n'),
          'app-sched-nudge-guest'
        ),
        },
        {
          id: "app-sched-nudge-closed",
          desc: "关闭最后一个游戏窗口后触发 speedSchedule.nudge()",
          check: t => t.includes("speed.reset().catch(() => log('还原变速失败'));\n        if (speedSchedule) speedSchedule.nudge();"),
          apply: t => replaceOnce(
          t,
          "        speed.reset().catch(() => log('还原变速失败'));",
          "        speed.reset().catch(() => log('还原变速失败'));\n        if (speedSchedule) speedSchedule.nudge();",
          'app-sched-nudge-closed'
        ),
        },
        {
          id: "app-sched-nudge-mode",
          desc: "切换 speedMode 时触发 speedSchedule.nudge()",
          check: t => t.includes('sendSpeeds();if(speedSchedule)speedSchedule.nudge();return settings.all();'),
          apply: t => replaceOnce(
          t,
          '        sendSpeeds();return settings.all();',
          '        sendSpeeds();if(speedSchedule)speedSchedule.nudge();return settings.all();',
          'app-sched-nudge-mode'
        ),
        },
        {
          id: "app-sched-ipc",
          desc: "注册 speed-schedule、refresh-schedule、daily-schedule IPC 处理器",
          check: t => t.includes("handle('daily-schedule', async") && t.includes("action === 'wait-release'") && t.includes("action === 'save-role'"),
          apply: t => {
            const anchors = [
              /^    handle\('clear-video-cache',[^\n]*$/m,
              /^    handle\('clear-cache',[^\n]*$/m,
              /^    handle\('launcher-state',[^\n]*$/m,
            ];
            const anchor = anchors.find(re => re.test(t));
            if (!anchor) throw new Error('[app-sched-ipc] 未找到可用的 IPC 注册锚点');
            return replaceRegexOnce(
              t,
              anchor,
              m => [
            "    handle('speed-schedule', async (event, action, payload) => {",
            '      const win = BrowserWindow.fromWebContents(event.sender);',
            "      if (!games.has(win)) throw new Error('不支持的操作');",
            "      if (!speedSchedule) throw new Error('倍速定时尚未就绪');",
            "      if (action === 'get') return speedSchedule.describe();",
            "      if (action === 'save') return speedSchedule.save(payload || {});",
            "      throw new Error('不支持的操作');",
            '    });',
            "    handle('refresh-schedule', async (event, action, payload) => {",
            '      const win = BrowserWindow.fromWebContents(event.sender);',
            "      if (!games.has(win)) throw new Error('不支持的操作');",
            "      if (action === 'get') return refreshSchedule.read();",
            "      if (action === 'save') return refreshSchedule.save(payload || {});",
            "      if (action === 'save-role') return refreshSchedule.saveRole(payload && payload.roleKey, payload || {});",
            "      if (action === 'stop-all-roles') return refreshSchedule.stopAllRoles();",
            "      if (action === 'wait-release') {",
            '        const guestId = Number(payload && payload.guestId);',
            '        if (!Number.isInteger(guestId) || guestId <= 0) return true;',
            '        const live = [...(guests.get(win) || [])].find(g => g.id === guestId && !g.isDestroyed());',
            '        if (!live) return true;',
            '        return await new Promise(resolve => {',
            '          let settled = false;',
            '          const done = () => {',
            '            if (settled) return;',
            '            settled = true;',
            '            clearTimeout(timer);',
            '            setImmediate(() => resolve(true));',
            '          };',
            '          const timer = setTimeout(done, 2000);',
            "          live.once('destroyed', done);",
            '          if (live.isDestroyed()) done();',
            '        });',
            '      }',
            "      throw new Error('不支持的操作');",
            '    });',
            "    handle('daily-schedule', async (event, action, guestId, payload) => {",
            '      const win = BrowserWindow.fromWebContents(event.sender);',
            "      if (!games.has(win)) throw new Error('不支持的操作');",
            "      if (!['list','page','save','remove','runNow','setPage'].includes(action)) throw new Error('不支持的操作');",
            "      if (!['list','page'].includes(action) && !settings.get('dailyTasks')) throw new Error('自动日常未开启');",
            '      const guest = [...(guests.get(win) || [])].find(item => item.id === guestId && !item.isDestroyed());',
            '      const controller = guest && visibilityControllers.get(guest);',
            '      if (controller?.dailyProfileReady) await controller.dailyProfileReady;',
            '      const queue = controller?.dailyQueue;',
            '      const authenticated = !!controller && !guest.isDestroyed() && controller.hasAuthenticatedPlayer();',
            "      const profileKey = authenticated ? queue?.profile?.key || '' : '';",
            "      if (action === 'page') return dailyScheduler.page(profileKey);",
            "      if (action === 'list') {",
            '        const state = profileKey ? queue.state() : null;',
            '        return { ...dailyScheduler.list(profileKey), currentProfileKey: profileKey,',
            '          configurations: (state && state.configurations) || [], activeConfigurationId: (state && state.configurationId) || null, authenticated };',
            '      }',
            "      if (!profileKey) throw Error('请先进入角色');",
            "      if (payload?.expectedKey !== profileKey) throw Error('角色已切换，请重新打开定时面板');",
            "      if (action === 'save') {",
            '        const config = queue.state().configurations.find(c => c.id === payload.configurationId);',
            "        if (!config) throw Error('日常配置已删除，请重新选择');",
            '        dailyScheduler.save(profileKey, { ...payload, configurationName: config.name });',
            "      } else if (action === 'remove') dailyScheduler.remove(profileKey, payload.id);",
            "      else if (action === 'runNow') await dailyScheduler.runNow(profileKey, payload.id, controller);",
            '      else dailyScheduler.setPage(profileKey, payload.enabled);',
            '      await dailyScheduler.writeChain;',
            '      if (dailyScheduler.lastError) throw Error(dailyScheduler.lastError);',
            "      if (!win.isDestroyed()) win.webContents.send('daily-schedule-changed');",
            '    });',
            m,
              ].join('\n'),
              'app-sched-ipc'
            );
          },
        },
        {
          id: "app-sched-quit",
          desc: "退出前停止 dailyScheduler 与 speedSchedule",
          check: t => t.includes('dailyScheduler.stop();') && t.includes('if(speedSchedule)speedSchedule.stop();'),
          apply: t => replaceOnce(
          t,
          '    audioVolume.stop();\n    if(scheduler)scheduler.stop();',
          '    dailyScheduler.stop();\n    audioVolume.stop();\n    if(speedSchedule)speedSchedule.stop();if(scheduler)scheduler.stop();',
          'app-sched-quit'
        ),
        },
        {
          id: "app-sched-speed-start",
          desc: "在 speed 初始化后创建并启动 speedSchedule",
          check: t => t.includes('speedSchedule = new SpeedSchedule(') && t.includes('getDailyPlans: ensureDailyPlans'),
          apply: t => replaceOnce(
          t,
          "    speed.mode=settings.get('speedMode');speed.onUpdate=sendSpeeds;",
          [
            "    speed.mode=settings.get('speedMode');speed.onUpdate=sendSpeeds;",
            "    speedSchedule = new SpeedSchedule({ file: path.join(paths.root, 'speed-schedules.json'), getDailyPlans: ensureDailyPlans, log, apply: applyScheduledSpeed });",
            '    speedSchedule.start();',
          ].join('\n'),
          'app-sched-speed-start'
        ),
        }
        ],
      },
      {
        file: "src/preload/bridge.js",
        hunks: [
        {
          id: "bridge-sched-invoke",
          desc: "在 preload 白名单允许 invoke 3 个定时通道",
          check: t => t.includes("invoke.add('daily-schedule');") && t.includes("invoke.add('refresh-schedule');") && t.includes("invoke.add('speed-schedule');"),
          apply: t => replaceOnce(
          t,
          "invoke.add('daily-queue');",
          "invoke.add('daily-queue');\ninvoke.add('daily-schedule');\ninvoke.add('refresh-schedule');\ninvoke.add('speed-schedule');",
          'bridge-sched-invoke'
        ),
        },
        {
          id: "bridge-sched-receive",
          desc: "在 preload 白名单允许接收 daily-schedule-changed",
          check: t => t.includes("receive.add('daily-schedule-changed');"),
          apply: t => replaceOnce(
          t,
          "receive.add('daily-tasks-enabled');",
          "receive.add('daily-tasks-enabled');\nreceive.add('daily-schedule-changed');",
          'bridge-sched-receive'
        ),
        }
        ],
      },
      {
        file: "src/renderer/game.html",
        hunks: [
        {
          id: "html-btn-daily-sched",
          desc: "在自动日常按钮旁添加 #btn-daily-schedule 按钮",
          check: t => t.includes('id="btn-daily-schedule"'),
          apply: t => replaceRegexOnce(
          t,
          /([ \t]*<button[^>]*id="btn-daily"[^\r\n]*<\/button>)/,
          '$1\n      <button type="button" class="tbtn toolbar-action" id="btn-daily-schedule" hidden title="本页日常定时" aria-label="本页日常定时" aria-haspopup="dialog"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 20H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v4M7 2v4m9-4v4M3 9h17"/><circle cx="17" cy="17" r="5"/><path d="M17 14.5V17l1.7 1"/></svg></button>',
          'html-btn-daily-sched'
        ),
        },
        {
          id: "html-btn-refresh-timer",
          desc: "在刷新按钮旁添加 #btn-refresh-timer 按钮",
          check: t => t.includes('id="btn-refresh-timer"'),
          apply: t => replaceRegexOnce(
          t,
          /([ \t]*<button[^>]*id="btn-refresh"[^\r\n]*<\/button>)/,
          '$1\n      <button type="button" class="tbtn toolbar-action" id="btn-refresh-timer" title="定时刷新" aria-label="定时刷新" aria-haspopup="dialog" aria-pressed="false" disabled><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.6V12l3.1 1.9"/></svg></button>',
          'html-btn-refresh-timer'
        ),
        },
        {
          id: "html-sched-scripts",
          desc: "在 game.js 之前引入定时模块脚本",
          check: t => t.includes('<script src="daily-schedule-panel.js"></script>') && t.includes('<script src="speed-schedule-panel.js"></script>'),
          apply: t => replaceOnce(
          t,
          '  <script src="game.js"></script>',
          [
            '  <script src="daily-schedule-panel.js"></script>',
            '  <script src="refresh-schedule-core.js"></script>',
            '  <script src="refresh-schedule-timer.js"></script>',
            '  <script src="refresh-schedule-panel.js"></script>',
            '  <script src="speed-schedule-panel.js"></script>',
            '  <script src="game.js"></script>',
          ].join('\n'),
          'html-sched-scripts'
        ),
        }
        ],
      },
      {
        file: "src/renderer/game.js",
        hunks: [
        {
          id: "gamejs-sched-refs",
          desc: "获取 btnRefreshTimer、btnDailySchedule 引用并声明 scheduleVersion",
          check: t => t.includes("document.getElementById('btn-refresh-timer')") && t.includes("document.getElementById('btn-daily-schedule')"),
          apply: t => {
          let out = replaceOnce(
            t,
            "    const btnRefresh = document.getElementById('btn-refresh');",
            "    const btnRefresh = document.getElementById('btn-refresh');\n    const btnRefreshTimer = document.getElementById('btn-refresh-timer');",
            'gamejs-sched-refs-refresh'
          );
          return replaceOnce(
            out,
            "    const btnDaily = document.getElementById('btn-daily');",
            "    const btnDaily = document.getElementById('btn-daily');\n    const btnDailySchedule = document.getElementById('btn-daily-schedule');\n    let scheduleVersion = 0;",
            'gamejs-sched-refs-daily'
          );
        },
        },
        {
          id: "gamejs-sched-daily-enabled",
          desc: "自动日常开关变化时同步关闭/刷新日常定时",
          check: t => t.includes('window.EasyDailySchedulePanel?.close(); window.EasyDailyPanel.close();'),
          apply: t => replaceOnce(
          t,
          '      if (!dailyEnabled) window.EasyDailyPanel.close();\n    }',
          '      if (!dailyEnabled) { window.EasyDailySchedulePanel?.close(); window.EasyDailyPanel.close(); }\n      refreshDailySchedule();\n    }',
          'gamejs-sched-daily-enabled'
        ),
        },
        {
          id: "gamejs-sched-daily-wire",
          desc: "定义 refreshDailySchedule 并绑定 #btn-daily-schedule 与 IPC 事件",
          check: t => t.includes('async function refreshDailySchedule()'),
          apply: t => replaceOnce(
          t,
          '      window.EasyDailyPanel.open({guestId:activeGuestId(),invoke:(...args)=>ipcRenderer.invoke(...args),restoreFocus:btnDaily});\n    });',
          [
            '      window.EasyDailyPanel.open({guestId:activeGuestId(),invoke:(...args)=>ipcRenderer.invoke(...args),restoreFocus:btnDaily});',
            '    });',
            '    async function refreshDailySchedule() {',
            '      const version = ++scheduleVersion;',
            '      const id = activeGuestId(), button = btnDailySchedule;',
            '      if (!id || !dailyEnabled) { button.hidden = true; return; }',
            '      try {',
            "        const info = await window.easyIPC.invoke('daily-schedule', 'page', id);",
            '        if (version !== scheduleVersion || id !== activeGuestId() || !dailyEnabled) return;',
            '        button.hidden = !info.profileKey;',
            "        button.classList.toggle('active', info.enabled && info.count > 0);",
            "        button.title = '本页日常定时 · ' + (!info.enabled ? '已暂停' : info.count ? info.count + ' 条已启用' : '暂无启用的计划');",
            "        button.setAttribute('aria-label', button.title);",
            '      } catch (_) {',
            '        if (version === scheduleVersion) button.hidden = true;',
            '      }',
            '    }',
            "    btnDailySchedule.addEventListener('click', () => {",
            '      closeMoreMenu(); closeSpeedMenu(); window.EasyRefreshPanel?.close(); window.EasySpeedSchedulePanel?.close();',
            '      window.EasyDailySchedulePanel.open({guestId:activeGuestId(),invoke:(...args)=>window.easyIPC.invoke(...args),onClose:()=>btnDailySchedule.focus()});',
            '    });',
            "    window.easyIPC.on('daily-schedule-changed', refreshDailySchedule);",
          ].join('\n'),
          'gamejs-sched-daily-wire'
        ),
        },
        {
          id: "gamejs-sched-sync",
          desc: "syncSpeedDisplay 中同步定时刷新按钮与日常定时状态",
          check: t => t.includes('window.EasyRefreshTimer?.sync();\n      refreshDailySchedule();'),
          apply: t => replaceOnce(
          t,
          '      btnRefresh.disabled = !tabs.some(tab => tab.id === activeTabId && tab._webview);',
          '      btnRefresh.disabled = !tabs.some(tab => tab.id === activeTabId && tab._webview);\n      window.EasyRefreshTimer?.sync();\n      refreshDailySchedule();',
          'gamejs-sched-sync'
        ),
        },
        {
          id: "gamejs-sched-manual-refresh",
          desc: "手动刷新时记录 _lastRefreshAt 供 5 秒保护窗口使用",
          check: t => t.includes('tab._manualRefresh = true;\n        tab._lastRefreshAt = Date.now();'),
          apply: t => replaceOnce(
          t,
          '        tab._manualRefresh = true;',
          '        tab._manualRefresh = true;\n        tab._lastRefreshAt = Date.now();',
          'gamejs-sched-manual-refresh'
        ),
        },
        {
          id: "gamejs-sched-webview",
          desc: "webview 挂载后同步定时刷新按钮并按角色自动恢复定时刷新",
          check: t => t.includes('window.EasyRefreshTimer?.restoreTab(tab);'),
          apply: t => replaceOnce(
          t,
          '      if (tab.id === activeTabId) btnRefresh.disabled = false;',
          '      if (tab.id === activeTabId) btnRefresh.disabled = false;\n      if (tab.id === activeTabId) window.EasyRefreshTimer?.sync();\n      window.EasyRefreshTimer?.restoreTab(tab);',
          'gamejs-sched-webview'
        ),
        },
        {
          id: "gamejs-sched-remove-tab",
          desc: "关闭标签时清理定时刷新，最后一个标签关闭时关闭弹窗",
          check: t => t.includes('window.EasyRefreshTimer?.dispose(tabId);'),
          apply: t => {
          let out = replaceOnce(
            t,
            '      clearTimeout(tab._manualRefreshTimer);\n      clearTimeout(tab._loadTimer);\n      clearTimeout(tab._viewportLoadTimer);',
            '      clearTimeout(tab._manualRefreshTimer);\n      clearTimeout(tab._loadTimer);\n      clearTimeout(tab._viewportLoadTimer);\n      window.EasyRefreshTimer?.dispose(tabId);',
            'gamejs-sched-remove-dispose'
          );
          return replaceOnce(
            out,
            '      if (tabs.length === 0) {\n        activeTabId = null;',
            '      if (tabs.length === 0) {\n        window.EasyRefreshPanel?.close();\n        window.EasyDailySchedulePanel?.close();\n        activeTabId = null;',
            'gamejs-sched-remove-close'
          );
        },
        },
        {
          id: "gamejs-sched-switch-tab",
          desc: "切换标签时关闭定时刷新与日常定时弹窗",
          check: t => t.includes('window.EasyRefreshPanel?.close();\n      window.EasyDailySchedulePanel?.close();\n      activeTabId = tabId;'),
          apply: t => replaceOnce(
          t,
          '      const nextTab = tabs.find(t => t.id === tabId);\n\n      activeTabId = tabId;',
          '      const nextTab = tabs.find(t => t.id === tabId);\n\n      window.EasyRefreshPanel?.close();\n      window.EasyDailySchedulePanel?.close();\n      activeTabId = tabId;',
          'gamejs-sched-switch-tab'
        ),
        },
        {
          id: "gamejs-sched-speed-menu",
          desc: "在倍速下拉菜单底部添加「区间定时…」入口",
          check: t => t.includes('window.EasySpeedSchedulePanel?.open('),
          apply: t => replaceOnce(
          t,
          '        button.onclick = () => { window.gameAPI.setSpeed(rate); closeSpeedMenu(true); }; speedMenu.append(button);\n      });',
          [
            '        button.onclick = () => { window.gameAPI.setSpeed(rate); closeSpeedMenu(true); }; speedMenu.append(button);',
            '      });',
            "      const sep = document.createElement('div'); sep.className = 'mi-sep'; speedMenu.append(sep);",
            "      const scheduleButton = document.createElement('button'); scheduleButton.type = 'button'; scheduleButton.className = 'speed-option speed-schedule-open';",
            "      scheduleButton.setAttribute('role', 'menuitem'); scheduleButton.textContent = '区间定时…';",
            "      scheduleButton.title = '按星期与时间段自动切换倍速';",
            '      scheduleButton.onclick = () => {',
            '        closeSpeedMenu();',
            '        window.EasySpeedSchedulePanel?.open({ invoke: (...args) => window.easyIPC.invoke(...args), onClose: () => speedSelect.focus() });',
            '      };',
            '      speedMenu.append(scheduleButton);',
          ].join('\n'),
          'gamejs-sched-speed-menu'
        ),
        },
        {
          id: "gamejs-sched-refresh-wire",
          desc: "初始化 window.EasyRefreshTimer（支持复用卡片凭证重进）并绑定 #btn-refresh-timer 点击",
          check: t => t.includes('window.EasyRefreshTimer = window.createEasyRefreshTimer(') && t.includes('async function relaunchTabByCard(tab)'),
          apply: t => replaceOnce(
          t,
          "    btnRefresh.addEventListener('click', () => window.gameAPI.refreshPage());",
          [
            '    async function relaunchTabByCard(tab) {',
            '      if (!tab || tabs.indexOf(tab) < 0) return \'cancel\';',
            "      const normQQ = v => String(v || '').trim().replace(/^o/i, '').replace(/^0+/, '');",
            '      let card = null;',
            '      if (tab._account && !tab._account.targetZone && tab._account.id) {',
            '        card = accounts.find(a => a.id === tab._account.id) || null;',
            '      }',
            '      if (!card) {',
            '        const qq = normQQ(tab._authIdentity?.qq || tab._account?.qq);',
            "        const zone = String(tab._authIdentity?.zoneId || tab._account?.zoneId || '').trim();",
            '        if (qq && zone) card = accounts.find(a => normQQ(a.qq) === qq && String(a.zoneId) === zone) || null;',
            '      }',
            "      if (!card || !card.loginSaved || !/^\\d{5,12}$/.test(normQQ(card.qq)) || !/^\\d{1,8}$/.test(String(card.zoneId || ''))) {",
            "        return 'fallback';",
            '      }',
            '      const oldWebview = tab._webview;',
            '      const oldGuestId = oldWebview ? guestIdFor(tab) : null;',
            '      clearTimeout(tab._pluginRetryTimer);',
            '      clearTimeout(tab._loadTimer);',
            '      clearTimeout(tab._viewportLoadTimer);',
            '      if (tab._injectTimer) { clearInterval(tab._injectTimer); tab._injectTimer = null; }',
            '      if (oldWebview) {',
            '        shopPanel.forget(oldGuestId);',
            '        try { oldWebview.stop(); } catch (_) {}',
            '        try { oldWebview.removeAllListeners(); } catch (_) {}',
            "        try { oldWebview.src = 'about:blank'; } catch (_) {}",
            '        if (oldWebview.parentNode) oldWebview.parentNode.removeChild(oldWebview);',
            '        tab._webview = null;',
            '        if (tab.id === activeTabId) btnRefresh.disabled = true;',
            '      }',
            '      tab._authenticated = false;',
            '      tab._appliedZoom = null;',
            '      if (oldGuestId) {',
            "        try { await window.easyIPC.invoke('refresh-schedule', 'wait-release', { guestId: oldGuestId }); }",
            '        catch (_) { await new Promise(r => setTimeout(r, 250)); }',
            '      }',
            "      if (tabs.indexOf(tab) < 0) return 'cancel';",
            '      const fresh = accounts.find(a => a.id === card.id) || card;',
            '      if (!fresh || !fresh.loginSaved) {',
            '        tab._account = null;',
            '        tab._pendingAccount = null;',
            '        await createWebview(tab);',
            "        return 'card-cleared';",
            '      }',
            '      const nextAccount = { ...fresh };',
            '      tab._account = nextAccount;',
            '      tab._pendingAccount = nextAccount;',
            '      tab._partition = computePartition(tab, nextAccount);',
            '      await createWebview(tab);',
            "      if (tabs.indexOf(tab) < 0) return 'cancel';",
            "      return 'card';",
            '    }',
            '    window.EasyRefreshTimer = window.createEasyRefreshTimer({',
            '      getTabs: () => tabs,',
            '      getActiveTabId: () => activeTabId,',
            '      button: btnRefreshTimer,',
            '      guestIdFor,',
            '      watchGameLoad,',
            '      relaunchByCard: relaunchTabByCard,',
            '      invoke: (...args) => window.easyIPC.invoke(...args),',
            '    });',
            "    btnRefresh.addEventListener('click', () => window.gameAPI.refreshPage());",
            "    btnRefreshTimer.addEventListener('click', () => {",
            '      closeMoreMenu(); closeSpeedMenu(); window.EasySpeedSchedulePanel?.close();',
            '      window.EasyRefreshPanel.open();',
            '    });',
          ].join('\n'),
          'gamejs-sched-refresh-wire'
        ),
        },
        {
          id: "gamejs-sched-auth",
          desc: "角色登录后记录认证身份、自动恢复定时刷新并刷新日常定时按钮",
          check: t => t.includes('if (guestId === activeGuestId()) { refreshMapPlayers(); refreshDailySchedule(); }') && t.includes('tab._authIdentity =') && t.includes('window.EasyRefreshTimer?.restoreTab(tab);'),
          apply: t => {
            let out = replaceOnce(
              t,
              '      tab._authenticated = true;',
              '      tab._authenticated = true;\n      if (identity && identity.qq && identity.zoneId) { tab._authIdentity = { qq: String(identity.qq), zoneId: String(identity.zoneId) }; window.EasyRefreshTimer?.restoreTab(tab); }',
              'gamejs-sched-auth-identity'
            );
            return replaceOnce(
              out,
              '      if (guestId === activeGuestId()) refreshMapPlayers();',
              '      if (guestId === activeGuestId()) { refreshMapPlayers(); refreshDailySchedule(); }',
              'gamejs-sched-auth'
            );
          },
        },
        {
          id: "gamejs-sched-escape",
          desc: "Escape 快捷键优先关闭定时刷新/倍速定时/日常定时面板",
          check: t => t.includes('if (window.EasyRefreshPanel?.isOpen()) { window.EasyRefreshPanel.close(); return; }'),
          apply: t => replaceOnce(
          t,
          "        if (speedMenu.classList.contains('open')) { closeSpeedMenu(true); return; }",
          [
            '        if (window.EasyRefreshPanel?.isOpen()) { window.EasyRefreshPanel.close(); return; }',
            '        if (window.EasySpeedSchedulePanel?.isOpen()) { window.EasySpeedSchedulePanel.close(); return; }',
            '        if (window.EasyDailySchedulePanel?.isOpen()) { window.EasyDailySchedulePanel.close(); return; }',
            "        if (speedMenu.classList.contains('open')) { closeSpeedMenu(true); return; }",
          ].join('\n'),
          'gamejs-sched-escape'
        ),
        }
        ],
      },
      {
        file: "src/renderer/daily-panel.js",
        hunks: [
        {
          id: "dp-sched-header",
          desc: "在自动日常弹窗标题栏添加「定时执行」按钮",
          check: t => t.includes('class="daily-schedule-open"'),
          apply: t => replaceOnce(
          t,
          '   <header class="daily-header"><h2 id="dailyTitle">自动日常</h2><button type="button" class="daily-close" aria-label="关闭自动日常">×</button></header>',
          '   <header class="daily-header"><h2 id="dailyTitle">自动日常</h2><div class="schedule-heading-actions"><button type="button" class="daily-schedule-open" title="按星期和时间启动日常配置" aria-haspopup="dialog"><svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>定时执行</button><button type="button" class="daily-close" aria-label="关闭自动日常">×</button></div></header>',
          'dp-sched-header'
        ),
        },
        {
          id: "dp-sched-close",
          desc: "关闭自动日常弹窗时同步关闭日常定时弹窗",
          check: t => t.includes('window.EasyDailySchedulePanel?.close();overlay.remove();'),
          apply: t => replaceOnce(
          t,
          '   if(closed)return;closed=true;request++;clearTimeout(timer);overlay.remove();',
          '   if(closed)return;closed=true;request++;clearTimeout(timer);window.EasyDailySchedulePanel?.close();overlay.remove();',
          'dp-sched-close'
        ),
        },
        {
          id: "dp-sched-wire",
          desc: "绑定「定时执行」按钮点击与 Escape 关闭优先顺序",
          check: t => t.includes("const scheduleBtn=query('.daily-schedule-open');"),
          apply: t => {
          let out = replaceOnce(
            t,
            "  query('.daily-close').onclick=close;",
            "  const scheduleBtn=query('.daily-schedule-open');if(scheduleBtn)scheduleBtn.onclick=()=>window.EasyDailySchedulePanel.open({guestId,invoke,onClose:()=>scheduleBtn.focus()});\n  query('.daily-close').onclick=close;",
            'dp-sched-wire-btn'
          );
          return replaceOnce(
            out,
            "   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(info)info.querySelector('button').click();else close();return;}",
            "   if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(window.EasyDailySchedulePanel?.isOpen()){window.EasyDailySchedulePanel.close();return;}if(info)info.querySelector('button').click();else close();return;}",
            'dp-sched-wire-esc'
          );
        },
        }
        ],
      },
      {
        file: "src/renderer/game.css",
        hunks: [
        {
          id: "css-schedules",
          desc: "注入定时面板与按钮样式（来源于 carnival-addon/styles/schedules.css）",
          check: t => t.includes('.daily-info-overlay.sd-overlay'),
          apply: t => replaceOnce(
          t,
          '    #btn-mute .speaker-cross { display:none; }',
          `${SCHEDULES_CSS}\n    #btn-mute .speaker-cross { display:none; }`,
          'css-schedules'
        ),
        }
        ],
      }
    ];
  },
};
