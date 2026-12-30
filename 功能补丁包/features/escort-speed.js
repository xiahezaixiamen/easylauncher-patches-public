'use strict';

module.exports = {
  id: 'escort-speed',
  name: '押镖倍速',
  desc: '押镖时按配置自动切换倍速，进入打劫恢复 1x，结束后还原',
  markerFile: 'src/main/escort-speed.js',
  shared: [],
  files: [
    'src/main/escort-speed.js',
  ],
  patches(_pkgRoot, { replaceOnce, replaceRegexOnce }) {
    return [
      {
        file: 'src/shared/daily-tasks.js',
        hunks: [
          {
            id: 'dt-escort-speed-default',
            desc: '在押镖默认配置中新增 escortSpeed: 0（默认跟随全局）',
            hint: "type:'escort'",
            check: t => /\{type:'escort',label:'押镖',defaults:\{[^}]*escortSpeed:0/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort',label:'押镖',defaults:\{[^}]*)(\})/,
              (_m, head, tail) => head + ',escortSpeed:0' + tail,
              'dt-escort-speed-default'
            ),
          },
          {
            id: 'dt-escort-speed-field',
            desc: '在押镖配置项中新增「押镖倍速」下拉选项（跟随全局 / 1x / 2x / 4x / 6x / 10x）',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?key:'escortSpeed'/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?fields:\[[^\n]*?)(\],description:)/,
              (_m, head, tail) => head + ",{key:'escortSpeed',label:'押镖倍速',choices:[{value:0,label:'跟随全局'},{value:1,label:'1x'},{value:2,label:'2x'},{value:4,label:'4x'},{value:6,label:'6x'},{value:10,label:'10x'}]}" + tail,
              'dt-escort-speed-field'
            ),
          },
          {
            id: 'dt-escort-speed-desc',
            desc: '在押镖任务说明末尾追加「押镖倍速」说明',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?可单独设置押镖倍速/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?description:'(?:\\.|[^'\\])*)(')/,
              (_m, head, quote) => head + '\\n\\n可单独设置押镖倍速（默认跟随全局）。开始押镖时自动切换，进入打劫小号阶段前恢复 1x，押镖结束或停止后恢复原倍速。' + quote,
              'dt-escort-speed-desc'
            ),
          },
        ],
      },
      {
        file: 'src/main/escort.js',
        hunks: [
          {
            id: 'escort-speed-import',
            desc: '引入 EscortSpeedSession 与 ALLOWED_ESCORT_SPEEDS',
            hint: "require('./ninja-quiz')",
            check: t => t.includes("require('./escort-speed')"),
            apply: t => replaceOnce(
              t,
              "const { NinjaQuiz } = require('./ninja-quiz');",
              "const { NinjaQuiz } = require('./ninja-quiz');\nconst { ALLOWED_ESCORT_SPEEDS, EscortSpeedSession } = require('./escort-speed');",
              'escort-speed-import'
            ),
          },
          {
            id: 'escort-speed-validate',
            desc: '校验 options.escortSpeed 参数并在启动时初始化倍速会话',
            hint: 'this.formationReady = options.formation === 0;',
            check: t => t.includes('ALLOWED_ESCORT_SPEEDS.includes(options.escortSpeed)') && t.includes('this.escortSpeedSession ='),
            apply: t => {
              let next = replaceOnce(
                t,
                "    if (this.stopCount) throw Error('押镖正在停止，请稍后重试');",
                [
                  "    if (options.escortSpeed !== undefined && !ALLOWED_ESCORT_SPEEDS.includes(options.escortSpeed)) throw Error('押镖倍速配置无效');",
                  "    if (this.stopCount) throw Error('押镖正在停止，请稍后重试');",
                ].join('\n'),
                'escort-speed-validate'
              );
              next = replaceOnce(
                next,
                '    this.formationReady = options.formation === 0;',
                [
                  '    this.formationReady = options.formation === 0;',
                  '    this.escortSpeedSession = this.speedContext ? new EscortSpeedSession(this.speedContext, { rate: options.singleRun ? 0 : (options.escortSpeed ?? 0), log: this.log }) : null;',
                ].join('\n'),
                'escort-speed-session-init'
              );
              return next;
            },
          },
          {
            id: 'escort-speed-hooks',
            desc: '在真正押镖时应用倍速，进入打劫前恢复 1x，并在停止/结束后还原倍速',
            hint: 'finish(state, epoch)',
            check: t => t.includes('async ensureEscortSpeed(epoch)') && t.includes('this.escortSpeedSession.restore()'),
            apply: t => {
              let next = replaceOnce(
                t,
                '  finish(state, epoch) {',
                [
                  '  async ensureEscortSpeed(epoch) {',
                  '    if (!this.escortSpeedSession || !this.active || epoch !== this.epoch) return;',
                  '    await this.escortSpeedSession.apply();',
                  '  }',
                  '',
                  '  async onEnterRobAlt() {',
                  '    if (!this.escortSpeedSession) return;',
                  '    await this.escortSpeedSession.enterRob();',
                  '  }',
                  '',
                  '  async ensureRobAltSpeed1x() {',
                  '    if (!this.speedContext?.coordinator) return;',
                  '    const res = await this.speedContext.coordinator.ensureTab1xForRobAlt({',
                  '      guestId: this.speedContext.guestId,',
                  '      isAlive: this.speedContext.isAlive,',
                  '    }).catch(() => null);',
                  '    if (res?.ok && res.changed) {',
                  "      this.log(`押镖：配合大号打劫，已将本标签倍速从 ${res.from}x 恢复为 1x`);",
                  '    }',
                  '  }',
                  '',
                  '  finish(state, epoch) {',
                ].join('\n'),
                'escort-speed-methods'
              );
              next = replaceOnce(
                next,
                [
                  '      if (ongoing) {',
                  '        this.retried = false;',
                  '        return await this.navigate(ongoing, epoch);',
                  '      }',
                ].join('\n'),
                [
                  '      if (ongoing) {',
                  '        await this.ensureEscortSpeed(epoch);',
                  '        if (!this.active || epoch !== this.epoch) return;',
                  '        this.retried = false;',
                  '        return await this.navigate(ongoing, epoch);',
                  '      }',
                ].join('\n'),
                'escort-speed-apply-ongoing'
              );
              next = replaceOnce(
                next,
                "      if (!state.inGuild) return await this.request('enterGuild', 'enteringGuild', '正在进入组织基地接镖', epoch);",
                [
                  '      await this.ensureEscortSpeed(epoch);',
                  '      if (!this.active || epoch !== this.epoch) return;',
                  "      if (!state.inGuild) return await this.request('enterGuild', 'enteringGuild', '正在进入组织基地接镖', epoch);",
                ].join('\n'),
                'escort-speed-apply-new'
              );
              next = replaceOnce(
                next,
                '    return super.stop(reason);',
                [
                  '    try { return await super.stop(reason); }',
                  '    finally { if (this.escortSpeedSession) await this.escortSpeedSession.restore().catch(() => {}); }',
                ].join('\n'),
                'escort-speed-restore-stop'
              );
              return next;
            },
          },
        ],
      },
      {
        file: 'src/main/player-visibility.js',
        hunks: [
          {
            id: 'pv-escort-speed-ctx',
            desc: '给 Escort 实例挂载押镖倍速协调上下文',
            hint: 'this.escort = new Escort(',
            check: t => t.includes('this.escort.speedContext ='),
            apply: t => replaceOnce(
              t,
              "    this.escort = new Escort(this.api, () => [...this.readyContexts], dailyLog('escort'));",
              [
                "    this.escort = new Escort(this.api, () => [...this.readyContexts], dailyLog('escort'));",
                '    if (options.escortSpeed) this.escort.speedContext = { ...options.escortSpeed, fileLog: log };',
              ].join('\n'),
              'pv-escort-speed-ctx'
            ),
          },
        ],
      },
      {
        file: 'src/main/application.js',
        hunks: [
          {
            id: 'app-escort-speed-import',
            desc: '引入 EscortSpeedCoordinator',
            hint: "require('./speed')",
            check: t => t.includes("require('./escort-speed')"),
            apply: t => replaceOnce(
              t,
              "const { SpeedControl } = require('./speed');",
              "const { SpeedControl } = require('./speed');\nconst { EscortSpeedCoordinator } = require('./escort-speed');",
              'app-escort-speed-import'
            ),
          },
          {
            id: 'app-escort-speed-coordinator',
            desc: '创建 escortSpeedCoordinator 并衔接原生 SpeedControl 与倍速区间定时',
            hint: 'function sendSpeeds()',
            check: t => t.includes('const escortSpeedCoordinator = new EscortSpeedCoordinator('),
            apply: t => replaceOnce(
              t,
              '  function sendSpeeds() {',
              [
                '  const escortSpeedCoordinator = new EscortSpeedCoordinator({',
                '    getSpeed: () => speed,',
                '    sendSpeeds,',
                "    getSpeedSchedule: () => { try { return typeof speedSchedule !== 'undefined' ? speedSchedule : null; } catch (_) { return null; } },",
                '    log,',
                '  });',
                '  function sendSpeeds() {',
              ].join('\n'),
              'app-escort-speed-coordinator'
            ),
          },
          {
            id: 'app-pv-pass-escort-speed',
            desc: '构造 PlayerVisibility 时注入 escortSpeed 上下文',
            hint: 'new PlayerVisibility(guest, log, {',
            check: t => t.includes('escortSpeed: { coordinator: escortSpeedCoordinator'),
            apply: t => replaceRegexOnce(
              t,
              /(visibilityControllers\.set\(guest,\s*new PlayerVisibility\(guest,\s*log,\s*\{\r?\n\s*waitForLogin:\s*true,\s*sealedWins,)/,
              (_m, head) => head + '\n        escortSpeed: { coordinator: escortSpeedCoordinator, guestId: guest.id, isAlive: () => !guest.isDestroyed() },',
              'app-pv-pass-escort-speed'
            ),
          },
        ],
      },
    ];
  },
};
