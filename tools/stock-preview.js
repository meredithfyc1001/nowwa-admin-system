'use strict';
// 完全虚构的物资预览；不读取正式台账，不覆盖已有预览。
const fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '..');
const dir = path.resolve(process.env.WMS_PREVIEW_DIR || path.join(root, 'tmp', 'stock-preview-20261027'));
if (!dir.startsWith(path.join(root, 'tmp') + path.sep)) throw new Error('预览目录必须位于项目tmp内');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'db.json');
if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ meta: { companyName: '挪瓦 · 物资日期与撤销隔离演示', departments: ['行政部'], assetCategories: [], itemCategories: ['办公用品'], warehouses: [{ name: '测试仓', locations: ['测试区'] }] }, items: ['a', 'b'].map(id => ({ id: 'stock-demo-' + id, code: 'TEST-' + id.toUpperCase(), name: id === 'a' ? '【测试】签字笔' : '【测试】打印纸', stock: 10, minStock: 2, unit: '件', warehouse: '测试仓', location: '测试区', category: '办公用品', note: '仅隔离验证使用' })), assets: [], cards: [], contracts: [], records: [], seq: {}, mapLayout: {}, access: { enabled: false, salt: '', hash: '', sessions: {} } }, null, 2));
process.env.WMS_DATA_DIR = dir; process.env.WMS_ISOLATED = '1'; process.env.WMS_HOST = '127.0.0.1'; process.env.WMS_STRICT_PORT = '1'; process.env.PORT ||= '8197';
console.log('物资隔离验证：' + dir); require('../server');
