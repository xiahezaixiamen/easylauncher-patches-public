'use strict';
const fs = require('fs');
const path = require('path');

module.exports = {
  id: 'escort-rob-alt',
  name: '押镖联动打劫小号',
  desc: '联动小号劫 SS/S，可选劫后续押铜币镖',
  markerFile: 'src/main/escort-rob-alt.js',
  shared: [],
  files: [
    'src/flash/escort-rob.abc',
    'src/main/escort-rob-alt.js',
  ],
  patches(pkgRoot, { replaceOnce, replaceRegexOnce }) {
    const ROB_ALT_CSS = fs.readFileSync(path.join(pkgRoot, 'styles', 'rob-alt.css'), 'utf8').replace(/\r\n/g, '\n').trimEnd();
    return [
      {
        file: 'src/main/visibility-swf.js',
        hunks: [
          {
            id: 'swf-escort-rob-load',
            desc: '读取 escort-rob.abc 字节码',
            hint: 'escort.abc',
            check: t => t.includes('escortRobBridge'),
            apply: t => replaceOnce(
              t,
              "const escortBridge = fs.readFileSync(path.join(__dirname, '../flash/escort.abc'));",
              "const escortBridge = fs.readFileSync(path.join(__dirname, '../flash/escort.abc'));\nconst escortRobBridge = fs.readFileSync(path.join(__dirname, '../flash/escort-rob.abc'));",
              'swf-escort-rob-load'
            ),
          },
          {
            id: 'swf-escort-rob-tag',
            desc: '在 injectBridge 中构造并注入 EasyLauncher.escortRob DoABC (Tag 82)',
            hint: "EasyLauncher.escort\\0",
            check: t => t.includes('EasyLauncher.escortRob\\0'),
            apply: t => {
              let next = replaceOnce(
                t,
                "const escort = tag(82, Buffer.concat([Buffer.alloc(4), Buffer.from('EasyLauncher.escort\\0'), escortBridge]));",
                "const escort = tag(82, Buffer.concat([Buffer.alloc(4), Buffer.from('EasyLauncher.escort\\0'), escortBridge]));\n  const escortRob = tag(82, Buffer.concat([Buffer.alloc(4), Buffer.from('EasyLauncher.escortRob\\0'), escortRobBridge]));",
                'swf-escort-rob-tag-def'
              );
              next = replaceOnce(
                next,
                ', escort, wanted,',
                ', escort, escortRob, wanted,',
                'swf-escort-rob-tag-concat'
              );
              return next;
            },
          },
        ],
      },
      {
        file: 'src/main/daily-plans.js',
        hunks: [
          {
            id: 'dp-rob-alt-methods',
            desc: '在 DailyPlans 中新增按角色存储已绑定小号 playerKey 的读写方法',
            hint: 'saveFairy(key,enabled)',
            check: t => t.includes('saveRobAlt(key,'),
            apply: t => replaceOnce(
              t,
              " saveFairy(key,enabled){\n  if(typeof enabled!=='boolean')throw Error('仙界设置无效');\n  this.saveAll(this.plans,this.templates,{...this.timed,[key]:{...this.timed[key],fairy:enabled}});\n }",
              [
                ' saveFairy(key,enabled){',
                "  if(typeof enabled!=='boolean')throw Error('仙界设置无效');",
                '  this.saveAll(this.plans,this.templates,{...this.timed,[key]:{...this.timed[key],fairy:enabled}});',
                ' }',
                ' robAlt(key){',
                '  const v=this.timed[key]?.robAlt;',
                '  if(!v || !v.playerKey || !Number.isSafeInteger(v.playerKey.uin) || v.playerKey.uin<=0 || !Number.isSafeInteger(v.playerKey.roleId) || v.playerKey.roleId<0 || !Number.isSafeInteger(v.playerKey.svrId) || v.playerKey.svrId<=0)return null;',
                "  return {playerKey:{uin:v.playerKey.uin,roleId:v.playerKey.roleId,svrId:v.playerKey.svrId},name:typeof v.name==='string'?v.name:'',svrId:v.playerKey.svrId,guildName:typeof v.guildName==='string'?v.guildName:'',boundAt:Number(v.boundAt)||0};",
                ' }',
                ' saveRobAlt(key,binding){',
                '  const pk=binding?.playerKey;',
                "  if(!pk || !Number.isSafeInteger(pk.uin) || pk.uin<=0 || !Number.isSafeInteger(pk.roleId) || pk.roleId<0 || !Number.isSafeInteger(pk.svrId) || pk.svrId<=0)throw Error('绑定小号信息无效');",
                "  const clean={playerKey:{uin:pk.uin,roleId:pk.roleId,svrId:pk.svrId},name:typeof binding.name==='string'?binding.name.slice(0,40):'',svrId:pk.svrId,guildName:typeof binding.guildName==='string'?binding.guildName.slice(0,40):'',boundAt:Number(binding.boundAt)||Date.now()};",
                '  this.saveAll(this.plans,this.templates,{...this.timed,[key]:{...this.timed[key],robAlt:clean}});',
                ' }',
                ' clearRobAlt(key){',
                '  const cur=this.timed[key];if(!cur || !cur.robAlt)return;',
                '  const next={...cur};delete next.robAlt;',
                '  this.saveAll(this.plans,this.templates,{...this.timed,[key]:next});',
                ' }',
              ].join('\n'),
              'dp-rob-alt-methods'
            ),
          },
        ],
      },
      {
        file: 'src/shared/daily-tasks.js',
        hunks: [
          {
            id: 'dt-escort-rob-alt-default',
            desc: '在押镖默认配置中新增 robAltAfter: single（小号被劫后默认仅押本次结束）',
            hint: "type:'escort'",
            check: t => /\{type:'escort',label:'押镖',defaults:\{[^}]*robAltAfter:'single'/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort',label:'押镖',defaults:\{[^}]*)(\})/,
              (_m, head, tail) => head + ",robAltAfter:'single'" + tail,
              'dt-escort-rob-alt-default'
            ),
          },
          {
            id: 'dt-escort-rob-alt-choice',
            desc: '在押镖「免费 SS 用完后」选项中新增「打劫已绑定小号（仅免费 SS）」与「打劫已绑定小号（S 镖）」（兼容已打/未打 escort-ss）',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?value:'rob-alt'[^\n]*?value:'rob-alt-s'/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?key:'afterFree'[^\n]*?choices:\[[^\]]+)(\])/,
              (_m, head, tail) => head + ",{value:'rob-alt',label:'打劫已绑定小号（仅免费 SS）'},{value:'rob-alt-s',label:'打劫已绑定小号（S 镖）'}" + tail,
              'dt-escort-rob-alt-choice'
            ),
          },
          {
            id: 'dt-escort-rob-alt-after-field',
            desc: '在押镖配置中新增「小号被劫后」可切换选项（仅押本次结束 / 押完剩余铜币镖），兼容 escort-speed',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?key:'robAltAfter'/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?fields:\[[^\n]*?)(\],description:)/,
              (_m, head, tail) => head + ",{key:'robAltAfter',label:'小号被劫后',segmented:true,when:{key:'afterFree',value:['rob-alt','rob-alt-s']},choices:[{value:'single',label:'仅押本次结束'},{value:'coins',label:'押完剩余铜币镖（S 优先）'}]}" + tail,
              'dt-escort-rob-alt-after-field'
            ),
          },
          {
            id: 'dt-visible-fields-array',
            desc: '支持 daily-tasks visibleFields 的 when.value 数组匹配',
            hint: 'visibleFields(task,options)',
            check: t => t.includes('Array.isArray(field.when.value)'),
            apply: t => replaceOnce(
              t,
              'function visibleFields(task,options){return task.fields.filter(field=>!field.when || options[field.when.key]===field.when.value);}',
              'function visibleFields(task,options){return task.fields.filter(field=>!field.when || (Array.isArray(field.when.value)?field.when.value.includes(options[field.when.key]):options[field.when.key]===field.when.value));}',
              'dt-visible-fields-array'
            ),
          },
          {
            id: 'dt-escort-rob-alt-desc',
            desc: '在押镖任务说明末尾追加「打劫已绑定小号」行为与安全说明',
            hint: "type:'escort'",
            check: t => /\{type:'escort'[^\n]*?选择「打劫已绑定小号」时[^\n]*?小号被劫后/.test(t),
            apply: t => replaceRegexOnce(
              t,
              /(\{type:'escort'[^\n]*?description:'(?:\\.|[^'\\])*)(')/,
              (_m, head, quote) => head + '\\n\\n选择「打劫已绑定小号」时，需先从已登录的其他组织标签绑定小号。大号完成免费 SS 后，按所选品质自动拉起在线小号普通接 1 次免费 SS 镖或 S 镖（不切编队、不耗徽章），每 1.5 秒刷新匹配并仅发起 1 次免费劫掠（无可用免费次数或需扣元宝/情报书时直接终止）。可在「小号被劫后」按当前大号单独选择「仅押本次结束」（适合多个大号共用同一小号，为其他大号保留剩余次数）或「押完剩余铜币镖（S 优先）」（大号打劫成功结算后，小号跑完本趟将自动继续押完剩余最多 2 次免费铜币镖，免费刷新用完无 S 时退回免费 A 镖，不消耗小号其余免费 SS 次数，也不花费元宝刷新）。' + quote,
              'dt-escort-rob-alt-desc'
            ),
          },
        ],
      },
      {
        file: 'src/main/escort.js',
        hunks: [
          {
            id: 'escort-validate-rob-alt',
            desc: '在 Escort.start 校验中放行 afterFree=rob-alt / rob-alt-s 及 robAltAfter（兼容 escort-ss）',
            hint: 'options.afterFree',
            check: t => /\[[^\]]*'rob-alt'[^\]]*'rob-alt-s'[^\]]*\]\.includes\(options\.afterFree\)/.test(t) && t.includes("options.robAltAfter !== undefined"),
            apply: t => {
              let next = replaceRegexOnce(
                t,
                /(!\[)([^\]]+)(\]\.includes\(options\.afterFree\))/,
                (_m, pre, list, post) => `${pre}${list}, 'rob-alt', 'rob-alt-s'${post}`,
                'escort-validate-rob-alt'
              );
              next = replaceOnce(
                next,
                "throw Error('押镖配置无效');",
                "throw Error('押镖配置无效');\n    if (options.robAltAfter !== undefined && !['single', 'coins'].includes(options.robAltAfter)) throw Error('押镖配置无效');",
                'escort-validate-rob-alt-after'
              );
              return next;
            },
          },
          {
            id: 'escort-rob-alt-phase',
            desc: '支持 singleRun（小号接 1 次免费 SS/S 镖，按大号设置在大号打劫成功后可选自动续押最多 2 次免费铜币 S/A 镖）并在免费 SS 用完后进入打劫已绑定小号联动阶段',
            hint: "this.options.afterFree === 'stop'",
            check: t => t.includes("this.options.afterFree === 'rob-alt-s'") && t.includes('this.robAltRunner') && t.includes('this.options.singleRunGrade === 4') && t.includes('enableRobFollowUpCoins') && t.includes('altFollowUp'),
            apply: t => {
              let next = replaceOnce(
                t,
                [
                  "      if (this.phase === 'home') {",
                  '        if (state.village && state.walkable) return await this.stop(COMPLETED);',
                  "        if (state.command === 'failed') return await this.stop('返回木叶村失败，已停止');",
                  '        return this.schedule();',
                  '      }',
                ].join('\n'),
                [
                  "      if (this.phase === 'home') {",
                  '        if (state.village && state.walkable) {',
                  '          if (this.robHomeResume && this.robFollowUpLeft > 0) {',
                  '            this.robHomeResume = false;',
                  '            this.robFollowUpActive = true;',
                  "            return await this.request('list', 'afterReward', '大号打劫已结算，正在核对剩余押镖次数', epoch);",
                  '          }',
                  '          return await this.stop(COMPLETED);',
                  '        }',
                  "        if (state.command === 'failed') return await this.stop('返回木叶村失败，已停止');",
                  '        return this.schedule();',
                  '      }',
                ].join('\n'),
                'escort-rob-alt-home-resume'
              );
              next = replaceOnce(
                next,
                [
                  '          if (this.battleSeen && state.walkable && (!current || current.state === FAILED)) {',
                  '            this.taskId = 0;',
                  "            return await this.request('list', 'afterBattle', '本趟押镖已结束，正在核对剩余次数', epoch);",
                  '          }',
                ].join('\n'),
                [
                  '          if (this.battleSeen && state.walkable && (!current || current.state === FAILED)) {',
                  '            if (this.robFollowUpActive && this.robFollowUpLeft > 0) this.robFollowUpLeft--;',
                  '            else if (this.options?.singleRun) this.robPrimaryDone = true;',
                  '            this.taskId = 0;',
                  "            return await this.request('list', 'afterBattle', '本趟押镖已结束，正在核对剩余次数', epoch);",
                  '          }',
                ].join('\n'),
                'escort-rob-alt-battle-fail-count'
              );
              next = replaceOnce(
                next,
                [
                  '        this.completed++;',
                  '        this.taskId = 0;',
                  "        return await this.request('list', 'afterReward', '正在核对剩余押镖次数', epoch);",
                ].join('\n'),
                [
                  '        this.completed++;',
                  '        if (this.robFollowUpActive && this.robFollowUpLeft > 0) this.robFollowUpLeft--;',
                  '        else if (this.options?.singleRun) this.robPrimaryDone = true;',
                  '        this.taskId = 0;',
                  "        return await this.request('list', 'afterReward', '正在核对剩余押镖次数', epoch);",
                ].join('\n'),
                'escort-rob-alt-reward-count'
              );
              next = replaceOnce(
                next,
                "      if (state.remaining <= 0 || (state.free <= 0 && this.options.afterFree === 'stop')) return await this.finish(state, epoch);",
                [
                  '      if (this.options?.singleRun && (this.robPrimaryDone || this.completed >= 1) && this.robFollowUpLeft <= 0) return await this.finish(state, epoch);',
                  '      if (this.robFollowUpLeft > 0 && (this.robPrimaryDone || this.completed >= 1)) this.robFollowUpActive = true;',
                  "      if (state.free <= 0 && (this.options.afterFree === 'rob-alt' || this.options.afterFree === 'rob-alt-s') && !this.robAltDone) {",
                  '        return await this.startRobAlt(state, epoch);',
                  '      }',
                  "      if (state.remaining <= 0 || (state.free <= 0 && this.options.afterFree === 'stop')) return await this.finish(state, epoch);",
                ].join('\n'),
                'escort-rob-alt-trigger'
              );
              next = replaceOnce(
                next,
                '      const available = state.tasks.filter(task => task.state === AVAILABLE && task.level <= state.level);',
                [
                  '      const available = state.tasks.filter(task => task.state === AVAILABLE && task.level <= state.level);',
                  '      if (this.robFollowUpActive) {',
                  '        const copper = grade => available.find(task => task.grade === grade && task.cost === 0 && task.money > 0);',
                  '        const preferred = copper(4);',
                  '        if (!preferred && state.refreshes > 0) {',
                  '          this.refreshesBefore = state.refreshes;',
                  "          return await this.request('refresh', 'refresh', '正在免费刷新押镖任务', epoch);",
                  '        }',
                  '        const task = preferred || copper(3);',
                  "        if (!task) return await this.stop('没有可接取的免费铜币押镖');",
                  '        this.taskId = task.id;',
                  "        return await this.request('receive', 'receive', '正在接取「' + task.name + '」', epoch);",
                  '      }',
                  '      if (this.options?.singleRun && this.options.singleRunGrade === 4) {',
                  '        const sTask = available.find(task => task.grade === 4 && task.cost === 0 && task.money > 0);',
                  '        if (!sTask && state.refreshes > 0) {',
                  '          this.refreshesBefore = state.refreshes;',
                  "          return await this.request('refresh', 'refresh', '正在免费刷新押镖任务', epoch);",
                  '        }',
                  "        if (!sTask) return await this.stop('免费刷新已用完，没有可接取的免费 S 押镖');",
                  '        this.taskId = sTask.id;',
                  "        return await this.request('receive', 'receive', '正在接取「' + sTask.name + '」', epoch);",
                  '      }',
                ].join('\n'),
                'escort-rob-alt-single-run-s'
              );
              next = replaceOnce(
                next,
                '    this.completed = 0;\n    this.remaining = undefined;',
                [
                  '    this.completed = 0;',
                  '    this.remaining = undefined;',
                  '    this.robAltDone = false;',
                  '    this.robAltRunner = null;',
                  '    this.robFollowUpLeft = Number.isInteger(options.followUpCopperRuns) && options.followUpCopperRuns > 0 ? options.followUpCopperRuns : 0;',
                  '    this.robFollowUpActive = this.robFollowUpLeft > 0;',
                  '    this.robPrimaryDone = false;',
                  '    this.robHomeResume = false;',
                  "    if (this.robFollowUpActive) this.log?.('押镖：大号打劫已结算，开始自动押最多 ' + this.robFollowUpLeft + ' 次免费铜币 S/A 镖');",
                ].join('\n'),
                'escort-rob-alt-reset'
              );
              next = replaceOnce(
                next,
                '  async stop(reason) {',
                [
                  '  enableRobFollowUpCoins(taskId, count = 2) {',
                  '    if (!this.active || !this.options?.singleRun) return false;',
                  '    if (!Number.isInteger(count) || count <= 0) return false;',
                  '    if (this.taskId && taskId && Number(this.taskId) !== Number(taskId)) return false;',
                  '    if (this.robFollowUpLeft > 0) return true;',
                  "    this.options = { ...this.options, afterFree: 'coins' };",
                  '    this.robFollowUpLeft = count;',
                  "    if (this.phase === 'home') this.robHomeResume = true;",
                  "    this.log?.('押镖：大号打劫已结算，本趟结束后将继续自动押最多 ' + count + ' 次免费铜币 S/A 镖');",
                  '    return true;',
                  '  }',
                  '',
                  '  async startRobAlt(state, epoch) {',
                  '    const ctx = this.robAltContext;',
                  '    if (!ctx) return await this.stop(\'打劫联动上下文未初始化，已停止\');',
                  "    if (typeof this.onEnterRobAlt === 'function') await this.onEnterRobAlt();",
                  '    if (!this.active || epoch !== this.epoch) return;',
                  "    this.phase = 'robAlt';",
                  "    const targetGrade = this.options.afterFree === 'rob-alt-s' ? 4 : 5;",
                  "    const altFollowUp = this.options.robAltAfter === 'coins' ? 'coins' : 'single';",
                  "    this.summary = targetGrade === 4 ? '正在准备打劫已绑定小号（S 镖）' : '正在准备打劫已绑定小号';",
                  '    const { EscortRobAltRunner } = require(\'./escort-rob-alt\');',
                  '    const runner = new EscortRobAltRunner({',
                  '      mainController: ctx.controller,',
                  '      getControllers: ctx.getControllers,',
                  '      getBoundAlt: ctx.getBoundAlt,',
                  '      fileLog: ctx.fileLog,',
                  '      uiLog: ctx.uiLog,',
                  '      targetGrade,',
                  '      altFollowUp,',
                  '      onSummary: text => { if (this.active && epoch === this.epoch) this.summary = text; },',
                  '    });',
                  '    this.robAltRunner = runner;',
                  '    let outcome;',
                  '    try {',
                  '      outcome = await runner.run();',
                  '    } catch (err) {',
                  '      outcome = { ok: false, reason: \'打劫小号执行异常：\' + (err?.message || err) };',
                  '    } finally {',
                  '      if (this.robAltRunner === runner) this.robAltRunner = null;',
                  '    }',
                  '    if (!this.active || epoch !== this.epoch) return;',
                  '    if (!outcome || !outcome.ok) {',
                  '      if (outcome?.cancelled) return;',
                  '      return await this.stop(outcome?.reason || \'打劫小号未完成，已停止\');',
                  '    }',
                  '    this.robAltDone = true;',
                  '    this.completed++;',
                  "    const latest = await this.call('state').catch(() => state);",
                  '    if (!this.active || epoch !== this.epoch) return;',
                  '    return await this.finish(latest?.status === \'ok\' ? latest : state, epoch);',
                  '  }',
                  '',
                  '  async stop(reason) {',
                  '    this.robFollowUpLeft = 0;',
                  '    this.robFollowUpActive = false;',
                  '    this.robHomeResume = false;',
                  '    if (this.robAltRunner) {',
                  '      const r = this.robAltRunner;',
                  '      this.robAltRunner = null;',
                  '      try { await r.stop(); } catch (_) {}',
                  '    }',
                ].join('\n'),
                'escort-rob-alt-methods'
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
            id: 'pv-escort-rob-alt-ctx',
            desc: '给 Escort 实例挂载跨标签控制器访问、角色绑定读取与双通道日志钩子',
            hint: 'this.escort = new Escort(',
            check: t => t.includes('this.escort.robAltContext ='),
            apply: t => replaceOnce(
              t,
              "    this.escort = new Escort(this.api, () => [...this.readyContexts], dailyLog('escort'));",
              [
                "    this.escort = new Escort(this.api, () => [...this.readyContexts], dailyLog('escort'));",
                '    this.escort.robAltContext = {',
                '      controller: this,',
                '      getControllers: options.getControllers || (() => []),',
                '      getBoundAlt: () => {',
                '        const profile = this.dailyQueue?.profile;',
                '        const store = profile?.store || options.getDailyPlans?.() || options.dailyPlans;',
                '        return profile?.key && store ? store.robAlt(profile.key) : null;',
                '      },',
                '      fileLog: log,',
                "      uiLog: message => { if (this.dailyQueue) this.dailyQueue.record('escort', message); },",
                '    };',
              ].join('\n'),
              'pv-escort-rob-alt-ctx'
            ),
          },
        ],
      },
      {
        file: 'src/main/application.js',
        hunks: [
          {
            id: 'app-pv-pass-controllers',
            desc: '构造 PlayerVisibility 时注入 getControllers 与 getDailyPlans 延迟读取器以支持双端校验与联动',
            hint: 'new PlayerVisibility(guest, log, {',
            check: t => t.includes('getDailyPlans: () => dailyPlans'),
            apply: t => replaceRegexOnce(
              t,
              /(visibilityControllers\.set\(guest,\s*new PlayerVisibility\(guest,\s*log,\s*\{\r?\n\s*waitForLogin:\s*true,\s*sealedWins,)/,
              (_m, head) => head + '\n        getControllers: () => [...visibilityControllers.values()], getDailyPlans: () => dailyPlans,',
              'app-pv-pass-controllers'
            ),
          },
          {
            id: 'app-dq-rob-alt-ipc',
            desc: '在 daily-queue IPC 中挂载小号候选查询、实时绑定与解除绑定动作，并在 state 中回显当前绑定',
            hint: "handle('daily-queue'",
            check: t => t.includes("'robAltCandidates'") && t.includes('bindRobAlt'),
            apply: t => {
              let next = replaceRegexOnce(
                t,
                /(if \(!games\.has\(win\) \|\| !\[[^\]]*'clearActivity')(,\.\.\.configurationActions\]\.includes\(action\)\))/,
                (_m, a, b) => a + ",'robAltCandidates','bindRobAlt','unbindRobAlt'" + b,
                'app-dq-rob-alt-actions'
              );
              next = replaceRegexOnce(
                next,
                /(const needsProfile=\[[^\]]*'start')(,\.\.\.configurationActions\]\.includes\(action\);)/,
                (_m, a, b) => a + ",'robAltCandidates','bindRobAlt','unbindRobAlt'" + b,
                'app-dq-rob-alt-needs-profile'
              );
              next = replaceRegexOnce(
                next,
                /(if \(action === 'state'\) return \{\.\.\.queue\.state\(\),fairy:fairySettings\(controller\),war:warSettings\(controller\)\};)/,
                () => [
                  "if (action === 'state') return {...queue.state(),fairy:fairySettings(controller),war:warSettings(controller),robAlt:queue.profile?dailyPlans.robAlt(queue.profile.key):null};",
                  "      if (action === 'robAltCandidates') {",
                  "        if (!queue.profile) throw new Error('请先进入角色后再绑定小号');",
                  "        return require('./escort-rob-alt').listCandidateAlts(controller, [...visibilityControllers.values()], dailyPlans.robAlt(queue.profile.key));",
                  '      }',
                  "      if (action === 'bindRobAlt') {",
                  "        if (!queue.profile) throw new Error('请先进入角色后再绑定小号');",
                  "        await require('./escort-rob-alt').bindAlt(controller, payload?.altGuestId, [...visibilityControllers.values()], dailyPlans, log);",
                  "        return {...queue.state(),fairy:fairySettings(controller),war:warSettings(controller),robAlt:dailyPlans.robAlt(queue.profile.key)};",
                  '      }',
                  "      if (action === 'unbindRobAlt') {",
                  "        if (!queue.profile) throw new Error('请先进入角色后再解除绑定');",
                  "        require('./escort-rob-alt').unbindAlt(controller, dailyPlans, log);",
                  "        return {...queue.state(),fairy:fairySettings(controller),war:warSettings(controller),robAlt:null};",
                  '      }',
                ].join('\n'),
                'app-dq-rob-alt-handlers'
              );
              return next;
            },
          },
        ],
      },
      {
        file: 'src/renderer/daily-panel.js',
        hunks: [
          {
            id: 'dp-rob-alt-render',
            desc: '在押镖选择「打劫已绑定小号」时渲染「小号被劫后」分段切换按钮、主题化小号绑定行与候选选择弹窗',
            hint: 'const nextKey=JSON.stringify([items,state?.results',
            check: t => t.includes('data-rob-alt-bind') && t.includes('openRobAltDialog') && t.includes('data-seg-field'),
            apply: t => {
              let next = replaceOnce(
                t,
                'const nextKey=JSON.stringify([items,state?.results,state?.current,disabled,[...expanded]]);',
                'const nextKey=JSON.stringify([items,state?.results,state?.current,disabled,[...expanded],state?.robAlt||null]);',
                'dp-rob-alt-key'
              );
              next = replaceOnce(
                next,
                '     return `<label class="daily-field"><span>${field.label}</span><select ${attributes} data-focus="${key}" aria-label="${task.label} ${field.label}">${field.choices.map(choice=>`<option value="${escape(choice.value)}" ${choice.value===selected?\'selected\':\'\'}>${choice.label}</option>`).join(\'\')}</select></label>`;',
                [
                  '     if(field.segmented){',
                  '      return `<div class="daily-field rob-alt-seg-field"><span>${field.label}</span><div class="rob-alt-seg" role="group" aria-label="${task.label} ${field.label}">${field.choices.map((choice,index)=>`<button type="button" class="rob-alt-seg-btn${choice.value===selected?\' is-active\':\'\'}" data-seg-type="${item.type}" data-seg-field="${field.key}" data-seg-value="${escape(choice.value)}" data-focus="${key}-${index}" aria-pressed="${choice.value===selected}" ${disabled?\'disabled\':\'\'}>${escape(choice.label)}</button>`).join(\'\')}</div></div>`;',
                  '     }',
                  '     return `<label class="daily-field"><span>${field.label}</span><select ${attributes} data-focus="${key}" aria-label="${task.label} ${field.label}">${field.choices.map(choice=>`<option value="${escape(choice.value)}" ${choice.value===selected?\'selected\':\'\'}>${choice.label}</option>`).join(\'\')}</select></label>`;',
                ].join('\n'),
                'dp-rob-alt-seg-render'
              );
              next = replaceOnce(
                next,
                '     ${opened?`<div class="daily-configuration">${fields || \'<p>无需额外配置，使用当前编队。可点击右侧 ⓘ 查看巡查路线和任务说明。</p>\'}</div>`:""}'.replace('""', "''"),
                [
                  "     ${opened?`<div class=\"daily-configuration\">${fields || '<p>无需额外配置，使用当前编队。可点击右侧 ⓘ 查看巡查路线和任务说明。</p>'}${item.type==='escort' && (item.options?.afterFree==='rob-alt' || item.options?.afterFree==='rob-alt-s')?`<div class=\"daily-field rob-alt-field\"><span>已绑定小号</span><div class=\"rob-alt-control${state?.robAlt?' is-bound':''}\"><div class=\"rob-alt-current\"><i class=\"rob-alt-dot\" aria-hidden=\"true\"></i>${state?.robAlt?`<span class=\"rob-alt-name\" title=\"${escape(state.robAlt.name||('角色 '+state.robAlt.playerKey.uin))}\">${escape(state.robAlt.name||('角色 '+state.robAlt.playerKey.uin))}</span><span class=\"rob-alt-meta\">${state.robAlt.playerKey.svrId}区${state.robAlt.guildName?' · '+escape(state.robAlt.guildName):''}</span>`:'<span class=\"rob-alt-empty-label\">尚未绑定小号</span>'}</div><div class=\"rob-alt-actions\"><button type=\"button\" class=\"rob-alt-btn${state?.robAlt?'':' rob-alt-btn-primary'}\" data-rob-alt-bind=\"escort\" ${disabled?'disabled':''}>${state?.robAlt?'更换':'绑定小号…'}</button>${state?.robAlt?`<button type=\"button\" class=\"rob-alt-btn rob-alt-btn-ghost\" data-rob-alt-unbind=\"escort\" ${disabled?'disabled':''}>解绑</button>`:''}</div></div></div>`:''}</div>`:''}",
                ].join('\n'),
                'dp-rob-alt-box'
              );
              next = replaceOnce(
                next,
                "   if(button.hasAttribute('data-info'))showInfo(button.dataset.info,button);",
                [
                  "   if(button.hasAttribute('data-seg-field')){if(!locked() && state){const cur=state.items.find(it=>it.type===button.dataset.segType)?.options?.[button.dataset.segField];if(cur!==button.dataset.segValue)saveField(button.dataset.segType,button.dataset.segField,button.dataset.segValue);}return;}",
                  "   if(button.hasAttribute('data-rob-alt-bind')){if(!locked())openRobAltDialog(button);return;}",
                  "   if(button.hasAttribute('data-rob-alt-unbind')){if(!locked())command('unbindRobAlt',{});return;}",
                  "   if(button.hasAttribute('data-info'))showInfo(button.dataset.info,button);",
                ].join('\n'),
                'dp-rob-alt-click'
              );
              next = replaceOnce(
                next,
                '  function showInfo(type,button){',
                [
                  '  async function openRobAltDialog(button){',
                  '   if(info || pending || !guestId)return;',
                  '   const layer=info=document.createElement(\'div\');layer.className=\'daily-info-overlay\';',
                  '   layer.innerHTML=`<section class="daily-info-dialog daily-config-dialog rob-alt-dialog" role="dialog" aria-modal="true" aria-labelledby="robAltTitle">',
                  '    <header><div class="rob-alt-title-wrap"><h3 id="robAltTitle">绑定打劫小号</h3><span class="rob-alt-main-pill" hidden></span></div><button type="button" class="rob-alt-close" aria-label="关闭">×</button></header>',
                  '    <p class="rob-alt-tip">仅显示当前启动器已登录的其他标签页；同组织无法互劫，绑定后打劫将严格校验角色与目标品质（SS/S），避免误打路人。</p>',
                  '    <div class="rob-alt-list"><div class="rob-alt-placeholder">正在读取在线游戏标签…</div></div>',
                  '    <p class="daily-error rob-alt-err" role="alert" hidden></p>',
                  '    <div class="daily-config-dialog-actions rob-alt-footer"><span class="rob-alt-count"></span><div class="rob-alt-footer-btns"><button type="button" class="rob-alt-refresh">刷新列表</button><button type="button" class="rob-alt-close">关闭</button></div></div>',
                  '   </section>`;',
                  '   const listEl=layer.querySelector(\'.rob-alt-list\'),errEl=layer.querySelector(\'.rob-alt-err\'),mainPill=layer.querySelector(\'.rob-alt-main-pill\'),countEl=layer.querySelector(\'.rob-alt-count\'),refreshBtn=layer.querySelector(\'.rob-alt-refresh\');',
                  '   const dismiss=()=>{if(info===layer){layer.remove();info=null;button?.focus({preventScroll:true});}};',
                  '   layer.querySelectorAll(\'.rob-alt-close\').forEach(b=>b.onclick=dismiss);',
                  '   layer.onclick=e=>{if(e.target===layer)dismiss();};',
                  '   async function load(){',
                  '    errEl.hidden=true;refreshBtn.disabled=true;countEl.textContent=\'\';',
                  '    listEl.innerHTML=\'<div class="rob-alt-placeholder">正在读取在线游戏标签…</div>\';',
                  '    try{',
                  '     const data=await invoke(\'daily-queue\',\'robAltCandidates\',guestId);',
                  '     if(info!==layer)return;',
                  '     if(data?.mainIdentity){',
                  '      const m=data.mainIdentity;',
                  '      mainPill.textContent=\'当前大号：\'+(m.name||(\'角色 \'+m.playerKey.uin))+\' · \'+m.svrId+\'区\'+(m.guildName?(\' · \'+m.guildName):(m.hasGuild?\'\':\' · 无组织\'));',
                  '      mainPill.hidden=false;',
                  '     }else{mainPill.hidden=true;}',
                  '     if(!data?.mainReady){listEl.innerHTML=\'<div class="rob-alt-placeholder">大号尚未进入游戏，请先登录后再点「刷新列表」。</div>\';return;}',
                  '     const rows=data.candidates||[];',
                  '     countEl.textContent=rows.length?(\'检测到 \'+rows.length+\' 个在线标签\'):\'暂无可选标签\';',
                  '     if(!rows.length){listEl.innerHTML=\'<div class="rob-alt-placeholder">未检测到其他已登录标签。<br>请先在启动器中登录另一组织的小号，再点「刷新列表」。</div>\';return;}',
                  '     const curPk=data.binding?.playerKey;',
                  '     listEl.innerHTML=rows.map(c=>{',
                  '      const isCur=!!(curPk && c.playerKey && Number(c.playerKey.uin)===Number(curPk.uin) && Number(c.playerKey.roleId)===Number(curPk.roleId) && Number(c.playerKey.svrId)===Number(curPk.svrId));',
                  '      const badgeCls=c.sameGuild?\'is-blocked\':isCur?\'is-current\':c.busy?\'is-busy\':\'is-ready\';',
                  '      const badgeTxt=c.sameGuild?\'同组织不可绑\':isCur?\'✓ 当前已绑\':c.busy?\'忙碌 · 可先绑\':\'点击绑定\';',
                  '      const guildTxt=c.guildName?(\'组织：\'+escape(c.guildName)):(c.hasGuild?\'已加入组织\':\'无组织\');',
                  '      return `<button type="button" class="rob-alt-card${isCur?\' is-current\':\'\'}" data-pick-alt="${c.guestId}" ${c.sameGuild?\'disabled\':\'\'}><span class="rob-alt-card-info"><span class="rob-alt-card-top"><strong class="rob-alt-card-name">${escape(c.name)}</strong><span class="rob-alt-zone">${c.svrId}区</span></span><span class="rob-alt-card-sub">${guildTxt}</span></span><span class="rob-alt-badge ${badgeCls}">${badgeTxt}</span></button>`;',
                  '     }).join(\'\');',
                  '     listEl.querySelectorAll(\'[data-pick-alt]\').forEach(btn=>{',
                  '      btn.onclick=async()=>{',
                  '       btn.disabled=true;errEl.hidden=true;',
                  '       try{',
                  '        const next=await invoke(\'daily-queue\',\'bindRobAlt\',guestId,{altGuestId:Number(btn.dataset.pickAlt)});',
                  '        if(info===layer)dismiss();',
                  '        if(!closed && next)apply(next);',
                  '       }catch(e){btn.disabled=false;errEl.textContent=e.message||\'绑定失败\';errEl.hidden=false;}',
                  '      };',
                  '     });',
                  '    }catch(e){if(info===layer){listEl.innerHTML=\'\';errEl.textContent=e.message||\'读取失败\';errEl.hidden=false;}}',
                  '    finally{if(info===layer)refreshBtn.disabled=false;}',
                  '   }',
                  '   refreshBtn.onclick=load;',
                  '   overlay.appendChild(layer);load();',
                  '  }',
                  '  function showInfo(type,button){',
                ].join('\n'),
                'dp-rob-alt-dialog'
              );
              return next;
            },
          },
        ],
      },
      {
        file: 'src/renderer/game.css',
        hunks: [
          {
            id: 'css-rob-alt',
            desc: '注入押镖打劫小号绑定行与弹窗主题样式',
            hint: '#btn-mute .speaker-cross',
            check: t => t.includes('.rob-alt-dialog'),
            apply: t => replaceOnce(
              t,
              '    #btn-mute .speaker-cross { display:none; }',
              `${ROB_ALT_CSS}\n    #btn-mute .speaker-cross { display:none; }`,
              'css-rob-alt'
            ),
          },
        ],
      },
    ];
  },
};
