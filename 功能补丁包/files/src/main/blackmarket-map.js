'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { replaceCode } = require('./swf-code-patch');

const hash = data => crypto.createHash('sha256').update(data).digest('hex');

function applyDelta(input, delta) {
  const chunks = delta.parts.map(part =>
    Array.isArray(part) ? input.subarray(part[0], part[0] + part[1]) : Buffer.from(part, 'base64')
  );
  const output = Buffer.concat(chunks);
  if (hash(output) !== delta.sha256) throw new Error('黑市自动购买功能代码校验失败');
  return output;
}

function patchRankingStoreWithMap(bytes) {
  return replaceCode(bytes, (_block, source) => {
    const basePatch = JSON.parse(fs.readFileSync(path.join(__dirname, '../flash/ranking-store.delta.json'), 'utf8'));
    if (hash(source) !== basePatch.source) return null;
    const afterPotions = applyDelta(source, basePatch.main);
    const mapPath = path.join(__dirname, '../flash/ranking-store-map.delta.json');
    if (!fs.existsSync(mapPath)) return null;
    const mapPatch = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    // The original potion-only module treats a restore call as consent to buy
    // potions. Never send a copper-only preference to that older implementation.
    if (hash(afterPotions) !== mapPatch.source || !mapPatch.seals) return null;
    return applyDelta(applyDelta(afterPotions, mapPatch.main), mapPatch.seals);
  });
}

module.exports = {
  patchRankingStoreWithMap,
};
