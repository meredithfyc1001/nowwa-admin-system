'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const F = require('../payments');
const E = require('../expenses');
const root = path.resolve(__dirname, '..');
const requestId = () => require('node:crypto').randomUUID();
const fixture = () => ({ meta: { companyName: '隔离账单测试', departments: ['行政部'], warehouses: [] }, contracts: [], assets: [], items: [], cards: [], records: [], seq: {}, mapLayout: {} });
let dir, child, base, meta, contract, plan, p600, p400, refund, standalone, refundBody;
async function call(url, method = 'GET', body, expected = 200) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json(); assert.equal(res.status, expected, `${method} ${url}: ${JSON.stringify(data)}`); return data;
}
async function start() {
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); const port = socket.address().port; await new Promise(r => socket.close(r)); base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(root, 'server.js')], { cwd: root, env: { ...process.env, WMS_DATA_DIR: dir, WMS_HOST: '127.0.0.1', WMS_ISOLATED: '1', WMS_STRICT_PORT: '1', PORT: String(port), TZ: 'America/Los_Angeles' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; child.stdout.on('data', b => logs += b); child.stderr.on('data', b => logs += b);
  for (let i = 0; i < 100; i++) { try { await call('/api/info'); return; } catch {} await new Promise(r => setTimeout(r, 50)); }
  throw new Error(logs);
}
async function stop() { if (child?.exitCode === null) { const done = new Promise(r => child.once('exit', r)); child.kill(); await done; } }
const disk = () => fs.readFileSync(path.join(dir, 'db.json'), 'utf8');
const totals = async query => (await call('/api/expense-entries' + (query ? '?' + new URLSearchParams(query) : ''))).summary;
const remaining = async () => (await call(`/api/contracts/${contract.id}/payment-detail`)).plans.find(p => p.id === plan.id).remainingMinor;
const refundOf = (e, amount, date = F.today()) => call(`/api/expense-entries/${e.id}/refunds`, 'POST', { amount, actualDate: date, reason: '部分退回', requestId: requestId() });
before(async () => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nowwa-expenses-')); fs.writeFileSync(path.join(dir, 'db.json'), JSON.stringify(fixture())); await start(); });
after(async () => { await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
test('同源合同付款600+400恰好两笔；退款200恢复余额与到期合同提醒', async () => {
  meta = await call('/api/finance/meta');
  contract = await call('/api/contracts', 'POST', { code: 'NWA991', name: '到期合同退款验收', amount: '1000', endDate: '2020-01-01' });
  await call(`/api/contracts/${contract.id}/currency`, 'PUT', { currency: 'CNY' });
  plan = (await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', { title: '一期', currency: 'CNY', amount: '1000', dueDate: F.today(), categoryId: meta.categories[0].id, departmentId: meta.departments[0].id, owner: '经办甲', requestId: requestId() })).plans[0];
  for (const amount of ['600', '400']) { const e = (await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { amount, actualDate: '2026-01-15', requestId: requestId() })).entry; if (amount === '600') p600 = e; else p400 = e; }
  const ledger = await call('/api/expense-entries'); assert.deepEqual(new Set(ledger.entries.map(e => e.id)), new Set([p600.id, p400.id])); assert.equal(ledger.summary[0].expenseMinor, 100000); assert.equal(await remaining(), 0);
  refundBody = { amount: '200', actualDate: F.today(), reason: '服务费退回', requestId: requestId() };
  const results = await Promise.all(Array.from({ length: 8 }, () => call(`/api/expense-entries/${p600.id}/refunds`, 'POST', refundBody)));
  refund = results[0].entry; assert.ok(results.every(r => r.entry.id === refund.id));
  assert.deepEqual((await totals())[0], { currency: 'CNY', expenseMinor: 100000, refundMinor: 20000, netMinor: 80000, count: 3 });
  assert.equal(await remaining(), 20000); assert.ok((await call('/api/finance/reminders')).month.items.some(p => p.id === plan.id && p.remainingMinor === 20000));
});
test('退款跨月归属、不改原付款月份；校验与失败原子性', async () => {
  assert.equal((await totals({ month: '2026-01' }))[0].expenseMinor, 100000);
  const now = (await totals({ month: F.today().slice(0, 7) }))[0]; assert.equal(now.expenseMinor, 0); assert.equal(now.netMinor, -20000); assert.equal(E.decimal(-20000, 'CNY'), '-200.00');
  const snapshot = disk();
  await call(`/api/expense-entries/${p600.id}/refunds`, 'POST', { ...refundBody, amount: '201' }, 409);
  for (const patch of [{ amount: '401' }, { amount: '0' }, { amount: '1.001' }, { actualDate: '2026-01-14' }, { actualDate: F.addDays(F.today(), 1) }, { reason: '' }, { currency: 'USD' }, { voucherUrl: 'javascript:alert(1)' }]) await call(`/api/expense-entries/${p600.id}/refunds`, 'POST', { ...refundBody, ...patch, requestId: requestId() }, 400);
  await call(`/api/expense-entries/${refund.id}/refunds`, 'POST', { ...refundBody, requestId: requestId() }, 400);
  await call(`/api/expense-entries/${p600.id}/void`, 'POST', { reason: '不能删去原付款' }, 400);
  assert.equal(disk(), snapshot);
});
test('分次退款、退款作废、补付后拒绝造成计划超付的退款作废', async () => {
  const r2 = (await refundOf(p600, '50')).entry; assert.equal(await remaining(), 25000);
  await call(`/api/expense-entries/${r2.id}/void`, 'POST', { reason: '退款错录', operator: '验收' }); assert.equal(await remaining(), 20000);
  const replacement = (await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { amount: '200', actualDate: F.today(), requestId: requestId() })).entry;
  const snapshot = disk(); await call(`/api/expense-entries/${refund.id}/void`, 'POST', { reason: '已有补付款应先更正' }, 400); assert.equal(disk(), snapshot);
  await call(`/api/expense-entries/${replacement.id}/void`, 'POST', { reason: '先更正补付款' });
  await call(`/api/expense-entries/${refund.id}/void`, 'POST', { reason: '退款登记错误' }); assert.equal(await remaining(), 0);
  assert.ok(!(await call('/api/finance/reminders')).month.items.some(p => p.id === plan.id));
  refundBody = { amount: '200', actualDate: F.today(), reason: '重新登记真实退款', requestId: requestId() }; refund = (await call(`/api/expense-entries/${p600.id}/refunds`, 'POST', refundBody)).entry;
});
test('零星支出缺资料仍计入、防重复、补充资料与退款分类归属留痕', async () => {
  const body = { title: '办公用品,纸张', amount: '125.50', currency: 'CNY', actualDate: '2026-02-01', departmentId: meta.departments[0].id, supplier: '=测试商家', operator: '验收', requestId: requestId() };
  const results = await Promise.all(Array.from({ length: 6 }, () => call('/api/expense-entries', 'POST', body))); standalone = results[0].entry; assert.ok(results.every(r => r.entry.id === standalone.id));
  assert.equal((await call('/api/expense-entries?missing=category')).count, 1); assert.equal((await totals({ month: '2026-02', missing: 'any' }))[0].expenseMinor, 12550);
  const sr = (await refundOf(standalone, '25.50')).entry;
  await call('/api/finance/meta', 'PUT', { categories: [...meta.categories, { id: 'office-sub', name: '纸张耗材', parentId: meta.categories[0].id, active: true }], departments: meta.departments, reminderDays: 7 });
  await call(`/api/expense-entries/${standalone.id}/details`, 'PATCH', { categoryId: 'office-sub', voucherUrl: 'https://example.com/proof', note: '已补资料', operator: '验收' });
  const updated = (await call(`/api/expense-entries/${standalone.id}`)).entry, linked = (await call(`/api/expense-entries/${sr.id}`)).entry;
  assert.equal(updated.amountMinor, 12550); assert.equal(updated.actualDate, body.actualDate); assert.equal(updated.documentationHistory.length, 1); assert.equal(linked.categoryId, 'office-sub'); assert.equal(linked.documentationHistory.length, 1);
  assert.equal((await call('/api/expense-entries?missing=category')).count, 0);
  await call(`/api/expense-entries/${standalone.id}/details`, 'PATCH', { amount: '1' }, 400);
  await call('/api/expense-entries', 'POST', { ...body, contractId: contract.id, requestId: requestId() }, 400);
});
test('筛选、大小类、CSV明细顺序及净额一致；多币种和CSV公式保护', async () => {
  await call('/api/expense-entries', 'POST', { title: '美元维修', currency: 'USD', amount: '10.25', actualDate: F.today(), departmentId: meta.departments[0].id, requestId: requestId() });
  await call('/api/expense-entries', 'POST', { title: '日元打车', currency: 'JPY', amount: '100', actualDate: F.today(), departmentId: meta.departments[0].id, requestId: requestId() });
  assert.deepEqual((await totals()).map(r => r.currency), ['CNY', 'JPY', 'USD']);
  const queries = [{}, { status: 'all' }, { month: '2026-02', currency: 'CNY' }, { categoryId: meta.categories[0].id, subcategoryId: 'office-sub', departmentId: meta.departments[0].id, supplier: '=测试商家', q: '办公用品' }, { kind: 'refund' }, { missing: 'voucher' }, { status: 'void' }];
  for (const q of queries) {
    const url = '?' + new URLSearchParams(q), result = await call('/api/expense-entries' + url);
    const csv = await (await fetch(base + '/api/expense-entries/export' + url)).text();
    const parsed = parseCsv(csv); assert.equal(parsed.length - 1, result.count); assert.deepEqual(parsed.slice(1).map(r => r[0]), result.entries.map(e => e.id));
    for (const cur of result.summary) { const rows = parsed.slice(1).filter(r => r[4] === cur.currency && r[23] === '是'); assert.equal(rows.reduce((a, r) => a + Number(r[6]) * (r[1] === '退款' ? -1 : 1), 0), cur.netMinor); }
    if (q.supplier) { assert.equal(result.count, 2); assert.ok(csv.includes("'=测试商家")); }
  }
  await call('/api/expense-entries?month=2026-99', 'GET', null, 400);
});
test('稳定关联、重启防重复、完整与旧备份恢复及恶意退款备份拒绝', async () => {
  await call(`/api/contracts/${contract.id}`, 'PUT', { code: 'NWA992', status: '提前终止' });
  assert.equal((await call(`/api/expense-entries/${p600.id}`)).entry.contractCode, 'NWA992');
  const backup = await call('/api/backup'); await stop(); await start();
  assert.deepEqual((await call('/api/backup')).expenseEntries, backup.expenseEntries);
  assert.equal((await call(`/api/expense-entries/${p600.id}/refunds`, 'POST', refundBody)).entry.id, refund.id);
  await call('/api/backup', 'POST', { database: backup, financeRestoreMode: 'replace' }); assert.deepEqual((await call('/api/backup')).expenseEntries, backup.expenseEntries);
  const snapshot = disk(); const broken = structuredClone(backup); broken.expenseEntries.find(e => e.id === refund.id).amountMinor = 60001;
  await call('/api/backup', 'POST', broken, 400); assert.equal(disk(), snapshot);
  await call('/api/backup', 'POST', fixture(), 409);
  await call('/api/backup', 'POST', { database: fixture(), financeRestoreMode: 'preserve' });
  const restored = await call('/api/backup'); assert.deepEqual(restored.expenseEntries, backup.expenseEntries); assert.deepEqual(restored.paymentRequests, backup.paymentRequests); assert.equal(await remaining(), 20000);
  assert.ok(restored.records.some(r => r.type === '恢复'));
  await stop(); await start(); assert.equal((await call(`/api/expense-entries/${p600.id}/refunds`, 'POST', refundBody)).entry.id, refund.id);
});
test('取消计划退款不恢复待付；写盘失败没有部分保存', async () => {
  await call(`/api/payment-plans/${plan.id}/cancel`, 'POST', { reason: '义务取消' });
  await refundOf(p400, '10'); const reminders = await call('/api/finance/reminders'); assert.ok(!Object.values(reminders).some(r => r?.items?.some(p => p.id === plan.id)));
  const db = await call('/api/backup'), original = JSON.stringify(db);
  assert.throws(() => F.transact({ getDb: () => db, commit: () => { throw new Error('disk failure'); } }, 'test-write', '', next => { next.records.push({ id: 'test' }); return {}; }), /disk failure/);
  assert.equal(JSON.stringify(db), original);
});
test('不同请求并发退款仍受累计可退余额约束，支持分次退完', async () => {
  const before = (await call('/api/expense-entries')).count;
  const responses = await Promise.all([1, 2].map(() => fetch(base + `/api/expense-entries/${p600.id}/refunds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: '350', actualDate: F.today(), reason: '独立并发退款', requestId: requestId() }) })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]); assert.equal((await call('/api/expense-entries')).count, before + 1);
  assert.equal((await call(`/api/expense-entries/${p600.id}`)).entry.refundableMinor, 5000);
  await refundOf(p600, '50'); assert.equal((await call(`/api/expense-entries/${p600.id}`)).entry.refundableMinor, 0);
  await call(`/api/expense-entries/${p600.id}/refunds`, 'POST', { amount: '1', actualDate: F.today(), reason: '超过可退', requestId: requestId() }, 400);
});
function parseCsv(s) {
  const rows = [], row = []; let cell = '', quoted = false;
  for (let i = 0; i < s.replace(/^\uFEFF/, '').length; i++) { const text = s.replace(/^\uFEFF/, ''), c = text[i]; if (c === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; } else if (c === ',' && !quoted) { row.push(cell); cell = ''; } else if (c === '\n' && !quoted) { row.push(cell.replace(/\r$/, '')); rows.push(row.splice(0)); cell = ''; } else cell += c; }
  if (cell || row.length) { row.push(cell); rows.push(row); } return rows;
}
