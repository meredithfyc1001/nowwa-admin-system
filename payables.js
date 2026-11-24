'use strict';
// 待付款整理快照与实际支出分开。已有关联计划只引用稳定ID，不复制计划或付款。
const F = require('./payments');
function validate(d) {
  const register = d.payableRegister; if (!register) return;
  if (!register.id || !Array.isArray(register.items) || register.items.length > 1000) F.fail('待付款清单格式不完整');
  F.date(register.asOf, false);
  const ids = new Set();
  for (const r of register.items) {
    if (!r.id || ids.has(r.id) || !r.sourceId || !['钉钉', '用友'].includes(r.source) || !r.title || !r.supplier) F.fail('待付款来源、事项、收款方或稳定ID无效');
    ids.add(r.id); F.currency(r.currency);
    for (const key of ['originalAmountMinor', 'knownPaidMinor', 'balanceMinor']) if (!Number.isSafeInteger(r[key]) || r[key] < 0) F.fail('待付款金额必须为非负安全整数');
    if (r.balanceMinor <= 0 || r.originalAmountMinor - r.knownPaidMinor !== r.balanceMinor) F.fail('待付款余额与已知付款扣减不一致');
    if (r.linkedPlanId) { const p = d.paymentPlans.find(p => p.id === r.linkedPlanId); if (!p || p.currency !== r.currency) F.fail('待付款清单关联计划缺失或币种不一致；请先解除或核对清单关联'); }
    if (!r.linkedPlanId) {
      const entries = d.expenseEntries.filter(e => e.payableId === r.id && e.status === 'valid');
      const paid = F.sum(entries.map(e => e.kind === 'refund' ? -e.amountMinor : e.amountMinor));
      if (paid < 0 || paid > r.balanceMinor) F.fail('待付款账单净已付超出余额；如已补付，请先更正补付款再作废退款');
    }
  }
  summary(register.items);
}
function summary(items) {
  const result = {};
  for (const r of items) { const row = result[r.currency] ||= { currency: r.currency, balanceMinor: 0, count: 0 }; row.balanceMinor = F.sum([row.balanceMinor, r.balanceMinor]); row.count++; }
  return Object.values(result).sort((a, b) => a.currency.localeCompare(b.currency));
}
function list(d, q = {}) {
  const register = d.payableRegister;
  let items = (register?.items || []).map(r => {
    const p = d.paymentPlans.find(p => p.id === r.linkedPlanId), c = p && d.contracts.find(c => c.id === p.contractId);
    return { ...r, contractId: c?.id || '', contractCode: c?.code || '', planTitle: p?.title || '', livePlanRemainingMinor: p ? F.totals(d, p).remainingMinor : null, planCancelled: p?.status === 'cancelled' };
  });
  for (const key of ['supplier', 'currency', 'source', 'currentApprover']) if (q[key]) items = items.filter(r => r[key] === q[key]);
  if (q.q) { const k = String(q.q).toLowerCase(); items = items.filter(r => [r.title, r.reason, r.supplier, r.sourceId, r.note, r.payer, r.department, r.contractCode].some(v => String(v || '').toLowerCase().includes(k))); }
  const suppliers = [...new Set(items.map(r => r.supplier))].map(supplier => ({ supplier, count: items.filter(r => r.supplier === supplier).length, summary: summary(items.filter(r => r.supplier === supplier)) })).sort((a, b) => (b.summary.find(r => r.currency === 'CNY')?.balanceMinor || 0) - (a.summary.find(r => r.currency === 'CNY')?.balanceMinor || 0) || a.supplier.localeCompare(b.supplier, 'zh'));
  const all = register?.items || [];
  return { id: register?.id || '', asOf: register?.asOf || '', scope: register?.scope || '', excluded: register?.excluded || [], sourceThreadId: register?.sourceThreadId || '', items, summary: summary(items), suppliers, count: items.length, totalCount: all.length, options: { suppliers: [...new Set(all.map(r => r.supplier))], approvers: [...new Set(all.map(r => r.currentApprover).filter(Boolean))] } };
}
function csv(result) {
  const cell = v => { let s = String(v ?? ''); if (/^\s*[=+\-@]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const decimal = require('./expenses').decimal;
  const rows = [['整理日期', '记录ID', '来源', '单号或实例ID', '事项', '收款方', '币种', '申请金额', '已知已付扣减', '整理余额待核对', '当前审批人', '审批状态', '付款核对状态', '付款公司', '预算归属部门', '预算归属月份', '关联合同', '关联计划ID', '备注']];
  for (const r of result.items) rows.push([result.asOf, r.id, r.source, r.sourceId, r.title, r.supplier, r.currency, decimal(r.originalAmountMinor, r.currency), decimal(r.knownPaidMinor, r.currency), decimal(r.balanceMinor, r.currency), r.currentApprover, r.approvalStatus, r.paymentVerification, r.payer, r.department, r.expenseMonth, r.contractCode, r.linkedPlanId, r.note]);
  return '\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n');
}
async function handle(ctx, req, res, p, q) {
  if (p[0] !== 'api' || p[1] !== 'payables') return false;
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET' && (!p[2] || p[2] === 'export')) {
      const result = list(ctx.getDb(), q);
      if (!p[2]) ctx.sendJson(res, 200, result);
      else { res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="payables.csv"' }); res.end(csv(result)); }
    } else if (req.method === 'POST' && p[2] === 'import') {
      const body = await ctx.readBody(req);
      if (!body.register || typeof body.register !== 'object') F.fail('缺少待付款整理清单');
      const result = F.transact(ctx, 'payables-import', body.operator, d => {
        if (d.payableRegister) F.fail('已有待付款清单，禁止重复覆盖；请先核对已有清单', 409);
        d.payableRegister = structuredClone(body.register); validate(d);
        F.audit(d, null, '导入', `导入待付款清单 ${d.payableRegister.id}：${d.payableRegister.items.length}笔，仅整理待核对余额；实际支出未改动`, body.operator);
        return { ok: true, id: d.payableRegister.id, count: d.payableRegister.items.length, summary: summary(d.payableRegister.items) };
      }, body);
      ctx.sendJson(res, 200, result);
    } else F.fail('当前清单为待核对整理快照，不从此处登记实际付款', 405);
  } catch (e) { ctx.sendError(res, e.status || 500, e instanceof F.BusinessError ? e.message : '待付款清单操作失败，未保存'); }
  return true;
}
module.exports = { handle, validate, list, summary, csv };
