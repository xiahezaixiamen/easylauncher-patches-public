'use strict';
const { randomBytes } = require('crypto');

const DAY_MS = 86400000;
const TZ_OFFSET = 28800000; // UTC+8 Beijing
const PERMANENT_DENY_RE = /权限|首领|高层|通灵使|已报名|已预约|重复|不可|无资格|资格|等级|人数|未加入|不存在|已满|上限|已结束|跨服/;

function beijingInfo(now) {
  const shifted = now + TZ_OFFSET;
  const d = new Date(shifted);
  const dow = d.getUTCDay(); // 0=Sun, 1=Mon ... 6=Sat
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  const dateStr = d.toISOString().slice(0, 10);
  const midnightShifted = Math.floor(shifted / DAY_MS) * DAY_MS;
  const daysFromMon = dow === 0 ? 6 : dow - 1;
  const weekKey = new Date(midnightShifted - daysFromMon * DAY_MS).toISOString().slice(0, 10);
  const nextMidnightMs = (midnightShifted + DAY_MS) - TZ_OFFSET - now;
  return { dow, minute, dateStr, weekKey, nextMidnightMs };
}

function isGvgSignUpWindow(info) {
  // Monday 00:00 ~ Wednesday 19:30 Beijing time
  return info.dow === 1 || info.dow === 2 || (info.dow === 3 && info.minute < 1170);
}

function isBeastBookDay(info) {
  // Official protocol always books tomorrow 18:00:
  // Tuesday -> Wednesday 18:00, Friday -> Saturday 18:00
  return info.dow === 2 || info.dow === 5;
}

function formatBookingTime(unixSec) {
  if (!unixSec || unixSec <= 0) return '';
  const d = new Date(unixSec * 1000 + TZ_OFFSET);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const weeks = ['日', '一', '二', '三', '四', '五', '六'];
  return `${mm}月${dd}日(周${weeks[d.getUTCDay()]}) ${hh}:${mi}`;
}

function invokeGuildSignup(action, token, arg) {
  const movies = Array.from(document.querySelectorAll('embed,object')).filter(m => typeof m.easyGuildSignup === 'function');
  if (movies.length !== 1) return { status: 'unsupported' };
  try {
    return JSON.parse(movies[0].easyGuildSignup(action, token, arg));
  } catch (_) {
    return { status: 'unsupported' };
  }
}

async function bridge(c, context, action, token = '', arg = '') {
  const args = [String(action), String(token), String(arg)].map(x => JSON.stringify(x)).join(',');
  const res = await c.api.sendCommand('Runtime.evaluate', {
    contextId: context,
    returnByValue: true,
    expression: '(' + invokeGuildSignup.toString() + ')(' + args + ')',
  });
  return res.result?.value || { status: 'unsupported' };
}

const occupied = new Set();

class GuildSignup {
  constructor(controller, clock = { now: Date.now, setTimeout, clearTimeout }, call = bridge) {
    this.c = controller;
    this.clock = clock;
    this.call = call;
    this.run = null;
    this.timer = null;
  }

  get message() {
    return this.run?.message || '';
  }

  update(enabled) {
    const profile = this.c.dailyQueue.profile;
    const cfg = profile && profile.store.war(profile.key);
    if (!enabled || !profile || !this.c.loginConfirmed || this.c.stopped || (!cfg?.autoSignUp && !cfg?.autoBookBeast)) {
      this.stop();
      return;
    }
    if (this.run?.profile === profile) {
      this.clock.clearTimeout(this.timer);
      this.schedule(this.run, 1500);
      return;
    }
    this.stop();
    this.run = { profile, gvgFails: 0, beastFails: 0, noGuildChecks: 0, lastReport: '', message: '' };
    this.schedule(this.run, 3000);
  }

  stop() {
    if (!this.run) return;
    this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.run = null;
  }

