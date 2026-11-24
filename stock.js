'use strict';
// 物资数量变动和撤销：先完整校验，在副本上计算，库存与流水一次保存。
const crypto = require('node:crypto');
const F = require('./payments');
const OUT_TYPES = ['出库', '申领', '发放'];
function recordDate(r) {
  if (r.businessDate) return r.businessDate;
  const d = new Date(r.time); return Number.isNaN(d.getTime()) ? '' : F.today(d);
}
function businessDate(value) {
  const result = F.date(value === undefined ? F.today() : value, false);
  if (result > F.today()) F.fail('出入库日期不能晚于今天');
  return result;
}
function undoReason(d, r) {
  if (r.reversedBy) return '已撤销';
  if (r.kind !== 'stock' || !['入库', ...OUT_TYPES].includes(r.type) || r.reversalOf) return '此类型请使用对应业务的更正流程';
  if (['初始库存', '导入初始库存'].includes(r.note)) return '初始库存请通过盘点调整更正';
  if (!Number.isSafeInteger(r.qty) || !r.qty || (r.type === '入库' ? r.qty < 0 : r.qty > 0)) return '原流水数量异常，不能自动撤销';
  const item = d.items.find(i => i.id === r.refId); if (!item) return '原物资已删除，不能自动撤销';
  const index = d.records.findIndex(x => x.id === r.id);
  if (index < 0) return '原流水不在当前保留范围';
  if (d.records.slice(0, index).some(x => x.kind === 'stock' && x.refId === r.refId && x.type === '盘点调整')) return '该物资之后已盘点调整，请用新的盘点调整更正';
  if (r.warehouse && r.warehouse !== item.warehouse || r.unit && r.unit !== item.unit) return '物资仓库或计量单位已变更，请核对后通过盘点调整更正';
  const next = item.stock - r.qty;
  if (!Number.isSafeInteger(next) || next < 0) return '当前库存不足以撤销这笔入库，请先核对后续出库';
  return '';
}
function decorate(d, r) { const reason = undoReason(d, r); return { ...r, businessDate: recordDate(r), canUndo: !reason, undoBlockedReason: reason }; }
function records(d, q = {}) {
  for (const key of ['from', 'to']) if (q[key]) F.date(q[key], false);
  if (q.from && q.to && q.from > q.to) F.fail('开始日期不能晚于结束日期');
  if (q.status && !['active', 'reversed', 'all'].includes(q.status)) F.fail('流水状态无效');
  let list = d.records.filter(r => (!q.type || r.type === q.type) && (!q.kind || r.kind === q.kind));
  if (q.from) list = list.filter(r => recordDate(r) >= q.from);
  if (q.to) list = list.filter(r => recordDate(r) <= q.to);
  if (q.status === 'reversed') list = list.filter(r => r.reversedBy);
  if (q.status === 'active') list = list.filter(r => !r.reversedBy && !r.reversalOf);
  if (q.q) { const keyword = String(q.q).toLowerCase(); list = list.filter(r => [r.refName, r.refCode, r.operator, r.holder, r.department, r.supplier, r.note, r.undoReason, r.reversalOf].some(v => String(v || '').toLowerCase().includes(keyword))); }
  const limit = Number(q.limit); if (Number.isFinite(limit) && limit > 0) list = list.slice(0, Math.floor(limit));
  return list.map(r => decorate(d, r));
}
function addRecord(d, r) {
  const row = { ...r, id: F.id(), time: F.stamp() }; d.records.unshift(row); d.seq.RC = (d.seq.RC || 0) + 1;
  // 与既有流水保留规则一致，业务量超过5000条后不再承诺历史撤销。
  if (d.records.length > 5000) d.records.length = 5000;
  return row;
}
function transaction(ctx, key, body, run) {
  const current = ctx.getDb();
  const requestId = body.requestId === undefined ? '' : F.text(body.requestId, 100);
  const digest = value => crypto.createHash('sha256').update(JSON.stringify(value, (k, v) => v && !Array.isArray(v) && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v)).digest('hex');
  const requestKey = requestId ? key + ':' + requestId : '';
  const fingerprint = digest(body), previous = requestKey && current.stockRequests?.[requestKey];
  if (previous) { if (previous.fingerprint !== fingerprint) F.fail('同一提交标识的内容已改变，请刷新后重新操作', 409); return previous.result; }
  const next = structuredClone(current), result = run(next);
  if (requestKey) { next.stockRequests ||= {}; next.stockRequests[requestKey] = { fingerprint, result, createdAt: F.stamp() }; }
  ctx.commit(next); return result;
}
function movement(d, b, isIn, itemId) {
  const date = businessDate(b.businessDate);
  const type = isIn ? '入库' : b.type === '发放' ? '发放' : '申领';
  const raw = itemId ? [{ id: itemId, qty: b.qty }] : b.lines;
  if (!Array.isArray(raw) || !raw.length || raw.length > 500) F.fail('请选择1—500项物资');
  const counts = new Map();
  for (const line of raw) {
    const qty = Number(line?.qty); if (!Number.isSafeInteger(qty) || qty < 0) F.fail('数量必须为安全范围内的非负整数');
    if (!qty && !itemId) continue; if (!qty) F.fail('数量必须大于0');
    const id = String(line?.id || ''); counts.set(id, F.sum([counts.get(id) || 0, qty]));
  }
  if (!counts.size) F.fail('请填写至少一项数量');
  const resolved = [...counts].map(([id, qty]) => {
    const item = d.items.find(i => i.id === id); if (!item) F.fail('物资不存在，请刷新重试', 404);
    const stock = item.stock + (isIn ? qty : -qty);
    if (!Number.isSafeInteger(item.stock) || !Number.isSafeInteger(stock) || stock < 0) F.fail(`「${item.name}」库存不足或数量超出范围，当前库存 ${item.stock} ${item.unit}`);
    return { item, qty, stock };
  });
  const operator = F.text(b.operator, 100), note = F.text(b.note), department = isIn ? '' : F.text(b.department, 150), supplier = F.text(b.supplier, 150), holder = type === '申领' ? F.text(b.holder, 100) : '';
  const operationId = F.id(), made = [];
  for (const { item, qty, stock } of resolved) {
    item.stock = stock;
    made.push(addRecord(d, { kind: 'stock', type, refId: item.id, refCode: item.code, refName: item.name, qty: isIn ? qty : -qty, operator, holder, department, supplier: isIn ? supplier || item.supplier || '' : '', note, businessDate: date, operationId, warehouse: item.warehouse || '', unit: item.unit || '', stockSource: 'manual' }));
  }
  return itemId ? { ...resolved[0].item } : { ok: true, count: resolved.length, type, recordIds: made.map(r => r.id) };
}
function undo(d, id, b) {
  const original = d.records.find(r => r.id === id); if (!original) F.fail('原流水不存在或已超过保留范围', 404);
  const reason = F.text(b.reason); if (!reason) F.fail('请填写撤销原因');
  if (original.reversedBy) return { ok: true, alreadyReversed: true, reversalId: original.reversedBy };
  const blocked = undoReason(d, original); if (blocked) F.fail(blocked, 409);
  const item = d.items.find(i => i.id === original.refId), operator = F.text(b.operator, 100);
  item.stock -= original.qty;
  const reverse = addRecord(d, { kind: 'stock', type: '撤销', refId: original.refId, refCode: original.refCode, refName: original.refName, qty: -original.qty, businessDate: F.today(), operator, department: original.department || '', holder: original.holder || '', supplier: original.supplier || '', warehouse: item.warehouse || '', unit: item.unit || '', reversalOf: original.id, originalBusinessDate: recordDate(original), note: `撤销${original.type}（${recordDate(original)}）：${reason}`, stockSource: 'reversal' });
  original.reversedBy = reverse.id; original.reversedAt = reverse.time; original.reversedOperator = operator; original.undoReason = reason;
  return { ok: true, reversalId: reverse.id, stock: item.stock };
}
async function handle(ctx, req, res, p, q) {
  const single = p[0] === 'api' && p[1] === 'items' && p.length === 4 && ['stockin', 'stockout'].includes(p[3]);
  const batch = p[0] === 'api' && p[1] === 'items' && p.length === 3 && ['batch-stockin', 'batch-stockout'].includes(p[2]);
  const reversal = p[0] === 'api' && p[1] === 'records' && p.length === 4 && p[3] === 'undo';
  const detail = p[0] === 'api' && p[1] === 'records' && p.length === 3 && req.method === 'GET';
  const list = p[0] === 'api' && p[1] === 'records' && p.length === 2 && req.method === 'GET';
  if (!detail && !list && !(req.method === 'POST' && (single || batch || reversal))) return false;
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (list) { ctx.sendJson(res, 200, records(ctx.getDb(), q)); return true; }
    if (detail) { const d = ctx.getDb(), r = d.records.find(r => r.id === p[2]); if (!r) F.fail('流水不存在', 404); ctx.sendJson(res, 200, decorate(d, r)); return true; }
    const b = await ctx.readBody(req);
    const result = transaction(ctx, p.join('/'), b, d => reversal ? undo(d, p[2], b) : movement(d, b, (single ? p[3] : p[2]).endsWith('stockin'), single ? p[2] : null));
    ctx.sendJson(res, 200, result);
  } catch (e) { ctx.sendError(res, e.status || 500, e instanceof F.BusinessError ? e.message : '操作未保存，请重试或检查服务日志'); if (!(e instanceof F.BusinessError)) console.error('[STOCK]', e); }
  return true;
}
module.exports = { handle, businessDate, recordDate, records, decorate, undoReason, transaction, movement, undo };
