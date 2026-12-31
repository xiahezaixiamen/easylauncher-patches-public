'use strict';
// 定时执行：按时间自动启动某个角色已保存的自动日常配置。
// 按日常配置的角色键隔离计划和开关。不同角色同刻到期时各自检查自己的队列。
// 只做调度，不触碰游戏内逻辑；未登录、队列运行中、配置已删除时一律跳过并记录原因。
const fs = require('fs');
const crypto = require('crypto');
const { atomicWrite } = require('./settings');

const FORMAT = 2;
const TICK_MS = 15000;
const DEFAULT_GRACE_MINUTES = 2;
const NOTICE_MINUTES = 3;
const DAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad(value) { return String(value).padStart(2, '0'); }
function dayKey(date) { return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()); }
function minuteOf(date) { return date.getHours() * 60 + date.getMinutes(); }
function parseTime(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || '').trim());
  if (!match) throw new Error('时间格式必须为 HH:MM');
  return Number(match[1]) * 60 + Number(match[2]);
}
function safeMinute(value) {
  try { return parseTime(value); } catch (_) { return null; }
}

class DailyScheduler {
  constructor({ file, getDailyPlans = null, log = () => {}, getControllers, isEnabled = () => true, notify = () => {}, clock }) {
    this.file = file;
    this.getDailyPlans = typeof getDailyPlans === 'function' ? getDailyPlans : null;
    this.log = log;
    this.getControllers = getControllers;
    this.isEnabled = isEnabled;
    this.notify = notify;
    this.clock = clock || { now: () => Date.now(), setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: id => clearInterval(id) };
    this.jobs = [];
    this.pages = {};
    this.timer = null;
    this.ticking = false;
    this.firing = new Set();
    this.writeChain = Promise.resolve();
    this.lastError = '';
    this.read();
  }

  read() {
    try {
      const store = this.getDailyPlans ? this.getDailyPlans() : null;
      if (store && store.timed && typeof store.timed === 'object') {
        const jobs = [];
        const pages = {};
        let foundInStore = false;
        for (const [key, entry] of Object.entries(store.timed)) {
          if (!/^\d{4,12}:\d{1,8}$/.test(key) || !entry || typeof entry !== 'object') continue;
          const ds = entry.dailySchedule;
          if (!ds || typeof ds !== 'object') continue;
          foundInStore = true;
          if (typeof ds.enabled === 'boolean') pages[key] = { enabled: ds.enabled, updatedAt: Number(ds.updatedAt) || 0 };
          if (Array.isArray(ds.jobs)) {
            for (const job of ds.jobs) {
              if (job && typeof job === 'object') jobs.push({ ...job, profileKey: job.profileKey || key });
            }
          }
        }
        if (foundInStore) {
          this.jobs = jobs;
          this.pages = pages;
          return;
        }
      }
      if (!this.file || !fs.existsSync(this.file)) { this.jobs = []; this.pages = {}; return; }
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.jobs = Array.isArray(data && data.jobs) ? data.jobs.filter(job => job && typeof job === 'object') : [];
      this.pages = (data && data.pages && typeof data.pages === 'object') ? data.pages : {};
      if (store && (this.jobs.length || Object.keys(this.pages).length)) {
        this.write();
      }
    } catch (error) {
      this.jobs = [];
      this.pages = {};
      this.lastError = '定时计划读取失败：' + error.message;
      this.log(this.lastError);
    }
  }

