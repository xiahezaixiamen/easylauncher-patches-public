'use strict';

const ALLOWED_ESCORT_SPEEDS = Object.freeze([0, 1, 2, 4, 6, 10]);

function validPositiveRate(rate) {
  return typeof rate === 'number' && Number.isFinite(rate) && rate >= 0.5 && rate <= 20;
}

function formatRate(rate) {
  return Number.isFinite(rate) ? `${rate}x` : '1x';
}

class EscortSpeedCoordinator {
  constructor(options = {}) {
    this.getSpeed = options.getSpeed || (() => null);
    this.sendSpeeds = options.sendSpeeds || (() => {});
    this.getSpeedSchedule = options.getSpeedSchedule || (() => null);
    this.log = typeof options.log === 'function' ? options.log : () => {};
    this.globalActive = new Map();
    this.globalSaved = null;
    this.tabSaved = new Map();
    this.nextId = 1;
  }

  allocateId() {
    return this.nextId++;
  }

  activeScheduleRate() {
    try {
      const sched = this.getSpeedSchedule();
      if (!sched || typeof sched.describe !== 'function') return null;
      const desc = sched.describe();
      if (desc && desc.enabled && desc.status && desc.status.active && validPositiveRate(desc.status.desiredRate)) {
        return desc.status.desiredRate;
      }
    } catch (_) {}
    return null;
  }

  async _setRate(rate, guestId, isAlive) {
    const speed = this.getSpeed();
    if (!speed) throw new Error('变速组件尚未就绪');
    if (speed.mode === 'tab') {
      if (typeof isAlive === 'function' && !isAlive()) return false;
      await speed.set(rate, guestId);
    } else {
      await speed.set(rate);
    }
    try { this.sendSpeeds(); } catch (_) {}
    return true;
  }

  async applyEscort(sessionId, { guestId, isAlive, targetRate }) {
    if (!ALLOWED_ESCORT_SPEEDS.includes(targetRate) || targetRate === 0) {
      return { applied: false };
    }
    const speed = this.getSpeed();
    if (!speed) return { applied: false, error: '变速组件尚未就绪' };
    const mode = speed.mode === 'tab' ? 'tab' : 'global';
    if (mode === 'tab' && typeof isAlive === 'function' && !isAlive()) {
      return { applied: false, error: '标签页已关闭' };
    }
    const current = validPositiveRate(speed.getRate(guestId)) ? speed.getRate(guestId) : 1;
    const schedRate = this.activeScheduleRate();
    const fromSchedule = schedRate !== null && Math.abs(current - schedRate) < 1e-6;

    if (mode === 'global') {
      const wasEmpty = this.globalActive.size === 0;
      if (wasEmpty) {
        this.globalSaved = { rate: current, fromSchedule };
      }
      this.globalActive.set(sessionId, { targetRate });
      if (Math.abs(current - targetRate) < 1e-6) {
        return { applied: true, changed: false, mode, from: current, to: targetRate };
      }
      try {
        await this._setRate(targetRate, guestId, isAlive);
        return { applied: true, changed: true, mode, from: current, to: targetRate };
      } catch (err) {
        this.globalActive.delete(sessionId);
        if (this.globalActive.size === 0) this.globalSaved = null;
        return { applied: false, error: (err && err.message) || String(err) };
      }
    }

    const hadSaved = this.tabSaved.has(guestId);
    if (!hadSaved) {
      this.tabSaved.set(guestId, { rate: current, fromSchedule });
    }
    if (Math.abs(current - targetRate) < 1e-6) {
      return { applied: true, changed: false, mode, from: current, to: targetRate };
    }
    try {
      await this._setRate(targetRate, guestId, isAlive);
      return { applied: true, changed: true, mode, from: current, to: targetRate };
    } catch (err) {
      if (!hadSaved) this.tabSaved.delete(guestId);
      return { applied: false, error: (err && err.message) || String(err) };
    }
  }

