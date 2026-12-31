'use strict';
const { randomBytes } = require('crypto');

const FORMATION_TIMEOUT_MS = 20000;
const TRUST_TIMEOUT_MS = 60000;

function safeTrustFormation(value) {
  return Number.isInteger(value) && value >= 0 && value <= 8 ? value : 0;
}

function normalizeTrustFormation(value) {
  if (value === undefined || value === null) return 0;
  if (!Number.isInteger(value) || value < 0 || value > 8) {
    throw Error('无效的托管前编队设置');
  }
  return value;
}

function flashWantedCall(action, data, token) {
  for (const movie of document.querySelectorAll('object,embed')) {
    if (typeof movie.easyWanted === 'function') {
      try {
        return JSON.parse(movie.easyWanted(action, JSON.stringify(data), token));
      } catch (_) {}
    }
  }
  return { status: 'unsupported' };
}

async function callWantedWithToken(service, action, data, token) {
  const payload = { formation: 0, id: 0, soloTeam: false, ...(data || {}) };
  for (const contextId of service.contexts()) {
    if (service.contextId !== undefined && service.contextId !== contextId) continue;
    const expr = '(' + flashWantedCall.toString() + ')(' + [action, payload, token].map(JSON.stringify).join(',') + ')';
    const r = await service.api.sendCommand('Runtime.evaluate', {
      contextId,
      returnByValue: true,
      expression: expr,
    });
    const v = r.result?.value;
    if (v && v.status !== 'unsupported') {
      service.contextId = contextId;
      return v;
    }
  }
  return { status: 'unsupported' };
}