  schedule(run, ms) {
    if (this.run !== run) return;
    const clamped = Math.max(1000, Math.min(ms, 30 * 60 * 1000));
    this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => this.tick(run), clamped);
    this.timer?.unref?.();
  }

  async tick(run) {
    if (!run || run !== this.run) return;
    const c = this.c;
    const q = c.dailyQueue;
    const { profile } = run;
    const { store, key } = profile;
    if (!c.loginConfirmed || c.stopped || q.profile !== profile) return this.stop();

    const cfg = store.war(key);
    if (!cfg.autoSignUp && !cfg.autoBookBeast) return this.stop();

    const now = this.clock.now();
    const info = beijingInfo(now);
    const rec = store.guildSignupRecord(key) || {};

    const gvgDue = cfg.autoSignUp && isGvgSignUpWindow(info) && !(rec.gvgWeek === info.weekKey && rec.gvgDone);
    const beastDue = cfg.autoBookBeast && isBeastBookDay(info) && !(rec.beastSlot === info.dateStr && rec.beastDone);

    if (!gvgDue && !beastDue) {
      // Sleep until next Beijing midnight (clamped to <= 30 min)
      return this.schedule(run, Math.max(60000, info.nextMidnightMs + 5000));
    }

    if (occupied.has(key)) return this.schedule(run, 5000);
    occupied.add(key);

    let nextDelay = 10 * 60 * 1000;
    const report = (prefix, msg, kind = 'info', dedupe = false) => {
      if (this.run !== run) return;
      const full = prefix + '：' + msg;
      run.message = full;
      if (dedupe && run.lastReport === full) return;
      run.lastReport = full;
      q.add(full, kind);
      c.log(full);
    };

    try {
      const [context] = c.readyContexts;
      const valid = () => this.run === run && q.profile === profile && c.loginConfirmed && !c.stopped &&
        c.readyContexts.size === 1 && c.readyContexts.has(context) && c.hasAuthenticatedPlayer();
      if (!valid()) { nextDelay = 15000; return; }

      const wait = ms => new Promise(resolve => this.clock.setTimeout(resolve, ms));
      const rpc = async (action, arg = '') => {
        const token = randomBytes(10).toString('hex');
        if (!valid()) return { status: 'aborted' };
        let res = await this.call(c, context, action, token, arg);
        for (let i = 0; i < 24 && res?.status === 'pending'; i++) {
          await wait(500);
          if (!valid()) return { status: 'aborted' };
          res = await this.call(c, context, 'poll', token, '');
        }
        return res || { status: 'unsupported' };
      };

      const readyRes = await this.call(c, context, 'ready', '', '');
      if (!valid()) return;
      if (readyRes?.status !== 'ok' || !readyRes.ready) {
        nextDelay = 15000;
        return;
      }

      if (!readyRes.hasGuild) {
        run.noGuildChecks = (run.noGuildChecks || 0) + 1;
        if (run.noGuildChecks < 2) {
          nextDelay = 15000;
          return;
        }
        const patch = {};
        if (gvgDue) {
          patch.gvgWeek = info.weekKey; patch.gvgDone = true; patch.gvgResult = '未加入组织';
          report('忍界大战报名', '角色未加入组织，本周跳过');
        }
        if (beastDue) {
          patch.beastSlot = info.dateStr; patch.beastDone = true; patch.beastResult = '未加入组织';
          report('通灵兽抓捕预约', '角色未加入组织，今日跳过');
        }
        store.recordGuildSignup(key, patch);
        nextDelay = Math.max(60000, info.nextMidnightMs + 5000);
        return;
      }
      run.noGuildChecks = 0;

      // 1. 忍界大战自动报名（周一 00:00 ～ 周三 19:30）
      if (gvgDue) {
        const qRes = await rpc('gvgQuery');
        if (!valid()) return;
        if (qRes.status === 'ok') {
          if (qRes.hasGuild === false) {
            store.recordGuildSignup(key, { gvgWeek: info.weekKey, gvgDone: true, gvgResult: '未加入组织' });
            report('忍界大战报名', '角色未加入组织，本周跳过');
          } else if (qRes.cross === 1) {
            store.recordGuildSignup(key, { gvgWeek: info.weekKey, gvgDone: true, gvgResult: '已入选跨服忍战' });
            report('忍界大战报名', '组织已入选跨服忍界大战，无需报名普通忍战');
          } else if (qRes.signUpFlag === 1) {
            store.recordGuildSignup(key, { gvgWeek: info.weekKey, gvgDone: true, gvgResult: '已报名' });
            report('忍界大战报名', '组织本周已完成忍界大战报名');
          } else if (!qRes.isSignUp) {
            report('忍界大战报名', '服务端暂未进入报名阶段，5 分钟后复查', 'info', true);
            nextDelay = Math.min(nextDelay, 5 * 60 * 1000);
          } else {
            const sRes = await rpc('gvgSignUp');
            if (!valid()) return;
            if (sRes.status === 'ok') {
              run.gvgFails = 0;
              store.recordGuildSignup(key, { gvgWeek: info.weekKey, gvgDone: true, gvgResult: '报名成功' });
              report('忍界大战报名', '已自动报名本周忍界大战', 'success');
            } else if (sRes.status === 'denied') {
              const msg = sRes.message || ('错误码 ' + sRes.code);
              run.gvgFails++;
              if (PERMANENT_DENY_RE.test(msg) || run.gvgFails >= 3) {
                store.recordGuildSignup(key, { gvgWeek: info.weekKey, gvgDone: true, gvgResult: msg });
                report('忍界大战报名', '未报名（' + msg + '），本周不再重试');
              } else {
                report('忍界大战报名', '报名未确认（' + msg + '），稍后重试', 'info', true);
              }
            } else {
              run.gvgFails++;
              report('忍界大战报名', (sRes.message || '报名通信异常') + '，稍后重试', 'info', true);
            }
          }
        } else {
          run.gvgFails++;
          if (run.gvgFails >= 5) {
            store.recordGuildSignup(key, { gvgWeek: info.weekKey, gvgDone: true, gvgResult: qRes.message || '查询失败' });
            report('忍界大战报名', '多次查询失败（' + (qRes.message || '协议不可用') + '），本周暂停');
          } else {
            nextDelay = Math.min(nextDelay, 60000);
          }
        }
      }

      // 2. 通灵兽抓捕自动预约（周二约周三 18:00 · 周五约周六 18:00）
      if (beastDue && valid()) {
        const targetLabel = info.dow === 2 ? '周三 18:00' : '周六 18:00';
        const bqRes = await rpc('beastQuery');
        if (!valid()) return;
        if (bqRes.status === 'ok') {
          const refSec = Number(bqRes.serverTime) > 0 ? Number(bqRes.serverTime) : Math.floor(now / 1000);
          const hasActiveBooking = Number(bqRes.bookingTime) > refSec;
          if (bqRes.hasGuild === false) {
            store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: '未加入组织' });
            report('通灵兽抓捕预约', '角色未加入组织，今日跳过');
          } else if (hasActiveBooking) {
            const when = formatBookingTime(bqRes.bookingTime) || targetLabel;
            store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: '已预约 ' + when });
            report('通灵兽抓捕预约', '组织已预约 ' + when + '，跳过重复预约');
          } else if (bqRes.remainder <= 0) {
            store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: '本周次数已用完' });
            report('通灵兽抓捕预约', '本周组织通灵兽抓捕次数已用完，跳过');
          } else if (!bqRes.canBook) {
            store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: '无预约权限' });
            report('通灵兽抓捕预约', '当前职位无预约权限（需首领/高层/通灵使），今日跳过');
          } else {
            const diff = cfg.beastDifficulty === 'hard'
              ? 2
              : cfg.beastDifficulty === 'normal'
                ? 1
                : Math.max(1, Number(bqRes.maxDifficulty) || 1);
            const diffLabel = diff === 2 ? '困难' : '普通';
            const setRes = await rpc('beastBook', String(diff));
            if (!valid()) return;
            if (setRes.status === 'ok') {
              run.beastFails = 0;
              const actualDiff = setRes.difficulty === 2 ? '困难' : (setRes.difficulty === 1 ? '普通' : diffLabel);
              const bookedWhen = formatBookingTime(setRes.bookingTime) || targetLabel;
              store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: '已预约 ' + bookedWhen + '（' + actualDiff + '）' });
              report('通灵兽抓捕预约', '已自动预约 ' + bookedWhen + '（' + actualDiff + '难度）', 'success');
            } else if (setRes.status === 'denied') {
              const msg = setRes.message || ('错误码 ' + setRes.code);
              run.beastFails++;
              if (PERMANENT_DENY_RE.test(msg) || run.beastFails >= 3) {
                store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: msg });
                report('通灵兽抓捕预约', '未预约（' + msg + '），今日不再重试');
              } else {
                report('通灵兽抓捕预约', '预约未确认（' + msg + '），稍后重试', 'info', true);
              }
            } else {
              run.beastFails++;
              report('通灵兽抓捕预约', (setRes.message || '预约通信异常') + '，稍后重试', 'info', true);
            }
          }
        } else {
          run.beastFails++;
          if (run.beastFails >= 5) {
            store.recordGuildSignup(key, { beastSlot: info.dateStr, beastDone: true, beastResult: bqRes.message || '查询失败' });
            report('通灵兽抓捕预约', '多次查询失败（' + (bqRes.message || '协议不可用') + '），今日暂停');
          } else {
            nextDelay = Math.min(nextDelay, 60000);
          }
        }
      }

      // If both due items are now done, sleep until next Beijing midnight
      const afterRec = store.guildSignupRecord(key) || {};
      const stillGvg = cfg.autoSignUp && isGvgSignUpWindow(info) && !(afterRec.gvgWeek === info.weekKey && afterRec.gvgDone);
      const stillBeast = cfg.autoBookBeast && isBeastBookDay(info) && !(afterRec.beastSlot === info.dateStr && afterRec.beastDone);
      if (!stillGvg && !stillBeast) {
        nextDelay = Math.max(60000, info.nextMidnightMs + 5000);
      }
    } catch (_) {
      nextDelay = 60000;
    } finally {
      occupied.delete(key);
      if (this.run === run) this.schedule(run, nextDelay);
    }
  }
}

module.exports = { GuildSignup, beijingInfo, isGvgSignUpWindow, isBeastBookDay, formatBookingTime };