  // 统一写入 daily-plans.json 的 timed[roleKey].dailySchedule；若日常存储不可用则回退独立文件。
  write() {
    this.writeChain = this.writeChain.then(() => {
      const store = this.getDailyPlans ? this.getDailyPlans() : null;
      if (store && typeof store.saveAll === 'function') {
        const nextTimed = { ...(store.timed || {}) };
        const roleKeys = new Set();
        for (const [key, entry] of Object.entries(nextTimed)) {
          if (/^\d{4,12}:\d{1,8}$/.test(key) && entry && entry.dailySchedule) roleKeys.add(key);
        }
        for (const job of this.jobs) {
          if (job && /^\d{4,12}:\d{1,8}$/.test(String(job.profileKey || ''))) roleKeys.add(String(job.profileKey));
        }
        for (const key of Object.keys(this.pages || {})) {
          if (/^\d{4,12}:\d{1,8}$/.test(key)) roleKeys.add(key);
        }
        for (const key of roleKeys) {
          const roleJobs = this.jobs.filter(job => job.profileKey === key).map(job => ({ ...job }));
          const page = this.pages[key];
          const enabled = page ? page.enabled !== false : true;
          const prevEntry = nextTimed[key] && typeof nextTimed[key] === 'object' ? { ...nextTimed[key] } : {};
          if (!roleJobs.length && enabled) {
            delete prevEntry.dailySchedule;
          } else {
            prevEntry.dailySchedule = {
              enabled,
              updatedAt: Number(page && page.updatedAt) || this.clock.now(),
              jobs: roleJobs
            };
          }
          if (Object.keys(prevEntry).length) nextTimed[key] = prevEntry;
          else delete nextTimed[key];
        }
        store.saveAll(store.plans, store.templates, nextTimed);
        this.lastError = '';
        return;
      }
      if (this.file) atomicWrite(this.file, JSON.stringify({ format: FORMAT, jobs: this.jobs, pages: this.pages }, null, 2));
      this.lastError = '';
    }).catch(error => {
      this.lastError = '定时计划保存失败：' + error.message;
      this.log(this.lastError);
    });
    return this.writeChain;
  }

