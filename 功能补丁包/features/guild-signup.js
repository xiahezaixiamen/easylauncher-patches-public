'use strict';

module.exports = {
  id: 'guild-signup',
  name: '忍战报名与通灵预约',
  desc: '「忍界大战」新增忍战自动报名（周一～周三19:30）与通灵预约（周二约周三18:00、周五约周六18:00）',
  markerFile: 'src/main/guild-signup.js',
  shared: [],
  files: [
    'src/flash/guild-signup.abc',
    'src/main/guild-signup.js',
  ],
  patches(_pkgRoot, { replaceOnce, replaceRegexOnce }) {
    return [
      {
        file: 'src/main/visibility-swf.js',
        hunks: [
          {
            id: 'swf-guild-signup-load',
            desc: '读取 guild-signup.abc 字节码',
            hint: 'visibility.abc',
            check: t => t.includes('guildSignupBridge'),
            apply: t => replaceOnce(
              t,
              "const bridge = fs.readFileSync(path.join(__dirname, '../flash/visibility.abc'));",
              "const bridge = fs.readFileSync(path.join(__dirname, '../flash/visibility.abc'));\nconst guildSignupBridge = fs.readFileSync(path.join(__dirname, '../flash/guild-signup.abc'));",
              'swf-guild-signup-load'
            ),
          },
          {
            id: 'swf-guild-signup-tag',
            desc: '在 injectBridge 中构造并注入 EasyLauncher.guildSignup DoABC (Tag 82)',
            hint: 'Buffer.concat([body.subarray(0, insertAt)',
            check: t => t.includes('EasyLauncher.guildSignup\\0'),
            apply: t => replaceOnce(
              t,
              '  const patched = Buffer.concat([body.subarray(0, insertAt), ',
              "  const guildSignup = tag(82, Buffer.concat([Buffer.alloc(4), Buffer.from('EasyLauncher.guildSignup\\0'), guildSignupBridge]));\n  const patched = Buffer.concat([body.subarray(0, insertAt), guildSignup, ",
              'swf-guild-signup-tag'
            ),
          },
        ],
      },
      {
        file: 'src/main/daily-plans.js',
        hunks: [
          {
            id: 'dp-war-guild-signup',
            desc: '在 DailyPlans.war/saveWar 中扩展忍战自动报名、通灵自动预约及难度字段，并增加防重记录存储',
            check: t => t.includes('guildSignupRecord(key)'),
            apply: t => replaceOnce(
              t,
              [
                ' war(key){',
                '  const value=this.timed[key]?.war;',
                '  return {enabled:value?.enabled===true,formation:Number.isInteger(value?.formation) && value.formation>=0 && value.formation<=8?value.formation:0};',
                ' }',
                ' saveWar(key,{enabled,formation}){',
                "  if(typeof enabled!=='boolean'||!Number.isInteger(formation)||formation<0||formation>8)throw Error('忍界大战配置无效');",
                '  this.saveAll(this.plans,this.templates,{...this.timed,[key]:{...this.timed[key],war:{enabled,formation}}});',
                ' }',
              ].join('\n'),
              [
                ' war(key){',
                '  const value=this.timed[key]?.war;',
                '  return {',
                '   enabled:value?.enabled===true,',
                '   formation:Number.isInteger(value?.formation) && value.formation>=0 && value.formation<=8?value.formation:0,',
                '   autoSignUp:value?.autoSignUp===true,',
                '   autoBookBeast:value?.autoBookBeast===true,',
                "   beastDifficulty:['auto','hard','normal'].includes(value?.beastDifficulty)?value.beastDifficulty:'auto'",
                '  };',
                ' }',
                " saveWar(key,{enabled,formation,autoSignUp=false,autoBookBeast=false,beastDifficulty='auto'}){",
                "  if(typeof enabled!=='boolean'||!Number.isInteger(formation)||formation<0||formation>8||typeof autoSignUp!=='boolean'||typeof autoBookBeast!=='boolean'||!['auto','hard','normal'].includes(beastDifficulty))throw Error('忍界大战配置无效');",
                '  this.saveAll(this.plans,this.templates,{...this.timed,[key]:{...this.timed[key],war:{enabled,formation,autoSignUp,autoBookBeast,beastDifficulty}}});',
                ' }',
                ' guildSignupRecord(key){return this.timed[key]?.guildSignupRecord||{};}',
                ' recordGuildSignup(key,patch){',
                '  const prev=this.timed[key]?.guildSignupRecord||{};',
                '  this.saveAll(this.plans,this.templates,{...this.timed,[key]:{...this.timed[key],guildSignupRecord:{...prev,...patch}}});',
                ' }',
              ].join('\n'),
              'dp-war-guild-signup'
            ),
          },
        ],
      },
      {
        file: 'src/main/war.js',
        hunks: [
          {
            id: 'war-init-guild-signup',
            desc: '在 War 中挂载 GuildSignup 后台定时服务，并在 update/stop 时联动生命周期',
            check: t => t.includes('this.guildSignup='),
            apply: t => replaceOnce(
              t,
              [
                '  constructor(controller,clock={now:Date.now,setTimeout,clearTimeout},call=bridge){',
                '    this.c=controller;this.clock=clock;this.call=call;',
                '  }',
                '  update(enabled){',
                '    const profile=this.c.dailyQueue.profile;',
                '    if(!enabled || !profile || !this.c.loginConfirmed || this.c.stopped || !profile.store.war(profile.key).enabled){',
                '      this.stop();return;',
                '    }',
                '    if(this.run?.profile===profile)return;',
                '    this.stop();',
                '    this.run={profile};',
                '    this.schedule(this.run,1000);',
                '  }',
                '  stop(){',
                '    if(!this.run)return;',
                '    this.clock.clearTimeout(this.timer);',
                '    this.run=null;',
                '  }',
              ].join('\n'),
              [
                '  constructor(controller,clock={now:Date.now,setTimeout,clearTimeout},call=bridge){',
                '    this.c=controller;this.clock=clock;this.call=call;',
                "    this.guildSignup=new (require('./guild-signup').GuildSignup)(controller,clock);",
                '  }',
                '  update(enabled){',
                '    this.guildSignup?.update(enabled);',
                '    const profile=this.c.dailyQueue.profile;',
                '    if(!enabled || !profile || !this.c.loginConfirmed || this.c.stopped || !profile.store.war(profile.key).enabled){',
                '      this.stop(true);return;',
                '    }',
                '    if(this.run?.profile===profile)return;',
                '    this.stop(true);',
                '    this.run={profile};',
                '    this.schedule(this.run,1000);',
                '  }',
                '  stop(warOnly=false){',
                '    if(!warOnly)this.guildSignup?.stop();',
                '    if(!this.run)return;',
                '    this.clock.clearTimeout(this.timer);',
                '    this.run=null;',
                '  }',
              ].join('\n'),
              'war-init-guild-signup'
            ),
          },
        ],
      },
      {
        file: 'src/main/application.js',
        hunks: [
          {
            id: 'app-war-settings-msg',
            desc: '在 warSettings 中透出忍战报名/通灵预约的状态消息',
            check: t => t.includes('controller.war.guildSignup?.message'),
            apply: t => replaceOnce(
              t,
              "return {revision:role.revision,...dailyPlans.war(role.key),message:controller.war.run?.message || ''};",
              "return {revision:role.revision,...dailyPlans.war(role.key),message:controller.war.run?.message || controller.war.guildSignup?.message || ''};",
              'app-war-settings-msg'
            ),
          },
        ],
      },
      {
        file: 'src/renderer/daily-panel.js',
        hunks: [
          {
            id: 'dp-war-btn-active',
            desc: '任一忍战/报名/通灵预约开关启用时点亮限时活动「忍界大战」入口状态',
            hint: 'warButton.classList.toggle',
            check: t => t.includes('war?.autoSignUp || war?.autoBookBeast'),
            apply: t => replaceRegexOnce(
              t,
              /([ \t]*)warButton\.disabled=!war \|\| pending;\n[ \t]*warButton\.classList\.toggle\('enabled',!!war\?\.enabled\);\n[ \t]*warButton\.querySelector\('span'\)\.textContent=!war\?'请先登录':war\.enabled\?'已开启 ›':'未开启 ›';\n[ \t]*warButton\.title=war\?\.message \|\| '[^']*';/,
              (_m, indent) => [
                indent + 'const warActive=!!(war?.enabled || war?.autoSignUp || war?.autoBookBeast);',
                indent + 'warButton.disabled=!war || pending;',
                indent + "warButton.classList.toggle('enabled',warActive);",
                indent + "warButton.querySelector('span').textContent=!war?'请先登录':warActive?'已开启 ›':'未开启 ›';",
                indent + "warButton.title=war?.message || '普通忍战、跨服忍战、混战与组织报名预约';",
              ].join('\n'),
              'dp-war-btn-active'
            ),
          },
          {
            id: 'dp-war-dialog-fields',
            desc: '在「忍界大战」弹窗的自动进入忍界大战下方新增忍战自动报名与通灵兽自动预约选项',
            hint: 'name="formation"',
            check: t => t.includes('name="autoSignUp"') && t.includes('name="autoBookBeast"'),
            apply: t => replaceRegexOnce(
              t,
              /(\$\{isWar\?`<label>[^\n]*?<select name="formation">[^\n]*?<\/select><\/label>)/,
              (_m, line) => [
                line,
                '    <label><input type="checkbox" name="autoSignUp">自动报名忍界大战（周一 00:00～周三 19:30）</label>',
                '    <label><input type="checkbox" name="autoBookBeast">自动预约通灵兽抓捕（周二约周三 18:00 · 周五约周六 18:00）</label>',
                '    <label>通灵预约难度<select name="beastDifficulty"><option value="auto">自动（按组织已解锁最高难度）</option><option value="hard">困难</option><option value="normal">普通</option></select></label>',
                '    <p>报名与预约仅走后台协议，不打断托管；忍战报名需首领/高层，通灵预约需首领/高层/通灵使（游戏协议固定约明日 18:00，故周二自动约周三、周五自动约周六；已报/已约或无权限自动跳过）。</p>',
              ].join('\n'),
              'dp-war-dialog-fields'
            ),
          },
          {
            id: 'dp-war-dialog-bind',
            desc: '绑定忍战报名与通灵预约表单初值与提交参数',
            check: t => t.includes('fields.autoSignUp.checked=!!config.autoSignUp'),
            apply: t => replaceOnce(
              t,
              [
                '   fields.timedEnabled.checked=enabled;',
                '   if(isWar)fields.formation.value=String(config.formation);',
              ].join('\n'),
              [
                '   fields.timedEnabled.checked=enabled;',
                '   if(isWar){',
                '    fields.formation.value=String(config.formation);',
                '    if(fields.autoSignUp)fields.autoSignUp.checked=!!config.autoSignUp;',
                '    if(fields.autoBookBeast)fields.autoBookBeast.checked=!!config.autoBookBeast;',
                "    if(fields.beastDifficulty)fields.beastDifficulty.value=config.beastDifficulty||'auto';",
                '   }',
              ].join('\n'),
              'dp-war-dialog-bind'
            ),
          },
          {
            id: 'dp-war-dialog-save',
            desc: '提交 saveWar 时携带 autoSignUp、autoBookBeast 与 beastDifficulty',
            check: t => t.includes('payload.autoSignUp=!!fields.autoSignUp.checked'),
            apply: t => replaceOnce(
              t,
              '     if(isWar)payload.formation=Number(fields.formation.value);',
              [
                '     if(isWar){',
                '      payload.formation=Number(fields.formation.value);',
                '      if(fields.autoSignUp)payload.autoSignUp=!!fields.autoSignUp.checked;',
                '      if(fields.autoBookBeast)payload.autoBookBeast=!!fields.autoBookBeast.checked;',
                '      if(fields.beastDifficulty)payload.beastDifficulty=fields.beastDifficulty.value;',
                '     }',
              ].join('\n'),
              'dp-war-dialog-save'
            ),
          },
        ],
      },
    ];
  },
};