function enhanceTrusteeship(Trusteeship) {
  if (!Trusteeship || !Trusteeship.prototype || Trusteeship.prototype._trustFormationEnhanced) {
    return Trusteeship;
  }
  Trusteeship.prototype._trustFormationEnhanced = true;

  Trusteeship.prototype._emitTrustLog = function (message, kind = 'info') {
    if (typeof this.log === 'function') {
      try { this.log(message); } catch (_) {}
    }
    if (typeof this._trustOnLog === 'function') {
      try { this._trustOnLog(message, kind); } catch (_) {}
    }
  };

  Trusteeship.prototype._releaseFormSession = async function () {
    const token = this._formToken;
    this._formToken = null;
    if (!token) return;
    try {
      await callWantedWithToken(this, 'stop', {}, token);
    } catch (_) {}
  };

  Trusteeship.prototype._beginNativeTrust = async function (epoch, throwOnError) {
    if (!this.active || epoch !== this.epoch) return;
    this._trustPhase = 'trust';
    this._trustStarted = true;
    this.summary = '正在读取游戏托管设置';
    this.deadline = this.clock.now() + TRUST_TIMEOUT_MS;
    try {
      const r = await this.call('trustStart');
      if (!this.active || epoch !== this.epoch) return;
      if (!['pending', 'ok'].includes(r.status)) {
        const msg = r.message || '游戏托管不可用';
        if (throwOnError) throw Error(msg);
        await this.stop(msg);
        return;
      }
      this.schedule();
    } catch (error) {
      if (throwOnError) {
        await this.stop('进入游戏托管失败');
        throw error;
      }
      if (this.active && epoch === this.epoch) {
        await this.stop('进入游戏托管失败：' + (error?.message || String(error)));
      }
    }
  };

  Trusteeship.prototype._fallbackToTrust = async function (epoch, reason, throwOnError) {
    const formation = this._trustFormation || 0;
    await this._releaseFormSession();
    if (!this.active || epoch !== this.epoch) return;
    const detail = reason ? '（' + reason + '）' : '';
    this._emitTrustLog(`托管前切换至编队 ${formation} 失败${detail}，继续进入游戏托管`, 'error');
    await this._beginNativeTrust(epoch, throwOnError);
  };

  Trusteeship.prototype.start = async function (options = {}) {
    if (this.active) return this.state();
    const formation = safeTrustFormation(options && typeof options === 'object' ? options.formation : 0);
    this._trustOnLog = options && typeof options.onLog === 'function' ? options.onLog : null;
    this._trustFormation = formation;
    this._formToken = null;
    this._trustStarted = false;
    this._trustPhase = 'trust';
    this.options = formation ? { formation, soloTeam: false } : {};
    this.token = randomBytes(12).toString('hex');
    this.contextId = undefined;
    this.active = true;
    const epoch = ++this.epoch;

    if (!formation) {
      await this._beginNativeTrust(epoch, true);
      return this.state();
    }

    this._trustPhase = 'formInit';
    this._formToken = randomBytes(12).toString('hex');
    this.summary = `正在切换托管前编队（编队 ${formation}）`;
    this.deadline = this.clock.now() + FORMATION_TIMEOUT_MS;

    try {
      const r = await callWantedWithToken(this, 'start', { formation, soloTeam: false }, this._formToken);
      if (!this.active || epoch !== this.epoch) return this.state();
      if (!['pending', 'ok'].includes(r.status)) {
        await this._fallbackToTrust(epoch, r.message || '当前状态不允许切换编队', true);
        return this.state();
      }
      this.schedule();
      return this.state();
    } catch (error) {
      if (!this.active || epoch !== this.epoch) return this.state();
      await this._fallbackToTrust(epoch, error?.message || '切队请求异常', true);
      return this.state();
    }
  };

  Trusteeship.prototype.tick = async function () {
    if (!this.active) return;
    const epoch = this.epoch;
    if (this._trustPhase === 'formInit' || this._trustPhase === 'formSwitch') {
      try {
        const s = await callWantedWithToken(this, 'state', { formation: this._trustFormation, soloTeam: false }, this._formToken);
        if (!this.active || epoch !== this.epoch) return;
        if (s.status === 'loading' && this.clock.now() <= this.deadline) {
          this.schedule();
          return;
        }
        if (this.clock.now() > this.deadline) {
          await this._fallbackToTrust(epoch, '切换编队等待超时', false);
          return;
        }
        if (s.status !== 'ok' || s.failed || s.blockedReason) {
          await this._fallbackToTrust(epoch, s.failed || s.blockedReason || s.message || '切换编队状态不可用', false);
          return;
        }
        if (s.busy || s.uiBusy) {
          this.schedule();
          return;
        }
        if (s.command === 'failed') {
          await this._fallbackToTrust(epoch, '切换编队指令失败', false);
          return;
        }
        if (s.command !== 'ok') {
          this.schedule();
          return;
        }
        if (this._trustPhase === 'formInit') {
          const r = await callWantedWithToken(this, 'formation', { formation: this._trustFormation, soloTeam: false }, this._formToken);
          if (!this.active || epoch !== this.epoch) return;
          if (!['pending', 'ok'].includes(r.status)) {
            await this._fallbackToTrust(epoch, r.message || '切换编队指令未响应', false);
            return;
          }
          this._trustPhase = 'formSwitch';
          this.deadline = this.clock.now() + FORMATION_TIMEOUT_MS;
          this.schedule();
          return;
        }
        // formSwitch completed with command === 'ok'
        const doneFormation = this._trustFormation;
        await this._releaseFormSession();
        if (!this.active || epoch !== this.epoch) return;
        this._emitTrustLog(`托管前已切换至编队 ${doneFormation}`, 'info');
        await this._beginNativeTrust(epoch, false);
        return;
      } catch (error) {
        if (this.active && epoch === this.epoch) {
          await this._fallbackToTrust(epoch, error?.message || '切换编队异常', false);
        }
        return;
      }
    }

    try {
      const r = await this.call('trustState');
      if (!this.active || epoch !== this.epoch) return;
      if (r.status === 'done') return this.stop('已进入游戏托管');
      if (r.status !== 'pending' || this.clock.now() > this.deadline) {
        return this.stop(r.message || '进入游戏托管等待超时');
      }
      this.schedule();
    } catch (error) {
      if (this.active && epoch === this.epoch) {
        await this.stop('进入游戏托管失败：' + error.message);
      }
    }
  };

  Trusteeship.prototype.stop = async function (reason = '已停止进入游戏托管') {
    this.active = false;
    this.epoch++;
    this.clock.clearTimeout(this.timer);
    this.summary = reason;
    await this._releaseFormSession();
    const shouldCancelTrust = this._trustStarted && this.token;
    this._trustStarted = false;
    this._trustOnLog = null;
    if (shouldCancelTrust) {
      try { await this.call('trustCancel'); } catch (_) {}
    }
    return this.state();
  };

  return Trusteeship;
}

module.exports = {
  safeTrustFormation,
  normalizeTrustFormation,
  callWantedWithToken,
  enhanceTrusteeship,
};