  normalize(input = {}) {
    const time = String(input.time || '').trim();
    parseTime(time);
    const days = Array.isArray(input.days) ? [...new Set(input.days.map(Number))].sort((a, b) => a - b) : [];
    if (!days.length) throw new Error('请至少选择一个星期');
    if (days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('星期取值无效');
    const profileKey = String(input.profileKey || '').trim();
    if (!/^\d{4,12}:\d{1,8}$/.test(profileKey)) throw new Error('角色标识无效，请在已进入角色的标签页中新建定时');
    const configurationId = String(input.configurationId || '').trim();
    if (!configurationId) throw new Error('请选择要执行的配置');
    const grace = Number(input.graceMinutes);
    return {
      time, days, profileKey, configurationId,
      configurationName: String(input.configurationName || '').trim().slice(0, 40),
      enabled: input.enabled !== false,
      graceMinutes: Number.isInteger(grace) && grace >= 0 && grace <= 120 ? grace : DEFAULT_GRACE_MINUTES
    };
  }

  configName(job) {
    return job.configurationName || '配置 ' + String(job.configurationId || '').slice(0, 6);
  }

  pageEnabled(profileKey) {
    // 旧版 parallel 只控制同刻冲突，不能把未开启并行的旧计划当作停用。
    return !!profileKey && this.pages[profileKey]?.enabled !== false;
  }

  page(profileKey) {
    const enabled = this.pageEnabled(profileKey);
    const count = profileKey ? this.jobs.filter(job => job.profileKey === profileKey && job.enabled).length : 0;
    return { profileKey, enabled, count };
  }

  list(profileKey) {
    const now = new Date(this.clock.now());
    return {
      format: FORMAT,
      jobs: profileKey ? this.jobs.filter(job => job.profileKey === profileKey).map(job => ({ ...job })) : [],
      pageEnabled: this.pageEnabled(profileKey),
      now: now.getTime(),
      today: dayKey(now),
      minute: minuteOf(now),
      enabled: !!this.isEnabled(),
      noticeMinutes: NOTICE_MINUTES,
      lastError: this.lastError
    };
  }

  jobIndex(profileKey, id) {
    const index = this.jobs.findIndex(job => job.profileKey === profileKey && job.id === id);
    if (index < 0) throw new Error('本页定时计划不存在，请重新打开面板');
    return index;
  }

  save(profileKey, input = {}) {
    const job = this.normalize({ ...input, profileKey });
    const id = String(input.id || '').trim();
    if (id) {
      const index = this.jobIndex(profileKey, id);
      const old = this.jobs[index];
      this.jobs[index] = { ...old, ...job, lastFire: old.time === job.time ? old.lastFire : null };
    } else {
      this.jobs.push({ id: crypto.randomBytes(6).toString('hex'), ...job, lastFire: null, lastNotice: null, lastResult: null });
    }
    this.write();
  }

  remove(profileKey, id) {
    const index = this.jobIndex(profileKey, id);
    this.jobs.splice(index, 1);
    this.write();
  }

  setPage(profileKey, enabled) {
    const key = String(profileKey || '').trim();
    if (!/^\d{4,12}:\d{1,8}$/.test(key)) throw new Error('角色标识无效，请先进入角色');
    if (typeof enabled !== 'boolean') throw new Error('无效的定时开关');
    this.pages[key] = { ...this.pages[key], enabled, updatedAt: this.clock.now() };
    this.write();
  }

  runNow(profileKey, id, controller) {
    const job = this.jobs[this.jobIndex(profileKey, id)];
    return this.fire(job, 'manual', null, controller);
  }

  start() {
    if (this.timer) return;
    this.timer = this.clock.setInterval(() => this.tick(), TICK_MS);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (!this.timer) return;
    this.clock.clearInterval(this.timer);
    this.timer = null;
  }

  tick() {
    if (this.ticking) return;
    this.ticking = true;
    try { this.collect(); } finally { this.ticking = false; }
  }

  collect() {
    const now = new Date(this.clock.now());
    const minute = minuteOf(now), today = dayKey(now), weekday = now.getDay();
    const due = [];
    let noticed = false;
    for (const job of this.jobs) {
      if (!job.enabled || !this.pageEnabled(job.profileKey)) continue;
      const target = safeMinute(job.time);
      if (target === null) continue;
      const days = Array.isArray(job.days) ? job.days : [];
      // 零点后 3 分钟内的计划按次日的星期判断是否提醒。
      const noticeAt = (target - NOTICE_MINUTES + 1440) % 1440;
      const noticeDay = target < NOTICE_MINUTES ? (weekday + 1) % 7 : weekday;
      const noticeTag = today + 'T' + job.time;
      if (minute === noticeAt && days.includes(noticeDay) && job.lastNotice !== noticeTag && this.isEnabled()) {
        job.lastNotice = noticeTag;
        noticed = true;
        try {
          this.notify({
            title: NOTICE_MINUTES + ' 分钟后执行自动日常',
            body: '「' + this.configName(job) + '」· ' + job.profileKey
          });
        } catch (error) { this.log('桌面通知失败：' + error.message); }
      }

      if (!days.includes(weekday) || job.lastFire === today) continue;
      const grace = Number.isInteger(job.graceMinutes) ? job.graceMinutes : DEFAULT_GRACE_MINUTES;
      if (minute < target || minute > target + grace) continue;
      due.push(job);
    }
    if (noticed) this.write();
    for (const job of due) this.fire(job, 'timed', today);
  }

  async fire(job, source, today, currentController) {
    if (this.firing.has(job.id)) return;
    this.firing.add(job.id);
    const result = { at: this.clock.now(), ok: false, message: '' };
    try {
      if (!this.isEnabled()) {
        result.message = '自动日常总开关未开启，已跳过';
      } else {
        const controllers = currentController ? [currentController] : (this.getControllers() || []);
        const matches = controllers.filter(item => item?.dailyQueue?.profile?.key === job.profileKey);
        const controller = matches.find(item => item.hasAuthenticatedPlayer?.() !== false);
        if (!controller) {
          result.message = matches.length ? '角色尚未进入游戏，已跳过' : '角色未登录，已跳过';
        } else {
          const queue = controller.dailyQueue;
          const quiz = controller.meowQuiz?.state?.();
          if (quiz && (quiz.active || quiz.starting || quiz.stopping)) {
            result.message = '喵问答正在运行，已跳过';
            return;
          }
          const state = queue.state();
          if (state.active || state.stopping) {
            result.message = '该角色队列正在运行，已跳过';
          } else {
            const configuration = (state.configurations || []).find(item => item.id === job.configurationId);
            if (!configuration) {
              result.message = '原配置已删除，已跳过';
            } else {
              if (state.configurationId !== job.configurationId) {
                queue.configure('select', { id: job.configurationId, expectedId: state.configurationId });
              }
              queue.start(job.configurationId);
              result.ok = true;
              result.message = '已启动配置「' + configuration.name + '」';
            }
          }
        }
      }
    } catch (error) {
      result.message = '启动失败：' + (error && error.message ? error.message : '未知错误');
    } finally {
      job.lastResult = result;
      if (source === 'timed' && today) job.lastFire = today;
      this.write();
      this.log('[定时执行] ' + String(job.time || '') + ' ' + result.message);
      this.firing.delete(job.id);
    }
  }
}

module.exports = { DailyScheduler, DAY_NAMES, NOTICE_MINUTES };
