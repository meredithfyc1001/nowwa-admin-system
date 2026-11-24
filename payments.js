'use strict';
// 付款计划及费用账单的共同业务规则；仅依赖 Node 内置模块。
const crypto = require('crypto');
const CURRENCIES = { CNY: 2, USD: 2, EUR: 2, HKD: 2, GBP: 2, SGD: 2, AUD: 2, CAD: 2, JPY: 0, KRW: 0, KWD: 3 };
const PREPARATION = ['待准备', '待验收', '待收票', '待审批', '可付款'];
const CATEGORY_NAMES = ['办公费', '员工福利', '房租', '保洁', '保安', '绿植', '客情咖啡', '零食', '酒水', '用车', '维修费', '其他'];
class BusinessError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
const fail = (message, status) => { throw new BusinessError(message, status); };
const text = (v, max = 2000) => { if (v != null && typeof v !== 'string') fail('文字字段格式不正确'); const s = (v || '').trim(); if (s.length > max) fail(`文字不能超过 ${max} 字`); return s; };
const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const id = () => crypto.randomUUID();
const stamp = () => new Date().toISOString();
const shanghaiDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
function today(now = new Date()) { return shanghaiDate.format(now); }
function date(value, optional = true) {
  const s = text(value, 10);
  if (!s && optional) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || s < '1900-01-01' || s > '9999-12-31') fail('日期须为有效的 YYYY-MM-DD');
  const d = new Date(s + 'T00:00:00Z');
  if (isNaN(d) || d.toISOString().slice(0, 10) !== s) fail('日期不存在');
  return s;
}
function addDays(s, n) { const d = new Date(date(s, false) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function addMonths(s, n) {
  date(s, false);
  const [y, m, day] = s.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return date(first.toISOString().slice(0, 10), false);
}
function currency(v) { const c = text(v, 3); if (!Object.hasOwn(CURRENCIES, c)) fail('请选择支持的币种'); return c; }
function minor(value, c) {
  currency(c);
  // 不以浮点乘法转换金额；API 要求金额为普通十进制字符串。
  if (typeof value !== 'string' || !/^\d+(\.\d+)?$/.test(value.trim())) fail('金额须为普通十进制数字，不能使用科学计数法');
  const [whole, fraction = ''] = value.trim().split('.');
  const digits = CURRENCIES[c];
  if (fraction.length > digits) fail(`${c} 最多 ${digits} 位小数`);
  const n = BigInt(whole) * (10n ** BigInt(digits)) + BigInt(fraction.padEnd(digits, '0') || '0');
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) fail('金额超出安全范围');
  return Number(n);
}
function sum(values) { return values.reduce((a, b) => { const n = a + b; if (!Number.isSafeInteger(n)) fail('金额合计超出安全范围'); return n; }, 0); }
function voucher(value) {
  const s = text(value); if (!s) return '';
  let u; try { u = new URL(s); } catch { fail('凭证链接须为完整的 http / https 地址'); }
  if (!['http:', 'https:'].includes(u.protocol)) fail('凭证链接仅支持 http / https');
  return s;
}
function categoryFields(d, key) {
  if (!key) return { categoryId: '', categorySnapshot: '', categoryParentId: '', categoryParentSnapshot: '' };
  const c = d.meta.expenseCategories.find(x => x.id === key); if (!c) fail('费用分类不存在');
  const parent = c.parentId ? d.meta.expenseCategories.find(x => x.id === c.parentId) : null;
  return { categoryId: c.id, categorySnapshot: c.name, categoryParentId: parent?.id || '', categoryParentSnapshot: parent?.name || '' };
}
function normalizeDepartments(d) {
  if (!Array.isArray(d.meta.departmentRefs)) d.meta.departmentRefs = [];
  const names = new Set(d.meta.departments || []);
  for (const r of d.meta.departmentRefs) r.active = names.has(r.name);
  for (const name of names) if (!d.meta.departmentRefs.some(r => r.name === name)) {
    let key = 'dept-' + hash(name).slice(0, 20);
    if (d.meta.departmentRefs.some(r => r.id === key)) key = 'dept-' + hash([name, d.meta.departmentRefs.map(r => r.id)]).slice(0, 20);
    d.meta.departmentRefs.push({ id: key, name, active: true });
  }
}
function normalize(d) {
  d.meta ||= {};
  if (d.schemaVersion >= 2 && (!Array.isArray(d.paymentPlans) || !Array.isArray(d.expenseEntries) || !Array.isArray(d.meta.expenseCategories) || !Array.isArray(d.meta.departmentRefs) || !d.paymentRequests || typeof d.paymentRequests !== 'object' || Array.isArray(d.paymentRequests))) fail('新版数据文件的付款模块不完整，已停止加载，原文件未覆盖');
  for (const key of ['paymentPlans', 'expenseEntries']) if (Object.hasOwn(d, key) && !Array.isArray(d[key])) fail('付款模块数据格式错误，原文件未覆盖');
  if (!Array.isArray(d.paymentPlans)) d.paymentPlans = [];
  if (!Array.isArray(d.expenseEntries)) d.expenseEntries = [];
  if (!d.paymentRequests || typeof d.paymentRequests !== 'object' || Array.isArray(d.paymentRequests)) d.paymentRequests = {};
  if (!Array.isArray(d.meta.expenseCategories)) d.meta.expenseCategories = CATEGORY_NAMES.map((name, n) => ({ id: 'expense-category-' + n, name, parentId: '', active: true }));
  for (const e of d.expenseEntries) if (!Object.hasOwn(e, 'categoryParentId')) {
    const fields = categoryFields(d, e.categoryId);
    e.categoryParentId = fields.categoryParentId; e.categoryParentSnapshot = fields.categoryParentSnapshot;
  }
  normalizeDepartments(d);
  if (!Number.isInteger(d.meta.paymentReminderDays) || d.meta.paymentReminderDays < 1 || d.meta.paymentReminderDays > 90) d.meta.paymentReminderDays = 7;
  for (const [n, c] of (d.contracts || []).entries()) {
    if (!c.id) c.id = 'legacy-contract-' + hash([n, c.code, c.name]).slice(0, 24);
    if (!Object.hasOwn(CURRENCIES, c.currency)) { c.currency = ''; c.currencyVerified = false; }
    if (!c.currencyVerified) c.amountMinor = null;
  }
  d.schemaVersion = 2;
  return d;
}
function totals(d, p, on = today()) {
  const paidMinor = sum(d.expenseEntries.filter(e => e.paymentPlanId === p.id && e.status === 'valid').map(e => e.kind === 'refund' ? -e.amountMinor : e.amountMinor));
  const remainingMinor = p.amountMinor - paidMinor;
  return { paidMinor, remainingMinor, paymentStatus: paidMinor === 0 ? '未付' : remainingMinor === 0 ? '已付清' : '部分付款', overdue: p.status !== 'cancelled' && remainingMinor > 0 && !!p.dueDate && p.dueDate < on };
}
function group(plans, value = 'remainingMinor') {
  const result = {};
  for (const p of plans) result[p.currency] = sum([result[p.currency] || 0, p[value]]);
  return result;
}
function contractSummary(d, contractId) {
  const plans = d.paymentPlans.filter(p => p.contractId === contractId && p.status !== 'cancelled').map(p => ({ ...p, ...totals(d, p) }));
  return { count: plans.length, pendingCount: plans.filter(p => p.remainingMinor > 0).length, remaining: group(plans), planned: group(plans, 'amountMinor') };
}
function reminders(d, on = today()) {
  date(on, false);
  const days = d.meta.paymentReminderDays;
  const until = addDays(on, days - 1);
  const pending = d.paymentPlans.map(p => ({ ...p, ...totals(d, p, on) })).filter(p => p.status !== 'cancelled' && p.remainingMinor > 0).map(p => {
    const c = d.contracts.find(c => c.id === p.contractId);
    return { ...p, contractCode: c?.code || '', contractName: c?.name || '', contractArchived: !!c?.archivedAt };
  }).sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.title.localeCompare(b.title, 'zh'));
  const make = list => ({ count: list.length, amounts: group(list), items: list });
  return { today: on, days, until, month: make(pending.filter(p => p.dueDate && p.dueDate.slice(0, 7) === on.slice(0, 7))), upcoming: make(pending.filter(p => p.dueDate >= on && p.dueDate <= until)), overdue: make(pending.filter(p => p.overdue)), undated: make(pending.filter(p => !p.dueDate)), unverifiedContracts: d.contracts.filter(c => !c.currencyVerified).length };
}
function reference(list, value, oldValue, label) {
  const key = text(value, 100);
  const ref = list.find(r => r.id === key);
  if (!ref || (!ref.active && key !== oldValue)) fail(`请选择有效的${label}`);
  return ref;
}
function planData(d, c, b, old = null) {
  const title = text(b.title, 120); if (!title) fail('期次 / 名称不能为空');
  const cur = currency(b.currency);
  const amountMinor = minor(b.amount, cur); if (amountMinor <= 0) fail('应付金额须大于零');
  const dueDate = date(b.dueDate), serviceStart = date(b.serviceStart), serviceEnd = date(b.serviceEnd);
  if (serviceStart && serviceEnd && serviceEnd < serviceStart) fail('服务结束日不能早于开始日');
  const category = reference(d.meta.expenseCategories, b.categoryId, old?.categoryId, '费用分类');
  const department = reference(d.meta.departmentRefs, b.departmentId, old?.departmentId, '承担部门');
  const preparation = text(b.preparation || '待准备'); if (!PREPARATION.includes(preparation)) fail('资料准备状态不正确');
  const nature = text(b.nature || '费用'); if (!['费用', '押金', '其他现金流'].includes(nature)) fail('款项性质不正确');
  if (!c.currencyVerified) fail('请先核对合同总额币种；不要根据旧“元”标签推断');
  if (old) {
    if (old.status === 'cancelled') fail('已取消计划不可编辑；请另建计划');
    const entries = d.expenseEntries.filter(e => e.paymentPlanId === old.id);
    if (entries.length && old.currency !== cur) fail('已有付款历史的计划不能修改币种');
    if (amountMinor < totals(d, old).paidMinor) fail('计划金额不能小于有效已付金额');
  }
  return { title, currency: cur, amountMinor, dueDate, serviceStart, serviceEnd, categoryId: category.id, categorySnapshot: category.name, departmentId: department.id, departmentSnapshot: department.name, owner: text(b.owner, 100), preparation, nature, conditions: text(b.conditions), note: text(b.note) };
}
function preview(d, c, b) {
  const count = Number(b.count), step = { monthly: 1, quarterly: 3, yearly: 12 }[b.frequency];
  if (!step || !Number.isInteger(count) || count < 1 || count > 120) fail('周期须为月 / 季 / 年，期数须为 1–120');
  const first = date(b.firstDueDate, false), start = date(b.serviceStart);
  return Array.from({ length: count }, (_, i) => {
    const raw = { ...b, title: `${text(b.title || '付款', 100)} · 第${i + 1}期`, dueDate: addMonths(first, step * i), serviceStart: start ? addMonths(start, step * i) : '', serviceEnd: start ? addDays(addMonths(start, step * (i + 1)), -1) : '' };
    const p = planData(d, c, raw);
    return { ...p, amount: b.amount };
  });
}
function audit(d, c, type, note, operator = '') {
  d.records ||= []; d.seq ||= {};
  d.records.unshift({ id: id(), time: stamp(), kind: 'contract', type, refId: c?.id || '', refCode: c?.code || '', refName: c?.name || '付款与费用数据', qty: 0, operator: text(operator, 100), department: '', supplier: '', note });
  d.seq.RC = (d.seq.RC || 0) + 1;
  if (d.records.length > 5000) d.records.length = 5000;
}
function transact(ctx, action, operator, run, request = null) {
  const current = ctx.getDb();
  let requestKey, fingerprint;
  if (request) {
    const key = text(request.requestId, 120);
    if (!/^[a-zA-Z0-9_-]{16,120}$/.test(key)) fail('缺少有效防重复标识，请重新打开表单');
    requestKey = `${action}:${key}`;
    fingerprint = hash(request);
    const prior = current.paymentRequests[requestKey];
    if (prior) { if (prior.fingerprint !== fingerprint) fail('同一防重复标识提交了不同内容，请核对原记录后重新打开表单', 409); return prior.result; }
  }
  const next = structuredClone(current);
  const result = run(next);
  validateFinance(next); // 统一核验付款、退款上限、关联和分币种汇总，失败不保存。
  if (requestKey) next.paymentRequests[requestKey] = { fingerprint, result, createdAt: stamp() };
  // 保存成功后才替换内存数据，写盘失败不会留下半条付款或半条流水。
  ctx.commit(next);
  return result;
}
function validateFinance(d) {
  if (d.payableRegister) require('./payables').validate(d);
  const unique = (list, label) => { const ids = list.map(x => x.id); if (ids.some(x => typeof x !== 'string' || !x) || new Set(ids).size !== ids.length) fail(`${label} ID 缺失或重复`); };
  unique(d.contracts, '合同'); unique(d.paymentPlans, '计划'); unique(d.expenseEntries, '账单'); unique(d.meta.expenseCategories, '分类'); unique(d.meta.departmentRefs, '部门');
  for (const p of d.paymentPlans) {
    if (!p.title || typeof p.title !== 'string' || typeof p.createdAt !== 'string') fail('备份计划名称或创建时间缺失');
    if (!d.contracts.some(c => c.id === p.contractId)) fail('备份中付款计划缺少关联合同');
    currency(p.currency); if (!Number.isSafeInteger(p.amountMinor) || p.amountMinor <= 0) fail('备份计划金额无效');
    date(p.dueDate); date(p.serviceStart); date(p.serviceEnd);
    if (!['active', 'cancelled'].includes(p.status) || (p.status === 'cancelled' && !p.cancelReason)) fail('备份计划状态或取消原因无效');
    if (!d.meta.expenseCategories.some(r => r.id === p.categoryId) || !d.meta.departmentRefs.some(r => r.id === p.departmentId)) fail('备份计划分类或部门关联缺失');
  }
  for (const e of d.expenseEntries) {
    if (e.payableId) { const source = d.payableRegister?.items?.find(r => r.id === e.payableId); if (!source || source.linkedPlanId || source.currency !== e.currency) fail('费用记录的待付款来源缺失或关联不一致'); }
    voucher(e.voucherUrl);
    currency(e.currency); date(e.actualDate, false);
    if (!Number.isSafeInteger(e.amountMinor) || e.amountMinor <= 0 || !['expense', 'refund'].includes(e.kind) || !['valid', 'void'].includes(e.status)) fail('备份账单金额或状态无效');
    if (e.status === 'void' && !e.voidReason) fail('作废账单缺少原因');
    if (e.contractId && !d.contracts.some(c => c.id === e.contractId)) fail('备份账单缺少关联合同');
    if (e.paymentPlanId) { const p = d.paymentPlans.find(p => p.id === e.paymentPlanId); if (!p || p.contractId !== e.contractId || p.currency !== e.currency) fail('备份账单与计划关联不一致'); }
    if ((e.categoryId && !d.meta.expenseCategories.some(r => r.id === e.categoryId)) || !d.meta.departmentRefs.some(r => r.id === e.departmentId)) fail('账单分类或部门关联缺失');
    if (e.categoryParentId && !d.meta.expenseCategories.some(r => r.id === e.categoryParentId)) fail('账单费用大类关联缺失');
    if (e.kind === 'refund') {
      const original = d.expenseEntries.find(r => r.id === e.originalEntryId && r.kind === 'expense');
      if (!original || original.currency !== e.currency || (original.contractId || '') !== (e.contractId || '') || (original.paymentPlanId || '') !== (e.paymentPlanId || '') || (original.payableId || '') !== (e.payableId || '')) fail('退款与原付款的币种或关联不一致');
      if (!e.refundReason || e.actualDate < original.actualDate) fail('退款须有原因，日期不能早于原付款');
      if (e.status === 'valid' && original.status !== 'valid') fail('原付款已作废，不能保留有效退款');
    }
  }
  for (const e of d.expenseEntries.filter(e => e.kind === 'expense')) {
    const refunded = sum(d.expenseEntries.filter(r => r.originalEntryId === e.id && r.status === 'valid' && r.kind === 'refund').map(r => r.amountMinor));
    if (refunded > e.amountMinor) fail('累计退款超过原付款可退金额');
  }
  for (const cur of Object.keys(CURRENCIES)) for (const kind of ['expense', 'refund']) sum(d.expenseEntries.filter(e => e.currency === cur && e.kind === kind && e.status === 'valid').map(e => e.amountMinor));
  for (const p of d.paymentPlans) { const t = totals(d, p); if (t.paidMinor < 0 || t.remainingMinor < 0) fail('净已付超出计划范围；如已补付，请先更正补付款再作废退款'); }
  for (const c of d.contracts) contractSummary(d, c.id);
  reminders(d);
}
function restoreDatabase(current, source, mode, payableRestoreMode) {
  const next = structuredClone(source);
  if (current.payableRegister && !Object.hasOwn(next, 'payableRegister') && payableRestoreMode !== 'replace') fail('此备份不含当前待付款清单，恢复会移除该清单；须明确确认移除或使用完整新备份', 409);
  const hasPlans = Object.hasOwn(next, 'paymentPlans'), hasEntries = Object.hasOwn(next, 'expenseEntries');
  if (hasPlans !== hasEntries || (hasPlans && (!Array.isArray(next.paymentPlans) || !Array.isArray(next.expenseEntries)))) fail('备份付款模块不完整，已拒绝恢复');
  if (!hasPlans) {
    if (mode !== 'preserve') fail('旧备份不含付款模块。请明确选择保留当前付款计划、账单、分类和关联合同后恢复', 409);
    next.paymentPlans = structuredClone(current.paymentPlans);
    next.expenseEntries = structuredClone(current.expenseEntries);
    next.paymentRequests = structuredClone(current.paymentRequests);
    next.meta ||= {};
    for (const key of ['expenseCategories', 'departmentRefs', 'paymentReminderDays']) next.meta[key] = structuredClone(current.meta[key]);
    const linked = new Set([...next.paymentPlans, ...next.expenseEntries].map(x => x.contractId).filter(Boolean));
    next.contracts = (next.contracts || []).filter(c => !linked.has(c.id));
    next.contracts.push(...structuredClone(current.contracts.filter(c => linked.has(c.id))));
    // 保留金融部门的可用名称，避免旧备份使已使用部门失去可编辑入口。
    next.meta.departments = [...new Set([...(next.meta.departments || []), ...current.meta.departmentRefs.filter(x => x.active).map(x => x.name)])];
  } else {
    if (!next.meta || !Array.isArray(next.meta.expenseCategories) || !Array.isArray(next.meta.departmentRefs) || !next.paymentRequests || typeof next.paymentRequests !== 'object' || Array.isArray(next.paymentRequests)) fail('新备份缺少费用分类、部门或防重复记录，已拒绝恢复');
  }
  normalize(next); validateFinance(next);
  audit(next, null, '恢复', hasPlans ? '完整恢复备份（含付款计划、费用账单及防重复记录）' : '恢复旧备份：明确保留当前付款模块、分类及关联合同');
  return next;
}
async function handle(ctx, req, res, p, query) {
  const isFinance = p[0] === 'api' && p[1] === 'finance';
  const contractRoute = p[0] === 'api' && p[1] === 'contracts' && p[2] && ['payment-detail', 'payment-preview', 'payment-plans', 'currency', 'archive'].includes(p[3]);
  const planRoute = p[0] === 'api' && p[1] === 'payment-plans';
  if (!isFinance && !contractRoute && !planRoute) return false;
  const send = result => ctx.sendJson(res, 200, result);
  try {
    const method = req.method;
    if (isFinance && method === 'GET' && p[2] === 'reminders') { send(reminders(ctx.getDb())); return true; }
    if (isFinance && method === 'GET' && p[2] === 'meta') { const d = ctx.getDb(); send({ currencies: CURRENCIES, preparation: PREPARATION, categories: d.meta.expenseCategories, departments: d.meta.departmentRefs, reminderDays: d.meta.paymentReminderDays }); return true; }
    if (isFinance && method === 'PUT' && p[2] === 'meta') {
      const b = await ctx.readBody(req);
      send(transact(ctx, 'finance-meta', b.operator, d => {
        if (b.reminderDays !== undefined) { const n = Number(b.reminderDays); if (!Number.isInteger(n) || n < 1 || n > 90) fail('提醒天数须为 1–90'); d.meta.paymentReminderDays = n; }
        for (const [key, target] of [['categories', 'expenseCategories'], ['departments', 'departmentRefs']]) if (b[key] !== undefined) {
          if (!Array.isArray(b[key]) || !b[key].length || b[key].length > 500) fail('分类 / 部门列表格式无效');
          const prior = d.meta[target];
          const list = b[key].map(r => ({ id: text(r.id, 100) || id(), name: text(r.name, 100), active: r.active !== false, ...(key === 'categories' ? { parentId: text(r.parentId, 100) } : {}) }));
          if (list.some(r => !r.name) || new Set(list.map(r => r.id)).size !== list.length || new Set(list.map(r => r.name)).size !== list.length) fail('分类 / 部门 ID 或名称缺失、重复');
          for (const old of prior) if (!list.some(r => r.id === old.id)) fail('已有分类 / 部门请停用，不要删除');
          if (key === 'categories') for (const r of list) if (r.parentId && (!list.some(x => x.id === r.parentId && !x.parentId) || r.parentId === r.id)) fail('小类须关联有效的大类（最多两级）');
          d.meta[target] = list;
          if (key === 'departments') d.meta.departments = list.filter(r => r.active).map(r => r.name);
        }
        audit(d, null, '编辑', '维护费用分类、部门或付款提醒参数', b.operator);
        return { ok: true };
      })); return true;
    }
    if (contractRoute) {
      const contractId = decodeURIComponent(p[2]);
      if (method === 'GET' && p[3] === 'payment-detail') {
        const d = ctx.getDb(), c = d.contracts.find(c => c.id === contractId); if (!c) fail('合同不存在', 404);
        send({ contract: { ...c, files: ctx.files(c) }, plans: d.paymentPlans.filter(x => x.contractId === c.id).map(x => ({ ...x, ...totals(d, x) })).sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.createdAt.localeCompare(b.createdAt)), entries: d.expenseEntries.filter(x => x.contractId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), summary: contractSummary(d, c.id) }); return true;
      }
      const b = await ctx.readBody(req);
      if (p[3] === 'payment-preview' && method === 'POST') {
        const d = ctx.getDb(), c = d.contracts.find(c => c.id === contractId);
        if (!c) fail('合同不存在', 404);
        if (c.archivedAt) fail('归档合同不能新增计划');
        send({ items: preview(d, c, b), today: today() }); return true;
      }
      const result = transact(ctx, p[3] + ':' + contractId, b.operator, d => {
        const c = d.contracts.find(c => c.id === contractId); if (!c) fail('合同不存在', 404);
        if (p[3] === 'currency' && method === 'PUT') {
          c.currency = currency(b.currency); c.currencyVerified = true;
          c.amountMinor = c.amount == null ? null : minor(c.amountDecimal ?? String(c.amount), c.currency);
          audit(d, c, '编辑', `人工核对合同总额币种：${c.currency}`, b.operator); return { ok: true };
        }
        if (p[3] === 'archive' && method === 'POST') {
          const reason = text(b.reason); if (!reason) fail('归档 / 恢复原因不能为空');
          c.archivedAt = b.archived === false ? '' : stamp(); c.archiveReason = reason;
          audit(d, c, '编辑', `${c.archivedAt ? '归档' : '恢复归档'}合同：${reason}（保留全部付款历史与未结款）`, b.operator); return { ok: true };
        }
        if (c.archivedAt) fail('归档合同不能新增计划；请先恢复归档');
        if (p[3] === 'payment-plans' && method === 'POST') {
          const raw = b.items || [b]; if (!Array.isArray(raw) || !raw.length || raw.length > 120) fail('一次可保存 1–120 个计划');
          const plans = raw.map(x => ({ ...planData(d, c, x), id: id(), contractId: c.id, contractCodeSnapshot: c.code, contractNameSnapshot: c.name, status: 'active', createdAt: stamp(), updatedAt: stamp() }));
          if (Array.isArray(b.items) && plans.some(x => x.dueDate && x.dueDate < today()) && b.confirmPast !== true) fail('批量计划含过去日期，请明确确认后保存，系统不会推断历史欠款');
          d.paymentPlans.push(...plans); contractSummary(d, c.id);
          audit(d, c, '新增', `新增付款计划 ${plans.length} 期（未登记实际付款）`, b.operator); return { plans };
        }
        fail('未知付款操作', 404);
      }, p[3] === 'payment-plans' ? b : null);
      send(result); return true;
    }
    const b = ['POST', 'PUT'].includes(method) ? await ctx.readBody(req) : {};
    send(transact(ctx, `${p[1]}:${p[2]}:${p[3] || method}`, b.operator, d => {
      if (planRoute) {
        const plan = d.paymentPlans.find(x => x.id === p[2]); if (!plan) fail('付款计划不存在', 404);
        const c = d.contracts.find(c => c.id === plan.contractId);
        if (method === 'PUT' && !p[3]) { Object.assign(plan, planData(d, c, b, plan), { updatedAt: stamp() }); contractSummary(d, c.id); audit(d, c, '编辑', `修改付款计划：${plan.title}`, b.operator); return { ...plan, ...totals(d, plan) }; }
        if (method === 'POST' && p[3] === 'cancel') { const reason = text(b.reason); if (!reason) fail('取消原因不能为空'); if (plan.status === 'cancelled') return { ok: true }; plan.status = 'cancelled'; plan.cancelReason = reason; plan.cancelledAt = stamp(); audit(d, c, '编辑', `取消付款计划 ${plan.title}：${reason}（保留付款历史）`, b.operator); return { ok: true }; }
        if (method === 'DELETE' && !p[3]) { if (d.expenseEntries.some(e => e.paymentPlanId === plan.id)) fail('此计划已有付款历史（含作废记录），不能删除；可填写原因取消', 409); d.paymentPlans = d.paymentPlans.filter(x => x.id !== plan.id); audit(d, c, '删除', `删除无付款历史的计划：${plan.title}`); return { ok: true }; }
        if (method === 'POST' && p[3] === 'payments') {
          if (plan.status === 'cancelled') fail('已取消的计划不能登记付款');
          const amountMinor = minor(b.amount, plan.currency); if (amountMinor <= 0) fail('实际付款金额须大于零');
          const remaining = totals(d, plan).remainingMinor; if (amountMinor > remaining) fail('实际付款超过剩余应付；请核对或先明确调整计划');
          const actualDate = date(b.actualDate, false); if (actualDate > today()) fail('实际付款日期不能在未来；未来付款请维护计划');
          const voucherUrl = voucher(b.voucherUrl);
          const entry = { id: id(), contractId: c.id, paymentPlanId: plan.id, kind: 'expense', status: 'valid', title: plan.title, amountMinor, currency: plan.currency, actualDate, expenseMonth: plan.serviceStart ? plan.serviceStart.slice(0, 7) : '', categoryId: plan.categoryId, categorySnapshot: d.meta.expenseCategories.find(r => r.id === plan.categoryId)?.name || plan.categorySnapshot, departmentId: plan.departmentId, departmentSnapshot: d.meta.departmentRefs.find(r => r.id === plan.departmentId)?.name || plan.departmentSnapshot, owner: plan.owner, nature: plan.nature, serviceStart: plan.serviceStart, serviceEnd: plan.serviceEnd, supplier: c.partyB || '', contractCodeSnapshot: c.code, contractNameSnapshot: c.name, operator: text(b.operator, 100), voucherUrl, note: text(b.note), requestId: b.requestId, createdAt: stamp() };
          Object.assign(entry, categoryFields(d, plan.categoryId));
          d.expenseEntries.push(entry); contractSummary(d, c.id);
          audit(d, c, '付款', `登记付款：${plan.title}，${plan.currency} 最小单位 ${amountMinor}，账单 ${entry.id}`, b.operator);
          return { entry, plan: { ...plan, ...totals(d, plan) } };
        }
      }
      fail('不支持此操作；付款错误请作废并重录', 404);
    }, planRoute && method === 'POST' && p[3] === 'payments' ? b : null));
  } catch (e) { ctx.sendError(res, e.status || 500, e instanceof BusinessError ? e.message : '付款操作未保存，请重试或检查服务日志'); if (!(e instanceof BusinessError)) console.error('[PAYMENT]', e); }
  return true;
}
module.exports = { CURRENCIES, PREPARATION, BusinessError, today, date, addDays, addMonths, minor, normalize, normalizeDepartments, totals, contractSummary, reminders, validateFinance, restoreDatabase, audit, handle, transact, sum, text, fail, currency, reference, categoryFields, voucher, id, stamp };
