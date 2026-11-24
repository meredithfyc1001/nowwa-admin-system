'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const F = require('../payments');
const root = path.resolve(__dirname, '..');
let directory, processHandle, port, base, contract, meta, plan, payment, backup, paymentRequest;
const reqId = () => require('node:crypto').randomUUID();
const fixture = () => ({ meta: { companyName: '隔离业务测试', departments: ['行政部'], assetCategories: [], itemCategories: [], warehouses: [{ name: '测试仓', locations: ['测试区'] }] }, assets: [{ id: 'asset-one', code: 'GD-TEST', name: '回归设备', status: '在库', warehouse: '测试仓' }], items: [{ id: 'item-one', code: 'WZ-TEST', name: '回归物资', stock: 10, minStock: 1, warehouse: '测试仓' }], contracts: [], cards: [], records: [], seq: {}, mapLayout: { '测试仓': [] } });
async function call(url, method = 'GET', body, status = 200) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json(); assert.equal(res.status, status, `${method} ${url}: ${JSON.stringify(data)}`); return data;
}
async function start() {
  const socket = net.createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); port = socket.address().port; await new Promise(r => socket.close(r)); base = `http://127.0.0.1:${port}`;
  processHandle = spawn(process.execPath, [path.join(root, 'server.js')], { cwd: root, env: { ...process.env, WMS_DATA_DIR: directory, WMS_HOST: '127.0.0.1', WMS_ISOLATED: '1', WMS_STRICT_PORT: '1', PORT: String(port), TZ: 'America/Los_Angeles' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = ''; processHandle.stdout.on('data', b => { logs += b; }); processHandle.stderr.on('data', b => { logs += b; });
  let lastError;
  for (let i = 0; i < 100; i++) { try { await call('/api/info'); return; } catch (e) { lastError = e; } await new Promise(r => setTimeout(r, 40)); }
  throw new Error('隔离服务未启动：' + logs + '\n' + lastError?.stack + '\n' + String(lastError?.cause));
}
async function stop() { if (processHandle && processHandle.exitCode === null) { const done = new Promise(r => processHandle.once('exit', r)); processHandle.kill(); await done; } }
before(async () => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nowwa-payments-test-')); const d = fixture(); fs.mkdirSync(path.join(directory, 'scans')); fs.writeFileSync(path.join(directory, 'scans', 'NWA901.pdf'), '%PDF-1.4\n%%EOF'); d.meta.contractFileDir = path.join(directory, 'scans'); fs.writeFileSync(path.join(directory, 'db.json'), JSON.stringify(d)); await start(); });
after(async () => { await stop(); fs.rmSync(directory, { recursive: true, force: true }); });
test('金额与上海业务日期：整数最小单位、精度、安全范围及月底锚点', () => {
  assert.equal(F.minor('1000.10', 'CNY'), 100010); assert.equal(F.minor('123', 'JPY'), 123); assert.equal(F.minor('1.001', 'KWD'), 1001);
  for (const s of ['1.001', '1e3', '-1', 'Infinity', 'NaN', '  ', '.5', '90071992547409.92']) assert.throws(() => F.minor(s, 'CNY'));
  assert.throws(() => F.minor('1.1', 'JPY')); assert.throws(() => F.date('2027-02-29'));
  assert.equal(F.addMonths('2028-01-31', 1), '2028-02-29'); assert.equal(F.addMonths('2027-01-31', 1), '2027-02-28'); assert.equal(F.addMonths('2027-01-31', 2), '2027-03-31'); assert.equal(F.addMonths('2027-12-31', 2), '2028-02-29');
  assert.equal(F.today(new Date('2026-12-31T16:01:00Z')), '2027-01-01');
});
test('旧数据加载不推断币种、预览不写盘、批量生成与重试', async () => {
  meta = await call('/api/finance/meta');
  contract = await call('/api/contracts', 'POST', { code: 'NWA901', name: '三期付款验收合同', amount: '3000', endDate: '2020-01-01' });
  assert.equal(contract.currencyVerified, false);
  const common = { title: '验收款', currency: 'CNY', amount: '1000', categoryId: meta.categories[0].id, departmentId: meta.departments[0].id, owner: '测试负责人', preparation: '可付款', frequency: 'monthly', count: 3, firstDueDate: '2028-01-31', serviceStart: '2028-01-31' };
  await call(`/api/contracts/${contract.id}/payment-preview`, 'POST', common, 400);
  await call(`/api/contracts/${contract.id}/currency`, 'PUT', { currency: 'CNY', operator: '验证' });
  const before = fs.readFileSync(path.join(directory, 'db.json'), 'utf8');
  const preview = await call(`/api/contracts/${contract.id}/payment-preview`, 'POST', common);
  assert.deepEqual(preview.items.map(p => p.dueDate), ['2028-01-31', '2028-02-29', '2028-03-31']);
  assert.equal(preview.items[0].serviceEnd, '2028-02-28'); assert.equal(fs.readFileSync(path.join(directory, 'db.json'), 'utf8'), before, '预览不得持久化');
  const quarters = await call(`/api/contracts/${contract.id}/payment-preview`, 'POST', { ...common, frequency: 'quarterly', firstDueDate: '2027-11-30' });
  assert.deepEqual(quarters.items.map(p => p.dueDate), ['2027-11-30', '2028-02-29', '2028-05-30']);
  const years = await call(`/api/contracts/${contract.id}/payment-preview`, 'POST', { ...common, frequency: 'yearly', firstDueDate: '2028-02-29' });
  assert.deepEqual(years.items.map(p => p.dueDate), ['2028-02-29', '2029-02-28', '2030-02-28']);
  const body = { items: preview.items, requestId: reqId() };
  const first = await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', body);
  const retry = await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', body); assert.equal(retry.plans[0].id, first.plans[0].id);
  plan = first.plans[0]; assert.equal((await call(`/api/contracts/${contract.id}/payment-detail`)).plans.length, 3);
  await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', { ...body, items: [{ ...preview.items[0], amount: '2' }] }, 409);
});
test('第一期付600再400：余额400、0；并发重复只记一条，超额与无效链接不留半条', async () => {
  const body = { actualDate: F.today(), amount: '600', voucherUrl: 'https://example.com/proof/600', note: '首次部分付款', operator: '验证', requestId: reqId() };
  paymentRequest = body;
  const paid = await Promise.all(Array.from({ length: 8 }, () => call(`/api/payment-plans/${plan.id}/payments`, 'POST', body)));
  payment = paid[0].entry; assert.ok(paid.every(x => x.entry.id === payment.id)); assert.equal(paid[0].plan.remainingMinor, 40000); assert.equal(paid[0].plan.paymentStatus, '部分付款');
  assert.equal((await call(`/api/payment-plans/${plan.id}/payments`, 'POST', Object.fromEntries(Object.entries(body).reverse()))).entry.id, payment.id);
  let detail = await call(`/api/contracts/${contract.id}/payment-detail`); assert.equal(detail.entries.length, 1); assert.equal(detail.entries[0].departmentId, plan.departmentId); assert.equal(detail.entries[0].categoryId, plan.categoryId);
  const before = fs.readFileSync(path.join(directory, 'db.json'), 'utf8');
  await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { ...body, amount: '401', requestId: reqId() }, 400);
  await call(`/api/payment-plans/${plan.id}`, 'PUT', { ...plan, amount: '500' }, 400);
  await call(`/api/payment-plans/${plan.id}`, 'PUT', { ...plan, amount: '1000', currency: 'USD' }, 400);
  await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { ...body, amount: '1', voucherUrl: 'javascript:alert(1)', requestId: reqId() }, 400);
  await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { ...body, actualDate: F.addDays(F.today(), 1), amount: '1', requestId: reqId() }, 400);
  assert.equal(fs.readFileSync(path.join(directory, 'db.json'), 'utf8'), before);
  const final = await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { ...body, amount: '400', requestId: reqId() }); assert.equal(final.plan.remainingMinor, 0); assert.equal(final.plan.paidMinor, 100000); assert.equal(final.plan.paymentStatus, '已付清');
  const reminders = await call('/api/finance/reminders'); assert.ok(!Object.values(reminders).some(x => x?.items?.some(p => p.id === plan.id)));
  await call(`/api/payment-plans/${plan.id}`, 'DELETE', undefined, 409); await call(`/api/contracts/${contract.id}`, 'DELETE', undefined, 409);
});
test('作废恢复余额，取消独立于实际付款，合同改编号与到期仍保持关联及扫描件', async () => {
  await call(`/api/expense-entries/${payment.id}/void`, 'POST', { reason: '' }, 400);
  await call(`/api/expense-entries/${payment.id}/void`, 'POST', { reason: '金额录入错误，重录', operator: '验证' });
  await call(`/api/expense-entries/${payment.id}/void`, 'POST', { reason: '请求重试' });
  let detail = await call(`/api/contracts/${contract.id}/payment-detail`); let p = detail.plans.find(x => x.id === plan.id);
  assert.equal(p.paidMinor, 40000); assert.equal(p.remainingMinor, 60000); assert.equal(detail.entries.find(e => e.id === payment.id).voidReason, '金额录入错误，重录');
  await call(`/api/contracts/${contract.id}`, 'PUT', { code: 'NWA902', status: '提前终止' });
  detail = await call(`/api/contracts/${contract.id}/payment-detail`); assert.equal(detail.contract.code, 'NWA902'); assert.equal(detail.plans[0].contractId, contract.id); assert.equal(detail.contract.files.length, 1);
  const file = await fetch(base + `/api/contracts/${contract.id}/file?name=NWA901.pdf`); assert.equal(file.status, 200);
  await call(`/api/contracts/${contract.id}/archive`, 'POST', { reason: '终止后归档' });
  assert.equal((await call('/api/contracts')).length, 0); assert.equal((await call('/api/contracts?archived=all')).length, 1);
  await call(`/api/payment-plans/${plan.id}/payments`, 'POST', { amount: '600', actualDate: F.today(), requestId: reqId() });
  await call(`/api/contracts/${contract.id}/archive`, 'POST', { archived: false, reason: '继续验证' });
  const other = detail.plans[1];
  await call(`/api/payment-plans/${other.id}/cancel`, 'POST', { reason: '义务已取消' });
  const r = await call('/api/finance/reminders'); assert.ok(!r.overdue.items.some(x => x.id === other.id));
});
test('无日期不逾期、到期未结款提醒、多币种独立、资料审批不代表已付款', async () => {
  const body = { title: '待定日', currency: 'CNY', amount: '10.01', categoryId: meta.categories[0].id, departmentId: meta.departments[0].id, preparation: '可付款', requestId: reqId() };
  const undated = (await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', body)).plans[0];
  const overdue = (await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', { ...body, title: '已到期合同剩余款', dueDate: '2020-01-01', requestId: reqId() })).plans[0];
  const usd = (await call(`/api/contracts/${contract.id}/payment-plans`, 'POST', { ...body, title: '美元应付', currency: 'USD', dueDate: F.today(), requestId: reqId() })).plans[0];
  const r = await call('/api/finance/reminders'); assert.ok(r.undated.items.some(x => x.id === undated.id)); assert.ok(!r.overdue.items.some(x => x.id === undated.id)); assert.ok(r.overdue.items.some(x => x.id === overdue.id)); assert.equal(r.month.amounts.USD, 1001); assert.ok(r.month.items.some(x => x.id === usd.id && x.paidMinor === 0 && x.paymentStatus === '未付'));
  await call(`/api/payment-plans/${undated.id}`, 'PUT', { ...body, dueDate: F.today(), amount: '12.00', owner: '新负责人' });
  assert.ok((await call('/api/finance/reminders')).month.items.some(x => x.id === undated.id && x.remainingMinor === 1200));
  await call('/api/reset', 'POST', {}, 409);
});
test('分类 / 部门改名稳定 ID 与付款历史快照，停用不删除', async () => {
  const current = await call('/api/finance/meta'); current.categories[0].name = '新办公费'; current.departments[0].name = '新行政部';
  await call('/api/finance/meta', 'PUT', { categories: current.categories, departments: current.departments, reminderDays: 9 });
  const detail = await call(`/api/contracts/${contract.id}/payment-detail`); assert.equal(detail.entries[0].departmentSnapshot, '行政部'); assert.equal(detail.entries[0].departmentId, current.departments[0].id);
  await call('/api/finance/meta', 'PUT', { categories: current.categories.slice(1) }, 400);
  assert.equal((await call('/api/meta')).departments[0], '新行政部');
});
test('完整备份、重启及恢复保持账单与防重复记录；旧备份须明确保留，坏备份原子拒绝', async () => {
  backup = await call('/api/backup'); assert.ok(backup.paymentPlans.length); assert.ok(backup.expenseEntries.length); assert.ok(Object.keys(backup.paymentRequests).length);
  await stop(); await start(); let reloaded = await call('/api/backup'); assert.deepEqual(reloaded.paymentPlans, backup.paymentPlans); assert.deepEqual(reloaded.expenseEntries, backup.expenseEntries);
  await call(`/api/payment-plans/${plan.id}/payments`, 'POST', paymentRequest); assert.equal((await call('/api/backup')).expenseEntries.length, backup.expenseEntries.length, '重启后重试也不能生成重复记录');
  await call('/api/backup', 'POST', { database: backup, financeRestoreMode: 'replace' }); reloaded = await call('/api/backup'); assert.deepEqual(reloaded.paymentRequests, backup.paymentRequests);
  const old = fixture(); const before = fs.readFileSync(path.join(directory, 'db.json'), 'utf8'); await call('/api/backup', 'POST', old, 409); assert.equal(fs.readFileSync(path.join(directory, 'db.json'), 'utf8'), before);
  await call('/api/backup', 'POST', { database: old, financeRestoreMode: 'preserve' }); reloaded = await call('/api/backup'); assert.deepEqual(reloaded.expenseEntries, backup.expenseEntries); assert.ok(reloaded.contracts.some(c => c.id === contract.id));
  const broken = structuredClone(reloaded); broken.expenseEntries[0].contractId = 'missing-contract'; const valid = fs.readFileSync(path.join(directory, 'db.json'), 'utf8'); await call('/api/backup', 'POST', broken, 400); assert.equal(fs.readFileSync(path.join(directory, 'db.json'), 'utf8'), valid);
  assert.equal((await call('/api/assets'))[0].name, '回归设备'); assert.equal((await call('/api/items'))[0].stock, 10); assert.ok((await call('/api/records')).some(r => r.type === '恢复'));
});
test('写盘失败时不切换内存台账、不残留半条付款或操作留痕', async () => {
  const d = F.normalize(fixture()); d.contracts.push({ id: 'failure-contract', name: '写盘失败测试', currency: 'CNY', currencyVerified: true });
  d.paymentPlans.push({ id: 'failure-plan', contractId: 'failure-contract', title: '一期', amountMinor: 10000, currency: 'CNY', status: 'active', dueDate: '', categoryId: d.meta.expenseCategories[0].id, departmentId: d.meta.departmentRefs[0].id, createdAt: new Date().toISOString() });
  const before = JSON.stringify(d); let status;
  const originalError = console.error; console.error = () => {};
  try { await F.handle({ getDb: () => d, commit: () => { throw new Error('模拟磁盘不可写'); }, readBody: async () => ({ amount: '50', actualDate: F.today(), requestId: reqId() }), sendJson: (_res, code) => { status = code; }, sendError: (_res, code) => { status = code; } }, { method: 'POST' }, {}, ['api', 'payment-plans', 'failure-plan', 'payments'], {}); }
  finally { console.error = originalError; }
  assert.equal(status, 500); assert.equal(JSON.stringify(d), before);
});
test('损坏的已有台账启动失败，绝不自动初始化覆盖原文件', async () => {
  const badDir = path.join(directory, 'broken-db'); fs.mkdirSync(badDir); const file = path.join(badDir, 'db.json'); const content = '{broken-json'; fs.writeFileSync(file, content);
  const child = spawn(process.execPath, [path.join(root, 'server.js')], { cwd: root, env: { ...process.env, WMS_DATA_DIR: badDir }, stdio: 'ignore' });
  const code = await new Promise(r => child.once('exit', r)); assert.notEqual(code, 0); assert.equal(fs.readFileSync(file, 'utf8'), content);
});
