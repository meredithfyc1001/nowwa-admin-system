'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os'), net = require('node:net');
const { spawn } = require('node:child_process');
const F = require('../payments'), Stock = require('../stock');
const root = path.resolve(__dirname, '..'), rid = () => require('node:crypto').randomUUID();
let dir, child, base, made;
const fixture = () => ({ meta: { companyName: '物资隔离验收', departments: ['行政部'], warehouses: [{ name: '测试仓', locations: ['测试区'] }] }, items: ['a', 'b', 'c'].map(id => ({ id, code: 'TEST-' + id, name: '测试物资' + id, stock: 10, minStock: 1, unit: '件', warehouse: '测试仓', location: '测试区' })), assets: [], cards: [], contracts: [], records: [{ id: 'legacy', kind: 'stock', type: '入库', qty: 2, refId: 'c', refName: '测试物资c', time: '2026-10-01T16:01:00Z', note: '历史采购' }], seq: {}, mapLayout: {} });
async function call(url, method = 'GET', b, status = 200) { const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, ...(b ? { body: JSON.stringify(b) } : {}) }); const d = await res.json(); assert.equal(res.status, status, `${method} ${url}: ${JSON.stringify(d)}`); return d; }
async function start() {
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); const port = socket.address().port; await new Promise(r => socket.close(r)); base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(root, 'server.js')], { cwd: root, env: { ...process.env, WMS_DATA_DIR: dir, WMS_ISOLATED: '1', WMS_HOST: '127.0.0.1', WMS_STRICT_PORT: '1', PORT: String(port), TZ: 'America/Los_Angeles' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', b => logs += b); child.stderr.on('data', b => logs += b);
  for (let i = 0; i < 100; i++) { try { await call('/api/info'); return; } catch {} await new Promise(r => setTimeout(r, 40)); } throw new Error(logs);
}
async function stop() { if (child?.exitCode === null) { const done = new Promise(r => child.once('exit', r)); child.kill(); await done; } }
const disk = () => fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
const qty = async id => (await call('/api/items')).find(i => i.id === id).stock;
before(async () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nowwa-stock-')); fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(fixture())); await start(); });
after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
test('日期默认上海当天、可补录按日日期；历史流水不改写，展示上海日期', async () => {
  const original = disk(); assert.equal((await call('/api/records/legacy')).businessDate, '2026-10-02'); assert.equal(disk(), original);
  await call('/api/items/a/stockin', 'POST', { qty: 5, businessDate: '2026-01-31', note: '补录', requestId: rid() });
  made = (await call('/api/records?kind=stock'))[0]; assert.equal(made.businessDate, '2026-01-31'); assert.equal(made.time.slice(0, 4), '2026'); assert.equal(await qty('a'), 15);
  await call('/api/items/b/stockout', 'POST', { qty: 2, type: '发放' }); assert.equal((await call('/api/records'))[0].businessDate, F.today());
  assert.equal((await call('/api/overview')).today.stockOut, 2); assert.equal((await call('/api/overview')).today.stockIn, 0);
});
test('非法、未来日期、非整数及超额出库不改库存或流水', async () => {
  const before = disk();
  for (const businessDate of ['', '2026-02-30', F.addDays(F.today(), 1), '2026-10-01T00:00']) await call('/api/items/a/stockin', 'POST', { qty: 1, businessDate }, 400);
  for (const qty of [0, -1, 1.2, 9007199254740992]) await call('/api/items/a/stockin', 'POST', { qty }, 400);
  await call('/api/items/a/stockout', 'POST', { qty: 999 }, 400); assert.equal(disk(), before);
});
test('撤销保留原记录及原因、反向流水与库存一次保存，并发重试只恢复一次', async () => {
  const responses = await Promise.all(Array.from({ length: 8 }, () => call(`/api/records/${made.id}/undo`, 'POST', { reason: '数量错录', operator: '测试员' })));
  assert.ok(responses.every(r => r.reversalId === responses[0].reversalId)); assert.equal(await qty('a'), 10);
  const original = await call('/api/records/' + made.id), reverse = await call('/api/records/' + original.reversedBy);
  assert.equal(original.qty, 5); assert.equal(original.undoReason, '数量错录'); assert.equal(original.canUndo, false); assert.equal(reverse.qty, -5); assert.equal(reverse.reversalOf, made.id); assert.equal(reverse.businessDate, F.today());
  await call(`/api/records/${made.id}/undo`, 'POST', { reason: '重试不改原因' }); assert.equal((await call('/api/records/' + made.id)).undoReason, '数量错录');
  await call(`/api/records/${reverse.id}/undo`, 'POST', { reason: '不能撤销冲正' }, 409);
});
test('撤销出库恢复库存并更正首页统计；入库已用掉库存时拒绝撤销', async () => {
  const out = (await call('/api/records?type=发放'))[0]; await call(`/api/records/${out.id}/undo`, 'POST', { reason: '发错了' }); assert.equal(await qty('b'), 10); assert.equal((await call('/api/overview')).today.stockOut, 0);
  await call('/api/items/a/stockin', 'POST', { qty: 5 }); const incoming = (await call('/api/records?type=入库'))[0]; await call('/api/items/a/stockout', 'POST', { qty: 14, type: '申领', holder: '甲' });
  const before = disk(); await call(`/api/records/${incoming.id}/undo`, 'POST', { reason: '不能负库存' }, 409); assert.equal(disk(), before);
  const outgoing = (await call('/api/records?type=申领'))[0]; await call(`/api/records/${outgoing.id}/undo`, 'POST', { reason: '恢复出库后更正入库' }); await call(`/api/records/${incoming.id}/undo`, 'POST', { reason: '更正入库' }); assert.equal(await qty('a'), 10);
});
test('后续盘点阻止回滚旧基数；已删除物资、非物资流水和空原因拒绝', async () => {
  await call('/api/items/c/stockout', 'POST', { qty: 1 }); const row = (await call('/api/records'))[0];
  await call('/api/items/c/adjust', 'POST', { stock: 20, reason: '盘点确认' });
  await call(`/api/records/${row.id}/undo`, 'POST', { reason: '旧基数' }, 409); assert.match((await call('/api/records/' + row.id)).undoBlockedReason, /盘点/);
  const adjustment = (await call('/api/records'))[0]; await call(`/api/records/${adjustment.id}/undo`, 'POST', { reason: '范围外' }, 409);
  await call('/api/items/b/stockout', 'POST', { qty: 1 }); const deleted = (await call('/api/records'))[0]; await call('/api/items/b', 'DELETE'); await call(`/api/records/${deleted.id}/undo`, 'POST', { reason: '已删' }, 409);
  await call(`/api/records/${row.id}/undo`, 'POST', { reason: '' }, 400);
});
test('批量按日期整体保存，重复行合并避免穿透库存；重复请求不重复扣减', async () => {
  const before = disk(); await call('/api/items/batch-stockout', 'POST', { lines: [{ id: 'a', qty: 6 }, { id: 'a', qty: 6 }], businessDate: '2026-09-15' }, 400); assert.equal(disk(), before);
  const body = { lines: [{ id: 'a', qty: 2 }, { id: 'a', qty: 1 }, { id: 'c', qty: 2 }], businessDate: '2026-09-15', type: '申领', holder: '测试领用', requestId: rid() };
  const r = await Promise.all(Array.from({ length: 5 }, () => call('/api/items/batch-stockout', 'POST', body))); assert.ok(r.every(x => x.recordIds.join() === r[0].recordIds.join())); assert.equal(r[0].count, 2); assert.equal(await qty('a'), 7); assert.equal(await qty('c'), 18);
  for (const id of r[0].recordIds) { const row = await call('/api/records/' + id); assert.equal(row.businessDate, '2026-09-15'); assert.equal(row.holder, '测试领用'); }
  await call('/api/items/batch-stockout', 'POST', { ...body, type: '发放' }, 409);
});
test('日期及状态筛选与CSV一致，重启、备份恢复保留撤销和防重复', async () => {
  const q = '?kind=stock&from=2026-01-01&to=2026-01-31&status=reversed', rows = await call('/api/records' + q); assert.equal(rows.length, 1); assert.equal(rows[0].id, made.id);
  const csv = await (await fetch(base + '/api/export/records' + q)).text(); assert.ok(csv.includes('业务日期,录入时间')); assert.ok(csv.includes('数量错录')); assert.equal(csv.split('\r\n').length, rows.length + 1);
  await call('/api/records?from=2026-12-01&to=2026-01-01', 'GET', null, 400);
  const backup = await call('/api/backup'); await stop(); await start(); assert.equal(await qty('a'), 7); assert.equal((await call('/api/records/' + made.id)).undoReason, '数量错录');
  await call('/api/backup', 'POST', { database: backup, financeRestoreMode: 'replace' }); const restored = await call('/api/backup'); assert.deepEqual(restored.stockRequests, backup.stockRequests); assert.deepEqual(restored.records.filter(r => r.kind === 'stock'), backup.records.filter(r => r.kind === 'stock'));
  const reverse = (await call('/api/records/' + made.id)).reversedBy; await call(`/api/records/${made.id}/undo`, 'POST', { reason: '恢复后重复请求' }); assert.equal((await call('/api/records/' + made.id)).reversedBy, reverse); assert.equal(await qty('a'), 7);
});
test('保存失败不残留半条流水；入职用品日期继承并保留非库存操作', async () => {
  const db = await call('/api/backup'), original = JSON.stringify(db);
  assert.throws(() => Stock.transaction({ getDb: () => db, commit: () => { throw new Error('disk failed'); } }, 'test', {}, d => Stock.movement(d, { qty: 2 }, true, 'a')), /disk failed/); assert.equal(JSON.stringify(db), original);
  await call('/api/onboard', 'POST', { person: '测试新人', supplies: [{ id: 'a', qty: 1 }], businessDate: '2026-09-20' }); const row = (await call('/api/records?type=发放'))[0]; assert.equal(row.businessDate, '2026-09-20'); await call(`/api/records/${row.id}/undo`, 'POST', { reason: '用品错录' }); assert.equal(await qty('a'), 7);
});