  async enterRob(sessionId, { guestId, isAlive }) {
    const speed = this.getSpeed();
    if (!speed) return { ok: false, error: '变速组件尚未就绪' };
    const mode = speed.mode === 'tab' ? 'tab' : 'global';

    if (mode === 'global') {
      this.globalActive.delete(sessionId);
      if (this.globalActive.size === 0) this.globalSaved = null;
    } else {
      this.tabSaved.delete(guestId);
      if (typeof isAlive === 'function' && !isAlive()) {
        return { ok: true, changed: false, from: 1, to: 1 };
      }
    }

    const current = validPositiveRate(speed.getRate(guestId)) ? speed.getRate(guestId) : 1;
    if (Math.abs(current - 1) < 1e-6) {
      return { ok: true, changed: false, from: 1, to: 1 };
    }
    try {
      await this._setRate(1, guestId, isAlive);
      return { ok: true, changed: true, from: current, to: 1 };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  async ensureTab1xForRobAlt({ guestId, isAlive }) {
    const speed = this.getSpeed();
    if (!speed) return { ok: false };
    if (speed.mode === 'tab' && typeof isAlive === 'function' && !isAlive()) {
      return { ok: false };
    }
    const current = validPositiveRate(speed.getRate(guestId)) ? speed.getRate(guestId) : 1;
    if (Math.abs(current - 1) < 1e-6) {
      return { ok: true, changed: false, from: 1, to: 1 };
    }
    try {
      await this._setRate(1, guestId, isAlive);
      return { ok: true, changed: true, from: current, to: 1 };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  _computeRestoreTarget(saved) {
    const schedRate = this.activeScheduleRate();
    if (schedRate !== null) {
      return { target: schedRate, source: 'schedule' };
    }
    if (saved.fromSchedule) {
      return { target: 1, source: 'schedule-ended' };
    }
    return { target: validPositiveRate(saved.rate) ? saved.rate : 1, source: 'previous' };
  }

  async restoreEscort(sessionId, { guestId, isAlive, appliedMode }) {
    const speed = this.getSpeed();
    if (!speed) {
      this.globalActive.delete(sessionId);
      if (this.globalActive.size === 0) this.globalSaved = null;
      this.tabSaved.delete(guestId);
      return { restored: false };
    }
    const mode = speed.mode === 'tab' ? 'tab' : 'global';
    if (appliedMode && mode !== appliedMode) {
      this.globalActive.delete(sessionId);
      if (this.globalActive.size === 0) this.globalSaved = null;
      this.tabSaved.delete(guestId);
      return { restored: false, reason: 'mode-changed' };
    }

    if (mode === 'global') {
      this.globalActive.delete(sessionId);
      if (this.globalActive.size > 0) {
        const remaining = [...this.globalActive.values()][this.globalActive.size - 1];
        const current = validPositiveRate(speed.getRate(guestId)) ? speed.getRate(guestId) : 1;
        if (Math.abs(current - remaining.targetRate) >= 1e-6) {
          try { await this._setRate(remaining.targetRate, guestId, isAlive); } catch (_) {}
        }
        return { restored: false, deferred: true, to: remaining.targetRate };
      }
      const saved = this.globalSaved;
      this.globalSaved = null;
      if (!saved) return { restored: false };
      const { target, source } = this._computeRestoreTarget(saved);
      const current = validPositiveRate(speed.getRate(guestId)) ? speed.getRate(guestId) : 1;
      if (Math.abs(current - target) < 1e-6) {
        return { restored: true, changed: false, from: current, to: target, source };
      }
      try {
        await this._setRate(target, guestId, isAlive);
        return { restored: true, changed: true, from: current, to: target, source };
      } catch (err) {
        return { restored: false, error: (err && err.message) || String(err) };
      }
    }

    const saved = this.tabSaved.get(guestId);
    this.tabSaved.delete(guestId);
    if (!saved) return { restored: false };
    if (typeof isAlive === 'function' && !isAlive()) {
      return { restored: false, reason: 'tab-closed' };
    }
    const { target, source } = this._computeRestoreTarget(saved);
    const current = validPositiveRate(speed.getRate(guestId)) ? speed.getRate(guestId) : 1;
    if (Math.abs(current - target) < 1e-6) {
      return { restored: true, changed: false, from: current, to: target, source };
    }
    try {
      await this._setRate(target, guestId, isAlive);
      return { restored: true, changed: true, from: current, to: target, source };
    } catch (err) {
      return { restored: false, error: (err && err.message) || String(err) };
    }
  }
}

class EscortSpeedSession {
  constructor(context, options = {}) {
    this.coordinator = context.coordinator;
    this.guestId = context.guestId;
    this.isAlive = context.isAlive || (() => true);
    this.logFn = typeof options.log === 'function' ? options.log : (context.fileLog || (() => {}));
    this.targetRate = ALLOWED_ESCORT_SPEEDS.includes(options.rate) ? options.rate : 0;
    this.id = this.coordinator.allocateId();
    this.applied = false;
    this.appliedMode = null;
    this.inRob = false;
    this.closed = false;
    this.chain = Promise.resolve();
  }

  _enqueue(fn) {
    const next = this.chain.catch(() => {}).then(fn);
    this.chain = next;
    return next;
  }

  _emit(message) {
    try { this.logFn('押镖：' + message); } catch (_) {}
  }

  apply() {
    return this._enqueue(async () => {
      if (this.closed || this.inRob || this.applied || !this.targetRate) return;
      const res = await this.coordinator.applyEscort(this.id, {
        guestId: this.guestId,
        isAlive: this.isAlive,
        targetRate: this.targetRate,
      });
      if (res.applied) {
        this.applied = true;
        this.appliedMode = res.mode;
        if (res.changed) {
          this._emit(`已将押镖倍速切换为 ${formatRate(res.to)}`);
        }
      } else if (res.error) {
        this._emit(`押镖倍速切换失败（${res.error}），继续按当前倍速执行`);
      }
    });
  }

  enterRob() {
    return this._enqueue(async () => {
      if (this.closed || this.inRob) return;
      this.inRob = true;
      this.applied = false;
      const res = await this.coordinator.enterRob(this.id, {
        guestId: this.guestId,
        isAlive: this.isAlive,
      });
      if (res.ok && res.changed) {
        this._emit(`进入打劫阶段，已将倍速从 ${formatRate(res.from)} 恢复为 1x`);
      } else if (!res.ok && res.error) {
        this._emit(`进入打劫阶段恢复 1x 失败（${res.error}），请注意当前倍速`);
      }
    });
  }

  restore() {
    return this._enqueue(async () => {
      if (this.closed) return;
      this.closed = true;
      if (this.inRob || !this.applied) return;
      this.applied = false;
      const res = await this.coordinator.restoreEscort(this.id, {
        guestId: this.guestId,
        isAlive: this.isAlive,
        appliedMode: this.appliedMode,
      });
      if (res.restored && res.changed) {
        const msg = res.source === 'schedule'
          ? `押镖结束，已衔接倍速区间定时恢复为 ${formatRate(res.to)}`
          : `押镖结束，已将倍速恢复为 ${formatRate(res.to)}`;
        this._emit(msg);
      } else if (res.error) {
        this._emit(`押镖结束恢复倍速失败（${res.error}），请手动检查倍速`);
      }
    });
  }
}

module.exports = {
  ALLOWED_ESCORT_SPEEDS,
  EscortSpeedCoordinator,
  EscortSpeedSession,
};
