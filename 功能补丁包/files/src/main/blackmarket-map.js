'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { replaceCode } = require('./swf-code-patch');

const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;

const POTION_NAMES = new Map([
  [10200008, '体力药水（大）'],
  [10200009, '体力药水'],
  [10200010, '体力药水（小）'],
]);

const MAP_NAMES = new Map([
  [10800039, '藏宝图'],
  [10800040, '高级藏宝图'],
  [10190009, '藏宝图礼包'],
]);

function applyDelta(input, delta) {
  const chunks = delta.parts.map(part =>
    Array.isArray(part) ? input.subarray(part[0], part[0] + part[1]) : Buffer.from(part, 'base64')
  );
  const output = Buffer.concat(chunks);
  if (hash(output) !== delta.sha256) throw new Error('黑市藏宝图功能代码校验失败');
  return output;
}

function patchRankingStoreWithMap(bytes) {
  return replaceCode(bytes, (_block, source) => {
    const basePatch = JSON.parse(fs.readFileSync(path.join(__dirname, '../flash/ranking-store.delta.json'), 'utf8'));
    if (hash(source) !== basePatch.source) return null;
    const afterPotions = applyDelta(source, basePatch.main);
    const mapPath = path.join(__dirname, '../flash/ranking-store-map.delta.json');
    if (!fs.existsSync(mapPath)) return afterPotions;
    const mapPatch = JSON.parse(fs.readFileSync(mapPath, 'utf8'));
    if (hash(afterPotions) !== mapPatch.source) return afterPotions;
    return applyDelta(afterPotions, mapPatch.main);
  });
}

function resolveMapItemName(itemId) {
  if (!Number.isSafeInteger(itemId)) return null;
  if (MAP_NAMES.has(itemId)) return MAP_NAMES.get(itemId);
  if (Math.floor(itemId / 100000) === 138) return '藏宝图';
  return null;
}

function formatMerchantPurchaseLine(timestampText, storeName, receipt) {
  if (!receipt || !positiveInteger(receipt.count)) return null;
  if (receipt.currency === 'copper') {
    const mapName = resolveMapItemName(receipt.itemId);
    if (receipt.store !== 'black-market' || !mapName || !positiveInteger(receipt.coins)) return null;
    return `${timestampText}\t${storeName}\t${receipt.coins} 铜币\t${mapName} ×${receipt.count}\n`;
  }
  const potionName = POTION_NAMES.get(receipt.itemId);
  if (!potionName || !positiveInteger(receipt.coupons)) return null;
  return `${timestampText}\t${storeName}\t${receipt.coupons} 点券\t${potionName} ×${receipt.count}\n`;
}

module.exports = {
  patchRankingStoreWithMap,
  resolveMapItemName,
  formatMerchantPurchaseLine,
};
