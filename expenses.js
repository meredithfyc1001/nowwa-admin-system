'use strict';
// 行政费用账单与退款；与合同付款共享 expenseEntries 和第一批的原子事务。
const F = require('./payments');
// 行政费用统一读取待付来源及合同计划，实际收支继续只读取 expenseEntries。
function pending(d, query = {}) {
  const P = require('./payables'), source = P.list(d);
  const linked = new Set(source.items.map(r => r.linkedPlanId).filter(Boolean));
  const originals = source.items.map(r => {
    const p = r.linkedPlanId && d.paymentPlans.find(p => p.id === r.linkedPlanId);
    const actualPaid = F.sum(d.expenseEntries.filter(e => e.payableId === r.id && e.status === 'valid').map(e => e.kind === 'refund' ? -e.amountMinor : e.amountMinor));
    return { ...r, sourceBalanceMinor: r.balanceMinor, netPaidSinceImportMinor: actualPaid, balanceMinor: p ? r.livePlanRemainingMinor : r.balanceMinor - actualPaid, dueDate: p?.dueDate || '', owner: p?.owner || '', categoryId: p?.categoryId || '', departmentId: p?.departmentId || '', categoryName: p?.categorySnapshot || '', state: p?.status === 'cancelled' ? 'cancelled' : 'active' };
  });
  for (const p of d.paymentPlans.filter(p => !linked.has(p.id))) {
    const c = d.contracts.find(c => c.id === p.contractId), t = F.totals(d, p);
    originals.push({ id: 'plan:' + p.id, linkedPlanId: p.id, contractId: p.contractId, contractCode: c?.code || '', planTitle: p.title, source: '合同计划', sourceId: p.id, supplier: c?.partyB || '待补收款方', title: p.title, currency: p.currency, originalAmountMinor: p.amountMinor, knownPaidMinor: t.paidMinor, balanceMinor: t.remainingMinor, sourceBalanceMinor: p.amountMinor, livePlanRemainingMinor: t.remainingMinor, dueDate: p.dueDate || '', owner: p.owner || '', currentApprover: '', approvalStatus: p.preparation, paymentVerification: '合同计划待付款', reason: p.conditions || '', note: p.note || '', payer: c?.partyA || '', department: p.departmentSnapshot || '', categoryId: p.categoryId, departmentId: p.departmentId, categoryName: p.categorySnapshot || '', state: p.status === 'cancelled' ? 'cancelled' : 'active' });
  }
  const all = originals.filter(r => r.state === 'active' && r.balanceMinor > 0);
  let items = all;
  for (const key of ['supplier', 'currency', 'source', 'categoryId', 'departmentId']) if (query[key]) items = items.filter(r => r[key] === query[key]);
  if (query.currentApprover) items = items.filter(r => (r.currentApprover || r.owner || '待分配') === query.currentApprover);
  if (query.q) { const q = String(query.q).toLowerCase(); items = items.filter(r => [r.title, r.supplier, r.sourceId, r.reason, r.note, r.department, r.payer, r.contractCode, r.currentApprover, r.owner].some(s => String(s || '').toLowerCase().includes(q))); }
  if (query.entryId) items = items.filter(r => r.id === query.entryId);
  const suppliers = [...new Set(items.map(r => r.supplier))].map(supplier => ({ supplier, count: items.filter(r => r.supplier === supplier).length, summary: P.summary(items.filter(r => r.supplier === supplier)) })).sort((a, b) => (b.summary.find(r => r.currency === 'CNY')?.balanceMinor || 0) - (a.summary.find(r => r.currency === 'CNY')?.balanceMinor || 0));
  return { ...source, items, count: items.length, totalCount: all.length, importedCount: source.totalCount, summary: P.summary(items), suppliers, options: { suppliers: [...new Set(all.map(r => r.supplier))], currencies: [...new Set(all.map(r => r.currency))], sources: [...new Set(all.map(r => r.source))], approvers: [...new Set(all.map(r => r.currentApprover || r.owner || '待分配'))] } };
}
function overview(d) {
  const p = pending(d), actual = summarize(d.expenseEntries);
  const approvers = [...new Set(p.items.map(r => r.currentApprover || r.owner || '待分配'))].map(name => ({ name, count: p.items.filter(r => (r.currentApprover || r.owner || '待分配') === name).length })).sort((a, b) => b.count - a.count);
  return { asOf: p.asOf, pendingCount: p.count, supplierCount: p.suppliers.length, pending: p.summary, actual, actualCount: d.expenseEntries.filter(e => e.status === 'valid').length, linkedPlans: p.items.filter(r => r.linkedPlanId).length, undatedCount: p.items.filter(r => !r.dueDate).length, approvers, topSuppliers: p.suppliers.slice(0, 4) };
}
function refundedMinor(d, originalId) { return F.sum(d.expenseEntries.filter(e => e.kind === 'refund' && e.status === 'valid' && e.originalEntryId === originalId).map(e => e.amountMinor)); }
function enrich(d, e) {
  const c = d.contracts.find(c => c.id === e.contractId);
  const p = d.paymentPlans.find(p => p.id === e.paymentPlanId);
  const cat = d.meta.expenseCategories.find(c => c.id === e.categoryId);
  const parent = d.meta.expenseCategories.find(c => c.id === e.categoryParentId);
  const dept = d.meta.departmentRefs.find(x => x.id === e.departmentId);
  const original = e.kind === 'refund' ? d.expenseEntries.find(x => x.id === e.originalEntryId) : null;
  const payable = e.payableId ? d.payableRegister?.items.find(r => r.id === e.payableId) : null;
  const refunded = e.kind === 'expense' ? refundedMinor(d, e.id) : 0;
  return { ...e, payableSourceId: payable?.sourceId || '', payableTitle: payable?.title || '', categoryName: cat?.name || e.categorySnapshot || '', majorCategoryId: e.categoryParentId || e.categoryId || '', majorCategoryName: parent?.name || e.categoryParentSnapshot || cat?.name || e.categorySnapshot || '', minorCategoryName: e.categoryParentId ? cat?.name || e.categorySnapshot || '' : '', departmentName: dept?.name || e.departmentSnapshot || '', contractCode: c?.code || e.contractCodeSnapshot || '', contractName: c?.name || e.contractNameSnapshot || '', planTitle: p?.title || '', originalTitle: original?.title || '', refundedMinor: refunded, refundableMinor: e.kind === 'expense' && e.status === 'valid' ? e.amountMinor - refunded : 0, missingCategory: !e.categoryId, missingVoucher: !e.voucherUrl };
}
function filters(query) {
  const value = key => F.text(query[key], key === 'q' ? 300 : 150);
  const q = { month: value('month'), currency: value('currency'), categoryId: value('categoryId'), subcategoryId: value('subcategoryId'), departmentId: value('departmentId'), supplier: value('supplier'), q: value('q'), missing: value('missing'), kind: value('kind'), status: value('status') || 'valid', entryId: value('entryId') };
  if (q.month) { if (!/^\d{4}-\d{2}$/.test(q.month)) F.fail('月份格式须为 YYYY-MM'); F.date(q.month + '-01', false); }
  if (q.currency) F.currency(q.currency);
  if (!['', 'category', 'voucher', 'any', 'complete'].includes(q.missing)) F.fail('待补资料筛选无效');
  if (!['', 'expense', 'refund'].includes(q.kind) || !['valid', 'void', 'all'].includes(q.status)) F.fail('账单类型或状态筛选无效');
  return q;
}
function summarize(entries) {
  const result = {};
  for (const e of entries.filter(e => e.status === 'valid')) {
    const row = result[e.currency] ||= { currency: e.currency, expenseMinor: 0, refundMinor: 0, netMinor: 0, count: 0 };
    const key = e.kind === 'refund' ? 'refundMinor' : 'expenseMinor';
    row[key] = F.sum([row[key], e.amountMinor]); row.count++;
    row.netMinor = row.expenseMinor - row.refundMinor;
  }
  return Object.values(result).sort((a, b) => a.currency.localeCompare(b.currency));
}
function ledger(d, query = {}) {
  const q = filters(query);
  let entries = d.expenseEntries.map(e => enrich(d, e));
  if (q.month) entries = entries.filter(e => e.actualDate.slice(0, 7) === q.month);
  if (q.currency) entries = entries.filter(e => e.currency === q.currency);
  if (q.categoryId) entries = entries.filter(e => e.categoryId === q.categoryId || e.categoryParentId === q.categoryId);
  if (q.subcategoryId) entries = entries.filter(e => e.categoryId === q.subcategoryId);
  if (q.departmentId) entries = entries.filter(e => e.departmentId === q.departmentId);
  if (q.supplier) entries = entries.filter(e => (e.supplier || '') === q.supplier);
  if (q.kind) entries = entries.filter(e => e.kind === q.kind);
  if (q.status !== 'all') entries = entries.filter(e => e.status === q.status);
  if (q.entryId) entries = entries.filter(e => e.id === q.entryId);
  if (q.missing) entries = entries.filter(e => q.missing === 'category' ? e.missingCategory : q.missing === 'voucher' ? e.missingVoucher : q.missing === 'any' ? e.missingCategory || e.missingVoucher : !e.missingCategory && !e.missingVoucher);
  if (q.q) { const keyword = q.q.toLocaleLowerCase(); entries = entries.filter(e => [e.id, e.originalEntryId, e.title, e.supplier, e.operator, e.owner, e.note, e.refundReason, e.voidReason, e.contractCode, e.contractName, e.contractCodeSnapshot, e.planTitle, e.categoryName, e.majorCategoryName, e.departmentName].some(x => String(x || '').toLocaleLowerCase().includes(keyword))); }
  entries.sort((a, b) => b.actualDate.localeCompare(a.actualDate) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || a.id.localeCompare(b.id));
  return { entries, summary: summarize(entries), count: entries.length, validCount: entries.filter(e => e.status === 'valid').length, filters: q, options: { suppliers: [...new Set(d.expenseEntries.map(e => e.supplier).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh')), months: [...new Set(d.expenseEntries.map(e => e.actualDate.slice(0, 7)))].sort().reverse() } };
}
function decimal(n, c) {
  const value = BigInt(n), negative = value < 0n, abs = negative ? -value : value, digits = F.CURRENCIES[c], factor = 10n ** BigInt(digits);
  return (negative ? '-' : '') + (abs / factor).toString() + (digits ? '.' + (abs % factor).toString().padStart(digits, '0') : '');
}
function exportCsv(result) {
  const cell = (v, numeric = false) => { let s = String(v ?? ''); if (!numeric && /^[\s]*[=+\-@]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const headers = ['记录ID', '类型', '事项', '实际日期', '币种', '金额', '金额最小单位', '有效净额贡献', '费用大类', '费用小类', '部门', '供应商', '经办人', '凭证链接', '合同ID', '合同编号', '计划ID', '期次', '原支出ID', '退款原因', '备注', '状态', '作废原因', '参与汇总', '待付款来源ID', '来源单号'];
  const rows = result.entries.map(e => [e.id, e.kind === 'refund' ? '退款' : '支出', e.title, e.actualDate, e.currency, decimal(e.amountMinor, e.currency), e.amountMinor, decimal(e.status === 'valid' ? e.kind === 'refund' ? -e.amountMinor : e.amountMinor : 0, e.currency), e.majorCategoryName || '待补分类', e.minorCategoryName, e.departmentName, e.supplier, e.operator, e.voucherUrl, e.contractId, e.contractCode, e.paymentPlanId, e.planTitle, e.originalEntryId, e.refundReason, e.note, e.status === 'valid' ? '有效' : '已作废', e.voidReason, e.status === 'valid' ? '是' : '否', e.payableId || '', e.payableSourceId || '']);
  return '\uFEFF' + headers.map(v => cell(v)).join(',') + '\r\n' + rows.map(row => row.map((v, i) => cell(v, [5, 6, 7].includes(i))).join(',')).join('\r\n');
}
function auditEntry(d, e, type, note, operator) {
  F.audit(d, null, type, note, operator);
  Object.assign(d.records[0], { kind: 'expense', refId: e.id, refCode: e.id, refName: e.title, department: e.departmentSnapshot || '', supplier: e.supplier || '' });
}
function newExpense(d, b) {
  if (b.contractId || b.paymentPlanId || b.originalEntryId || b.kind && b.kind !== 'expense') F.fail('合同付款请从对应计划登记；退款请从原支出发起，避免重复记账');
  const source = b.payableId ? d.payableRegister?.items.find(r => r.id === b.payableId) : null;
  if (b.payableId && (!source || source.linkedPlanId)) F.fail('待付款来源不存在；已有合同计划的付款请从对应计划登记');
  if (source && b.currency && b.currency !== source.currency) F.fail('实际付款币种必须继承待付款账单');
  const title = F.text(source?.title || b.title, 120); if (!title) F.fail('事项名称不能为空');
  const currency = F.currency(source?.currency || b.currency), amountMinor = F.minor(b.amount, currency); if (amountMinor <= 0) F.fail('支出金额须大于零');
  if (source) { const row = pending(d, { entryId: source.id }).items[0]; if (!row || amountMinor > row.balanceMinor) F.fail('实际付款超过待付款账单当前剩余金额'); }
  const actualDate = F.date(b.actualDate, false); if (actualDate > F.today()) F.fail('实际支出日期不能在未来');
  const categoryId = F.text(b.categoryId, 100); if (categoryId) F.reference(d.meta.expenseCategories, categoryId, null, '费用分类');
  const department = F.reference(d.meta.departmentRefs, b.departmentId, null, '承担部门');
  const nature = F.text(b.nature || '费用'); if (!['费用', '押金', '其他现金流'].includes(nature)) F.fail('款项性质无效');
  return { id: F.id(), kind: 'expense', status: 'valid', contractId: '', paymentPlanId: '', ...(source ? { payableId: source.id } : {}), title, currency, amountMinor, actualDate, expenseMonth: '', ...F.categoryFields(d, categoryId), departmentId: department.id, departmentSnapshot: department.name, supplier: F.text(source?.supplier || b.supplier, 150), operator: F.text(b.operator, 100), owner: F.text(b.owner, 100), nature, voucherUrl: F.voucher(b.voucherUrl), note: F.text(b.note), requestId: b.requestId, createdAt: F.stamp() };
}
function makeRefund(d, original, b) {
  if (original.kind !== 'expense' || original.status !== 'valid') F.fail('只能从有效的原支出 / 合同付款登记退款');
  if (b.currency && b.currency !== original.currency || b.contractId && b.contractId !== original.contractId || b.paymentPlanId && b.paymentPlanId !== original.paymentPlanId) F.fail('退款币种与合同 / 计划关联必须继承原支出');
  const amountMinor = F.minor(b.amount, original.currency); if (amountMinor <= 0) F.fail('退款金额须大于零');
  if (amountMinor > original.amountMinor - refundedMinor(d, original.id)) F.fail('退款超过原记录可退余额');
  const actualDate = F.date(b.actualDate, false); if (actualDate > F.today() || actualDate < original.actualDate) F.fail('退款日期不能在未来或早于原付款日期');
  const reason = F.text(b.reason); if (!reason) F.fail('退款原因不能为空');
  return { id: F.id(), kind: 'refund', status: 'valid', originalEntryId: original.id, ...(original.payableId ? { payableId: original.payableId } : {}), contractId: original.contractId || '', paymentPlanId: original.paymentPlanId || '', title: (original.title.slice(0, 114) + ' · 退款'), currency: original.currency, amountMinor, actualDate, expenseMonth: original.expenseMonth || '', categoryId: original.categoryId || '', categorySnapshot: original.categorySnapshot || '', categoryParentId: original.categoryParentId || '', categoryParentSnapshot: original.categoryParentSnapshot || '', departmentId: original.departmentId, departmentSnapshot: original.departmentSnapshot, supplier: original.supplier || '', owner: original.owner || '', operator: F.text(b.operator, 100), nature: original.nature || '费用', serviceStart: original.serviceStart || '', serviceEnd: original.serviceEnd || '', contractCodeSnapshot: original.contractCodeSnapshot || '', contractNameSnapshot: original.contractNameSnapshot || '', refundReason: reason, voucherUrl: F.voucher(b.voucherUrl), note: F.text(b.note), requestId: b.requestId, createdAt: F.stamp() };
}
function voidEntry(d, e, b) {
  const reason = F.text(b.reason); if (!reason) F.fail('作废原因不能为空');
  if (e.status === 'void') return { ok: true };
  if (e.kind === 'expense' && d.expenseEntries.some(r => r.originalEntryId === e.id && r.status === 'valid')) F.fail('原记录存在有效退款，请先更正退款，不能直接作废原支出');
  e.status = 'void'; e.voidReason = reason; e.voidedAt = F.stamp(); e.voidedBy = F.text(b.operator, 100);
  auditEntry(d, e, '作废', `作废${e.kind === 'refund' ? '退款' : '支出'} ${e.id}：${reason}`, b.operator);
  // 通用事务随后校验净已付；如退款后已补付，不允许作废退款造成超付。
  return { ok: true };
}
function updateDetails(d, e, b) {
  if (e.status !== 'valid') F.fail('已作废记录不可补充资料');
  if (Object.keys(b).some(k => !['categoryId', 'voucherUrl', 'note', 'operator'].includes(k))) F.fail('此入口只修改分类、凭证和备注；金额或日期错误请作废重录');
  const patch = {};
  if (b.voucherUrl !== undefined) patch.voucherUrl = F.voucher(b.voucherUrl);
  if (b.note !== undefined) patch.note = F.text(b.note);
  if (b.categoryId !== undefined) {
    if (e.kind === 'refund') F.fail('退款费用归属继承原支出，请在原支出补充分类');
    const key = F.text(b.categoryId, 100); if (key) F.reference(d.meta.expenseCategories, key, e.categoryId, '费用分类');
    Object.assign(patch, F.categoryFields(d, key));
  }
  const save = (entry, values) => { const before = Object.fromEntries(Object.keys(values).map(k => [k, entry[k] ?? ''])); if (Object.keys(values).every(k => before[k] === values[k])) return; (entry.documentationHistory ||= []).push({ at: F.stamp(), operator: F.text(b.operator, 100), before }); Object.assign(entry, values); };
  save(e, patch);
  if (b.categoryId !== undefined) for (const refund of d.expenseEntries.filter(r => r.originalEntryId === e.id)) save(refund, F.categoryFields(d, e.categoryId));
  auditEntry(d, e, '编辑', `补充账单资料 ${e.id}（金额、日期与关联未改动）`, b.operator);
  return { entry: enrich(d, e) };
}
async function handle(ctx, req, res, p, query) {
  if (p[0] !== 'api' || p[1] !== 'expense-entries') return false;
  res.setHeader('Cache-Control', 'no-store');
  try {
    const method = req.method;
    if (method === 'GET' && p[2] === 'pending') { ctx.sendJson(res, 200, pending(ctx.getDb(), query)); return true; }
    if (method === 'GET' && p[2] === 'overview') { ctx.sendJson(res, 200, overview(ctx.getDb())); return true; }
    if (method === 'GET' && (!p[2] || p[2] === 'export')) {
      if (p[2] === 'export' && query.view === 'pending') { const result = pending(ctx.getDb(), query); res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="expenses-pending.csv"' }); res.end(require('./payables').csv(result).replace('整理余额待核对', '当前待付余额')); return true; }
      const result = ledger(ctx.getDb(), query);
      if (!p[2]) ctx.sendJson(res, 200, result);
      else { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="expenses-${F.today()}.csv"` }); res.end(exportCsv(result)); }
      return true;
    }
    if (method === 'GET' && p[2] && !p[3]) {
      const d = ctx.getDb(), e = d.expenseEntries.find(x => x.id === p[2]); if (!e) F.fail('账单记录不存在', 404);
      ctx.sendJson(res, 200, { entry: enrich(d, e), refunds: d.expenseEntries.filter(r => r.originalEntryId === e.id).map(r => enrich(d, r)) }); return true;
    }
    if (method !== 'POST' && method !== 'PATCH') F.fail('金额、日期或关联不可直接修改，请作废后重新登记', 405);
    const b = await ctx.readBody(req);
    const result = F.transact(ctx, `expense-entries:${p[2] || 'new'}:${p[3] || method}`, b.operator, d => {
      if (method === 'POST' && !p[2]) { const entry = newExpense(d, b); d.expenseEntries.push(entry); auditEntry(d, entry, entry.payableId ? '付款' : '支出', `登记${entry.payableId ? '待付款账单实际付款' : '零星支出'} ${entry.id}，${entry.currency} 最小单位 ${entry.amountMinor}${entry.payableId ? '，来源 ' + entry.payableId : ''}`, b.operator); return { entry: enrich(d, entry) }; }
      const e = d.expenseEntries.find(x => x.id === p[2]); if (!e) F.fail('账单记录不存在', 404);
      if (method === 'POST' && p[3] === 'refunds') { const entry = makeRefund(d, e, b); d.expenseEntries.push(entry); auditEntry(d, entry, '退款', `登记退款 ${entry.id}，原记录 ${e.id}，${entry.currency} 最小单位 ${entry.amountMinor}：${entry.refundReason}`, b.operator); return { entry: enrich(d, entry), original: enrich(d, e) }; }
      if (method === 'POST' && p[3] === 'void') return voidEntry(d, e, b);
      if (method === 'PATCH' && p[3] === 'details') return updateDetails(d, e, b);
      F.fail('未知账单操作', 404);
    }, method === 'POST' && (!p[2] || p[3] === 'refunds') ? b : null);
    ctx.sendJson(res, 200, result);
  } catch (e) { ctx.sendError(res, e.status || 500, e instanceof F.BusinessError ? e.message : '账单操作未保存，请检查服务日志后重试'); if (!(e instanceof F.BusinessError)) console.error('[EXPENSE]', e); }
  return true;
}
module.exports = { handle, ledger, summarize, exportCsv, enrich, refundedMinor, decimal, pending, overview };
