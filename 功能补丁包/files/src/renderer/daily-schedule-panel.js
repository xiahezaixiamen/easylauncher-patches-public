'use strict';
// 入口来自工具栏或自动日常，始终绑定打开时的游戏页和角色。
window.EasyDailySchedulePanel = (() => {
  const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const order = [1,2,3,4,5,6,0];
  let current = null;

  function close() {
    if (!current) return;
    current.overlay.remove();
    current.onClose?.();
    current = null;
  }

  function open({ guestId, invoke, onClose }) {
    close();
    const overlay = document.createElement('div');
    overlay.className = 'daily-info-overlay sd-overlay';
    overlay.innerHTML = `<section class="daily-info-dialog scheduled-daily" role="dialog" aria-modal="true" aria-labelledby="scheduleTitle">
      <header><h3 id="scheduleTitle">本页日常定时</h3><button type="button" class="daily-close" data-close aria-label="关闭定时执行">×</button></header>
      <div class="sd-role"><span data-role>正在读取角色…</span>
        <button type="button" role="switch" data-page aria-label="本页日常定时" aria-checked="false" disabled><span></span><i></i></button>
      </div>
      <p data-hint>按电脑本地时间执行，提前 3 分钟提醒。请保持角色在线。</p>
      <form data-form>
        <div class="sd-fields">
          <label>执行时间<input type="time" data-time required value="08:00"></label>
          <label>日常配置<select data-config></select></label>
        </div>
        <div class="sd-day-title">重复日期</div>
        <div class="sd-week" data-days role="group" aria-label="重复日期"></div>
        <div class="sd-submit"><span role="status" data-msg></span><button type="button" data-cancel hidden>取消修改</button><button class="sd-primary" type="submit" disabled>添加计划</button></div>
      </form>
      <section class="sd-section"><h4>本页计划 <span data-count></span></h4><div data-list></div></section>
    </section>`;
    const list = overlay.querySelector('[data-list]');
    const form = overlay.querySelector('[data-form]');
    const configSelect = overlay.querySelector('[data-config]');
    const message = overlay.querySelector('[data-msg]');
    const pageSwitch = overlay.querySelector('[data-page]');
    const submit = form.querySelector('button[type="submit"]');
    const cancel = form.querySelector('[data-cancel]');
    const timeInput = form.querySelector('[data-time]');
    let state = null, busy = false, editing = null;

    overlay.querySelector('[data-days]').innerHTML = order.map(day =>
      `<label><input type="checkbox" data-day="${day}" ${day >= 1 && day <= 5 ? 'checked' : ''}><span>${DAY_NAMES[day]}</span></label>`).join('');

    function showMessage(text) { message.textContent = text || ''; }

    function edit(job) {
      editing = job;
      cancel.hidden = !job;
      submit.textContent = job ? '保存修改' : '添加计划';
      timeInput.value = job ? job.time : '08:00';
      configSelect.value = job ? job.configurationId : state.activeConfigurationId;
      for (const input of form.querySelectorAll('[data-day]')) {
        input.checked = job ? job.days.includes(Number(input.dataset.day)) : input.defaultChecked;
      }
      showMessage('');
      if (job) timeInput.focus();
    }

    function render() {
      const jobs = state?.jobs || [];
      const key = state?.currentProfileKey;
      const enabled = !!state?.pageEnabled;
      overlay.querySelector('[data-role]').textContent = key ? '当前角色 · ' + key.replace(':', ' / 区服 ') : '当前页未进入角色';
      pageSwitch.disabled = busy || !key;
      pageSwitch.setAttribute('aria-checked', String(enabled));
      pageSwitch.querySelector('span').textContent = enabled ? '已开启' : '已暂停';
      overlay.querySelector('[data-hint]').textContent = !key ? '进入角色后即可设置本页定时。' : enabled
        ? '按电脑本地时间执行，提前 3 分钟提醒。请保持角色在线。'
        : '本页已暂停自动执行和提醒，仍可手动执行。其他页面不受影响。';
      overlay.querySelector('[data-count]').textContent = jobs.length + ' 条';
      list.innerHTML = jobs.map(job => {
        const days = order.filter(d => job.days?.includes(d));
        const repeat = days.length === 7 ? '每天' : days.join() === '1,2,3,4,5' ? '工作日' : days.join() === '6,0' ? '周末' : days.map(day => DAY_NAMES[day]).join('、');
        const result = job.lastResult;
        const name = state.configurations.find(c => c.id === job.configurationId)?.name;
        const id = escape(job.id);
        return `<div class="sd-job">
          <div class="sd-job-main"><strong>${escape(job.time)}</strong>
            <div class="sd-ident"><b>${escape(name || (job.configurationName || '原配置') + '（已删除）')}</b>
            <p>${escape(repeat)}</p></div>
            <div class="sd-job-actions">
              <button type="button" data-toggle="${id}" aria-pressed="${!!job.enabled}" ${name ? '' : 'disabled'}>${job.enabled ? '已启用' : '已停用'}</button>
              <button type="button" data-edit="${id}">修改</button>
              <button type="button" data-run="${id}" ${name ? '' : 'disabled'}>立即执行</button>
              <button type="button" data-remove="${id}">删除</button>
            </div>
          </div>
          <p class="sd-result">${result ? '最近一次 · ' + escape(result.message) : '尚未执行'}</p>
        </div>`;
      }).join('') || '<p class="sd-empty">暂无计划。选择时间、配置和星期后，点击「添加计划」。</p>';
      const configurations = state?.configurations || [];
      const previous = configSelect.value;
      configSelect.innerHTML = configurations.map(item => `<option value="${escape(item.id)}">${escape(item.name)}</option>`).join('') || '<option value="">（请先进入角色）</option>';
      if (previous && configurations.some(item => item.id === previous)) configSelect.value = previous;
      else if (state?.activeConfigurationId) configSelect.value = state.activeConfigurationId;
      submit.disabled = busy || !configurations.length || !key;
    }

    async function refresh() {
      if (!current) return;
      try {
        state = await invoke('daily-schedule', 'list', guestId, {});
        render();
        if (state.lastError) showMessage(state.lastError);
        else if (!state.currentProfileKey || !state.authenticated) showMessage('当前标签页未进入角色，新建定时需先登录');
      } catch (error) {
        render();
        showMessage('读取定时计划失败：' + (error?.message || '未知错误'));
      }
    }

    async function send(action, payload, reset = false) {
      if (busy || !state?.currentProfileKey) return;
      busy = true; showMessage('处理中…');
      const expectedKey = state.currentProfileKey;
      submit.disabled = pageSwitch.disabled = true;
      try {
        await invoke('daily-schedule', action, guestId, { ...payload, expectedKey });
        const updated = await invoke('daily-schedule', 'list', guestId, {});
        if (updated.currentProfileKey !== expectedKey) throw Error('角色已切换，请重新打开定时面板');
        state = updated;
        if (reset) edit(null);
        else if (editing) editing = state.jobs.find(job => job.id === editing.id) || null;
        showMessage('');
      } catch (error) {
        showMessage(error?.message || '操作失败');
      } finally {
        busy = false;
        render();
      }
    }

    form.onsubmit = event => {
      event.preventDefault();
      const time = timeInput.value;
      const days = [...overlay.querySelectorAll('[data-day]:checked')].map(input => Number(input.dataset.day));
      if (!time) return showMessage('请选择时间');
      if (!days.length) return showMessage('请至少选择一个星期');
      if (!configSelect.value) return showMessage('请先选择配置');
      send('save', { id: editing?.id, time, days, configurationId: configSelect.value,
        enabled: editing?.enabled !== false, graceMinutes: editing?.graceMinutes }, true);
    };

    overlay.addEventListener('click', event => {
      if (event.target === overlay) return close();
      const button = event.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-close')) return close();
      if (busy) return;
      if (button === cancel) return edit(null);
      if (button.hasAttribute('data-page')) {
        send('setPage', { enabled: !state.pageEnabled });
        return;
      }
      const jobId = button.dataset.toggle || button.dataset.run || button.dataset.remove || button.dataset.edit;
      if (!jobId) return;
      const job = (state?.jobs || []).find(item => item.id === jobId);
      if (!job) return;
      if (button.hasAttribute('data-edit')) return edit(job);
      if (button.hasAttribute('data-toggle')) {
        send('save', { id: job.id, time: job.time, days: job.days, configurationId: job.configurationId, enabled: !job.enabled, graceMinutes: job.graceMinutes });
      } else if (button.hasAttribute('data-run')) {
        send('runNow', { id: job.id });
      } else {
        send('remove', { id: job.id }, editing?.id === job.id);
      }
    });

    overlay.addEventListener('keydown', event => {
      if (event.key === 'Tab') {
        event.stopPropagation();
        const controls = [...overlay.querySelectorAll('button:not(:disabled):not([hidden]),select,input')];
        const end = controls[controls.length - 1];
        if (event.target === (event.shiftKey ? controls[0] : end)) {
          event.preventDefault(); (event.shiftKey ? end : controls[0]).focus();
        }
      }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    });

    current = { overlay, onClose };
    const host = document.body.querySelector('.daily-overlay') || document.body.querySelector('.daily-page') || document.body;
    host.appendChild(overlay);
    overlay.querySelector('[data-close]').focus();
    refresh();
  }

  return { open, close, isOpen: () => !!current };
})();
