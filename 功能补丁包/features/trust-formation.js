'use strict';
const fs = require('fs');
const path = require('path');

module.exports = {
  id: 'trust-formation',
  name: '托管前切换编队',
  desc: '进入游戏托管前自动切换到指定编队',
  markerFile: 'src/main/trust-formation.js',
  shared: [],
  files: [
    'src/main/trust-formation.js',
  ],
  patches(pkgRoot, { replaceOnce }) {
    const TRUST_FORMATION_CSS = fs.readFileSync(
      path.join(pkgRoot, 'styles', 'trust-formation.css'),
      'utf8'
    ).replace(/\r\n/g, '\n').trimEnd();

    return [
      {
        file: 'src/main/trusteeship.js',
        hunks: [
          {
            id: 'trust-enhance-formation',
            desc: '挂载托管前切换编队能力（切队失败记录日志后继续进入托管）',
            hint: 'module.exports={Trusteeship};',
            check: t => t.includes("require('./trust-formation').enhanceTrusteeship(Trusteeship)"),
            apply: t => replaceOnce(
              t,
              'module.exports={Trusteeship};',
              "require('./trust-formation').enhanceTrusteeship(Trusteeship);\nmodule.exports={Trusteeship};",
              'trust-enhance-formation'
            ),
          },
        ],
      },
      {
        file: 'src/main/daily-queue.js',
        hunks: [
          {
            id: 'dq-trust-formation-import',
            desc: '引入托管前编队校验函数',
            hint: "require('../shared/daily-tasks')",
            check: t => t.includes("require('./trust-formation')"),
            apply: t => replaceOnce(
              t,
              "const catalog=require('../shared/daily-tasks');",
              "const catalog=require('../shared/daily-tasks');\nconst {normalizeTrustFormation,safeTrustFormation}=require('./trust-formation');",
              'dq-trust-formation-import'
            ),
          },
          {
            id: 'dq-trust-formation-state',
            desc: '在 DailyQueue 中保存、读取与下发 trustFormation',
            hint: 'this.trustAfter=false;',
            check: t => t.includes('trustFormation:this.trustFormation') && t.includes('normalizeTrustFormation(trustFormation)'),
            apply: t => {
              let next = replaceOnce(
                t,
                '  this.trustAfter=false;',
                '  this.trustAfter=false;this.trustFormation=0;',
                'dq-tf-init'
              );
              next = replaceOnce(
                next,
                'trustAfter:this.trustAfter,activity:this.activity',
                'trustAfter:this.trustAfter,trustFormation:this.trustFormation,activity:this.activity',
                'dq-tf-state'
              );
              next = replaceOnce(
                next,
                '  this.setPlan(items,selected.options?.trustAfter===true);',
                '  this.setPlan(items,selected.options?.trustAfter===true,safeTrustFormation(selected.options?.trustFormation));',
                'dq-tf-load'
              );
              next = replaceOnce(
                next,
                ' setPlan(items,trustAfter){\n  this.trustAfter=trustAfter;',
                ' setPlan(items,trustAfter,trustFormation=0){\n  this.trustAfter=trustAfter;this.trustFormation=safeTrustFormation(trustFormation);',
                'dq-tf-setplan'
              );
              next = replaceOnce(
                next,
                ' save(items,trustAfter=this.trustAfter,expectedId){\n  if(typeof trustAfter!==\'boolean\')throw Error(\'无效的完成后托管设置\');\n  if(this.active || this.stopping)throw Error(\'请先停止队列再修改任务\');\n  this.checkSelection(expectedId);\n  const next=normalizeItems(items);\n  if(this.profile){\n   const {activeId,configurations}=this.profileData;\n   const data={activeId,configurations:configurations.map(config=>config.id===activeId?{...config,items:next,options:{...config.options,trustAfter}}:config)};\n   this.profile.store.writeProfile(this.profile.key,data);\n   this.profileData=data;\n  }\n  this.setPlan(next,trustAfter);\n  return this.state();\n }',
                ' save(items,trustAfter=this.trustAfter,expectedId,trustFormation=this.trustFormation){\n  if(typeof trustAfter!==\'boolean\')throw Error(\'无效的完成后托管设置\');\n  const nextFormation=normalizeTrustFormation(trustFormation);\n  if(this.active || this.stopping)throw Error(\'请先停止队列再修改任务\');\n  this.checkSelection(expectedId);\n  const next=normalizeItems(items);\n  if(this.profile){\n   const {activeId,configurations}=this.profileData;\n   const data={activeId,configurations:configurations.map(config=>config.id===activeId?{...config,items:next,options:{...config.options,trustAfter,trustFormation:nextFormation}}:config)};\n   this.profile.store.writeProfile(this.profile.key,data);\n   this.profileData=data;\n  }\n  this.setPlan(next,trustAfter,nextFormation);\n  return this.state();\n }',
                'dq-tf-save'
              );
              return next;
            },
          },
          {
            id: 'dq-trust-formation-run',
            desc: '队列完成后将托管前编队与运行动态回调传给 Trusteeship，并同步状态提示',
            hint: 'this.services.trusteeship.start()',
            check: t => t.includes('formation:this.trustFormation') && t.includes('s.summary && s.summary!==this.summary'),
            apply: t => {
              let next = replaceOnce(
                t,
                "    this.summary='正在进入游戏托管';this.add(this.summary,'running');\n    try{await this.services.trusteeship.start();if(!this.active || epoch!==this.epoch)return;this.waitForTrust(epoch);}",
                "    this.summary=this.trustFormation?'正在切换托管前编队（编队 '+this.trustFormation+'）':'正在进入游戏托管';this.add(this.summary,'running');\n    try{await this.services.trusteeship.start({formation:this.trustFormation,onLog:(msg,kind='info')=>this.add(msg,kind)});if(!this.active || epoch!==this.epoch)return;this.waitForTrust(epoch);}",
                'dq-tf-start'
              );
              next = replaceOnce(
                next,
                '  if(s.active || s.stopping){this.schedule(()=>this.waitForTrust(epoch));return;}',
                '  if(s.active || s.stopping){if(s.summary && s.summary!==this.summary){this.summary=s.summary;this.revision++;}this.schedule(()=>this.waitForTrust(epoch));return;}',
                'dq-tf-wait'
              );
              return next;
            },
          },
        ],
      },
      {
        file: 'src/main/daily-copy.js',
        hunks: [
          {
            id: 'dc-trust-formation-copy',
            desc: '复制配置与保存公共模板时保留托管前编队设置',
            hint: 'trustAfter:source.options?.trustAfter===true',
            check: t => t.includes('trustFormation:require(\'./trust-formation\').safeTrustFormation'),
            apply: t => replaceOnce(
              t,
              'return {items,options:{trustAfter:source.options?.trustAfter===true}};',
              "return {items,options:{trustAfter:source.options?.trustAfter===true,trustFormation:require('./trust-formation').safeTrustFormation(source.options?.trustFormation)}};",
              'dc-trust-formation-copy'
            ),
          },
        ],
      },
      {
        file: 'src/main/application.js',
        hunks: [
          {
            id: 'app-dq-save-trust-formation',
            desc: 'daily-queue save IPC 透传 payload.trustFormation',
            hint: "if (action === 'save') return queue.save(",
            check: t => t.includes('payload?.trustFormation'),
            apply: t => replaceOnce(
              t,
              "if (action === 'save') return queue.save(payload?.items,payload?.trustAfter,payload?.expectedId);",
              "if (action === 'save') return queue.save(payload?.items,payload?.trustAfter,payload?.expectedId,payload?.trustFormation);",
              'app-dq-save-trust-formation'
            ),
          },
        ],
      },
      {
        file: 'src/renderer/daily-panel.js',
        hunks: [
          {
            id: 'dp-trust-formation-ui',
            desc: '在「完成后进入游戏托管」旁添加托管前编队下拉框（未勾托管时灰显禁用）',
            hint: 'class="daily-trust-option"',
            check: t => t.includes('class="daily-trust-formation-select"'),
            apply: t => {
              let next = replaceOnce(
                t,
                '     <label class="daily-trust-option" title="使用游戏内已配置的托管项目；当日首次托管可能消耗1张已有托管卡，不自动购买。"><input type="checkbox" class="daily-trust"> 完成后进入游戏托管</label>',
                '     <div class="daily-trust-row"><label class="daily-trust-option" title="使用游戏内已配置的托管项目；当日首次托管可能消耗1张已有托管卡，不自动购买。"><input type="checkbox" class="daily-trust"> 完成后进入游戏托管</label><label class="daily-trust-formation" title="开启「完成后进入游戏托管」后，进入托管前自动切换到所选编队；切队失败会记录日志并继续进入托管。"><span>托管前编队</span><select class="daily-trust-formation-select" aria-label="托管前编队">${Array.from({length:9},(_,i)=>\'<option value="\'+i+\'">\'+(i?\'编队 \'+i:\'当前编队\')+\'</option>\').join(\'\')}</select></label></div>',
                'dp-tf-html'
              );
              next = replaceOnce(
                next,
                "   query('.daily-trust').checked=!!state?.trustAfter;query('.daily-trust').disabled=!canEdit;",
                "   query('.daily-trust').checked=!!state?.trustAfter;query('.daily-trust').disabled=!canEdit;\n   const trustFormSelect=query('.daily-trust-formation-select'),trustFormWrap=query('.daily-trust-formation');\n   if(trustFormSelect){const tfDisabled=!canEdit || !state?.trustAfter;trustFormSelect.value=String(Number.isInteger(state?.trustFormation)?state.trustFormation:0);trustFormSelect.disabled=tfDisabled;trustFormWrap?.classList.toggle('is-disabled',tfDisabled);}",
                'dp-tf-render'
              );
              next = replaceOnce(
                next,
                "  function save(items,trustAfter=!!state?.trustAfter){return command('save',{items,trustAfter,expectedId:state?.configurationId});}",
                "  function save(items,trustAfter=!!state?.trustAfter,trustFormation=Number.isInteger(state?.trustFormation)?state.trustFormation:0){return command('save',{items,trustAfter,trustFormation,expectedId:state?.configurationId});}",
                'dp-tf-save'
              );
              next = replaceOnce(
                next,
                "   if(control.classList.contains('daily-trust')){save(state.items,control.checked);return;}",
                "   if(control.classList.contains('daily-trust')){save(state.items,control.checked);return;}\n   if(control.classList.contains('daily-trust-formation-select')){save(state.items,!!state?.trustAfter,Number(control.value));return;}",
                'dp-tf-change'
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
            id: 'css-trust-formation',
            desc: '注入托管前编队下拉框样式（对齐经典/玻璃态主题）',
            hint: '.daily-trust-option{',
            check: t => t.includes('.daily-trust-formation-select'),
            apply: t => replaceOnce(
              t,
              '.daily-trust-option{',
              `${TRUST_FORMATION_CSS}\n.daily-trust-option{`,
              'css-trust-formation'
            ),
          },
        ],
      },
    ];
  },
};
