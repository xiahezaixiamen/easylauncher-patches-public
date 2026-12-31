'use strict';
const schedules = require('./schedules');
const escortSs = require('./escort-ss');
const escortRobAlt = require('./escort-rob-alt');
const escortSpeed = require('./escort-speed');
const guildSignup = require('./guild-signup');
const blackmarketMap = require('./blackmarket-map');
const trustFormation = require('./trust-formation');

function replaceRegexOnce(text, regex, replacer, label) {
  const flags = regex.flags.indexOf('g') >= 0 ? regex.flags : regex.flags + 'g';
  const re = new RegExp(regex.source, flags);
  let count = 0;
  while (re.exec(text) !== null) count++;
  if (count === 0) throw new Error('[' + label + '] 未找到正则锚点：' + regex);
  if (count > 1) throw new Error('[' + label + '] 正则锚点出现 ' + count + ' 次（不唯一）：' + regex);
  return text.replace(regex, replacer);
}

const SHARED_HUNKS = {
  notification: {
    file: "src/main/application.js",
    hunks: [
        {
          id: "app-import-notification",
          desc: "从 electron 导入 Notification",
          check: t => /^const \{[^}]*\bNotification\b[^}]*\} = require\('electron'\);/m.test(t),
          apply: t => replaceRegexOnce(
          t,
          /^const \{([^}]+)\} = require\('electron'\);/m,
          (_m, inner) => `const {${inner.trimEnd()}, Notification } = require('electron');`,
          'app-import-notification'
        ),
        }
    ],
  },
};

const FEATURES = [
  schedules,
  escortSs,
  escortRobAlt,
  escortSpeed,
  guildSignup,
  blackmarketMap,
  trustFormation,
];

module.exports = { FEATURES, SHARED_HUNKS };