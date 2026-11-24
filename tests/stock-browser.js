'use strict';
const { chromium } = require('playwright');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const F = require('../payments');
const base = process.env.STOCK_PREVIEW_URL || 'http://127.0.0.1:8197';
const out = path.join(__dirname, '..', 'tmp', 'stock-verification');
const get = async route => { const res = await fetch(base + route); assert.equal(res.status, 200); return res.json(); };
(async () => {
  assert.equal((await get('/api/info')).isolated, true); assert.equal((await get('/api/records')).length, 0, '须使用全新虚构预览台账');
  fs.mkdirSync(out, { recursive: true }); const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'America/Los_Angeles', colorScheme: 'light', acceptDownloads: true }); const errors = []; page.on('pageerror', e => errors.push(e.message));
    const modal = () => page.locator('.modal').last();
    const submit = async name => { await modal().getByRole('button', { name, exact: true }).click(); await page.locator('.modal-mask').waitFor({ state: 'hidden' }); };
    const itemQty = async id => (await get('/api/items')).find(i => i.id === id).stock;
    await page.goto(base + '/#/items'); await page.locator('[data-act="item-stockin"][data-id="stock-demo-a"]').click();
    assert.equal(await modal().locator('[name="businessDate"]').inputValue(), F.today());
    await modal().locator('[name="businessDate"]').fill('2026-09-30'); await modal().locator('[name="qty"]').fill('3'); await modal().locator('[name="note"]').fill('浏览器补录入库'); await submit('确认入库'); assert.equal(await itemQty('stock-demo-a'), 13);
    await page.locator('[data-act="item-stockout"][data-id="stock-demo-a"]').click(); assert.equal(await modal().locator('[name="businessDate"]').inputValue(), F.today()); await modal().locator('[name="qty"]').fill('2'); await modal().locator('[name="holder"]').fill('测试领用人'); await submit('确认出库'); assert.equal(await itemQty('stock-demo-a'), 11);
    let records = await get('/api/records'); const incoming = records.find(r => r.type === '入库'), outgoing = records.find(r => r.type === '申领');
    await page.goto(base + '/#/records'); await page.locator('#f-records-from').waitFor(); assert.ok((await page.locator(`[data-record-id="${incoming.id}"]`).textContent()).includes('2026-09-30'));
    const undo = async (id, reason) => { await page.locator(`[data-record-id="${id}"] [data-act="stock-undo"]`).click(); await modal().locator('[name="reason"]').fill(reason); await submit('确认撤销并恢复库存'); await page.locator(`[data-record-id="${id}"]`).getByText('已撤销', { exact: true }).waitFor(); };
    await undo(outgoing.id, '浏览器撤销出库'); assert.equal(await itemQty('stock-demo-a'), 13); await undo(incoming.id, '浏览器撤销入库'); assert.equal(await itemQty('stock-demo-a'), 10);
    records = await get('/api/records'); assert.equal(records.filter(r => r.reversalOf).length, 2); assert.equal(records.filter(r => r.reversedBy).length, 2);
    await page.goto(base + '/#/dashboard'); await page.locator('[data-act="item-stockin"]').first().click(); await page.locator('#batch-pick-all').check(); await page.locator('[data-act="batch-pick-next"]').click(); await modal().locator('[name="businessDate"]').waitFor(); assert.equal(await modal().locator('[name="businessDate"]').inputValue(), F.today()); await modal().locator('[name="businessDate"]').fill('2026-10-01'); await modal().locator('[name="qty_stock-demo-a"]').fill('1'); await modal().locator('[name="qty_stock-demo-b"]').fill('2'); await submit('确认批量入库（2 项）'); assert.equal(await itemQty('stock-demo-a'), 11); assert.equal(await itemQty('stock-demo-b'), 12);
    await page.goto(base + '/#/records'); await page.locator('#f-records-from').fill('2026-10-01'); await page.locator('#f-records-from').dispatchEvent('change'); await page.locator('#f-records-to').fill('2026-10-01'); await page.locator('#f-records-to').dispatchEvent('change');
    await page.waitForFunction(() => document.querySelectorAll('[data-record-id]').length === 2); assert.ok((await page.locator('.table tbody').textContent()).includes('2026-10-01'));
    const downloading = page.waitForEvent('download'); await page.getByRole('link', { name: '⬇ 导出 CSV' }).click(); const download = await downloading; await download.saveAs(path.join(out, 'stock-filtered.csv')); const csv = fs.readFileSync(path.join(out, 'stock-filtered.csv'), 'utf8'); assert.equal(csv.split('\r\n').length, 3); assert.ok(csv.includes('业务日期,录入时间')); assert.ok(!csv.includes('浏览器补录入库'));
    await page.locator('#records-reset').click(); await page.waitForFunction(() => document.querySelectorAll('[data-record-id]').length === 6); await page.waitForFunction(() => !document.querySelector('.toast')); await page.screenshot({ path: path.join(out, 'stock-records-desktop.png'), fullPage: true, animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 }); await page.goto(base + '/#/items'); await page.locator('[data-act="item-stockout"][data-id="stock-demo-b"]').click(); await modal().locator('[name="businessDate"]').fill('2026-10-02'); await modal().locator('[name="qty"]').fill('1'); await modal().locator('[name="outType"]').selectOption('发放'); await submit('确认出库'); assert.equal(await itemQty('stock-demo-b'), 11);
    await page.goto(base + '/#/records'); await page.locator('#f-records-from').waitFor(); const mobileOut = (await get('/api/records')).find(r => r.type === '发放' && !r.reversedBy); await undo(mobileOut.id, '手机撤销错录'); assert.equal(await itemQty('stock-demo-b'), 12); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.waitForFunction(() => !document.querySelector('.toast')); await page.screenshot({ path: path.join(out, 'stock-records-mobile.png'), fullPage: true, animations: 'disabled' });
    await page.goto(base + '/#/items'); await page.locator('[data-act="item-stockin"][data-id="stock-demo-a"]').click(); assert.equal(await modal().locator('[name="businessDate"]').getAttribute('type'), 'date'); await page.screenshot({ path: path.join(out, 'stock-date-mobile.png'), fullPage: true, animations: 'disabled' }); await page.locator('.modal-close').last().click();
    await page.goto(base + '/#/expenses'); await page.locator('#expense-filter-form').waitFor();
    assert.deepEqual(errors, []); fs.writeFileSync(path.join(out, 'browser-result.json'), JSON.stringify({ passed: true, errors, checks: ['上海默认日期', '单笔补录入出库', '撤销入库和出库', '库存及反向流水', '批量业务日期', '按日期筛选和CSV', '390px实际出库与撤销', '费用页面回归'], desktop: '1440x1000', mobile: '390x844' }, null, 2)); console.log('PASS: 物资日期与撤销浏览器验收通过');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
