'use strict';
const ExpenseUI = (() => {
  let current = null;
  const params = () => { const q = new URLSearchParams(location.hash.split('?')[1] || ''); q.delete('source'); q.delete('currentApprover'); return q; };
  const entryLink = id => '#/expenses?status=all&entryId=' + encodeURIComponent(id);
  const input = (name, value = '', type = 'text', required = false, extra = '') => `<input class="input" id="expense-${name}" name="${name}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''} ${extra}>`;
  const field = (label, name, control, full = false) => `<div class="form-item ${full ? 'full' : ''}"><label for="expense-${name}">${esc(label)}</label>${control}</div>`;
  const select = (name, options, value = '') => `<select class="select" id="expense-${name}" name="${name}">${options.map(([id, label]) => `<option value="${esc(id)}" ${id === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const footer = label => `<div class="payment-form-error" role="alert"></div><div class="form-actions"><button type="button" class="btn btn-ghost" data-act="modal-close">取消</button><button type="submit" class="btn btn-primary">${label}</button></div>`;
  const money = (n, c) => PaymentUI.money(n, c);
  const kindName = e => e.kind === 'refund' ? '退款' : '支出';
  const statusBadge = e => `<span class="badge ${e.status === 'void' ? 'badge-gray' : e.kind === 'refund' ? 'badge-amber' : 'badge-green'}">${e.status === 'void' ? '已作废' : '有效' + kindName(e)}</span>`;
  function categories(meta, e = {}) {
    const selected = meta.categories.find(x => x.id === e.categoryId);
    const major = e.categoryParentId || selected?.parentId || e.categoryId || '';
    const minor = (e.categoryParentId || selected?.parentId) ? e.categoryId : '';
    return field('费用大类（可暂缺，待补资料）', 'majorCategoryId', select('majorCategoryId', [['', '待补分类'], ...meta.categories.filter(x => !x.parentId && (x.active || x.id === major)).map(x => [x.id, x.name + (!x.active ? '（停用）' : '')])], major)) + field('费用小类（选填）', 'minorCategoryId', select('minorCategoryId', [['', '不指定小类'], ...meta.categories.filter(x => x.parentId === major && (x.active || x.id === minor)).map(x => [x.id, x.name + (!x.active ? '（停用）' : '')])], minor));
  }
  function bindCategories(m, meta) {
    const major = m.querySelector('[name="majorCategoryId"]'), minor = m.querySelector('[name="minorCategoryId"]');
    if (!major) return;
    major.addEventListener('change', () => { minor.innerHTML = '<option value="">不指定小类</option>' + meta.categories.filter(x => x.active && x.parentId === major.value).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join(''); });
  }
  async function refresh() { if (S.view === 'expenses') await render(); else if (S.view === 'contract-payment') await PaymentUI.renderContract(); else router(); }
  function related(e) {
    return `${e.contractId ? `<a class="payment-link" href="${PaymentUI.link(e.contractId, e.paymentPlanId || '')}">${esc(e.contractCode || e.contractCodeSnapshot || '关联合同')} · ${esc(e.planTitle || e.title)}</a>` : e.payableId ? `<span class="muted payable-source-id">待付款账单 · ${esc(e.payableSourceId)}</span>` : '<span class="muted">零星支出 · 无合同</span>'}${e.originalEntryId ? `<div><a class="payment-link" href="${entryLink(e.originalEntryId)}">查看原支出 ↗</a></div>` : ''}`;
  }
  function actions(e) {
    return `<div class="expense-row-actions"><button class="btn btn-xs btn-ghost" data-exp-action="view" data-entry-id="${e.id}">详情</button>${e.status === 'valid' ? `${e.kind === 'expense' && e.refundableMinor > 0 ? `<button class="btn btn-xs" data-exp-action="refund" data-entry-id="${e.id}">登记退款</button>` : ''}<button class="btn btn-xs btn-ghost" data-exp-action="details" data-entry-id="${e.id}">补充资料</button><button class="btn btn-xs btn-ghost" data-exp-action="void" data-entry-id="${e.id}">作废更正</button>` : ''}</div>`;
  }
  function summary(rows) {
    const column = (key, title, cls) => `<div class="card expense-summary-card ${cls}"><span>${title}</span>${rows.map(r => `<b data-summary-currency="${r.currency}" data-summary-key="${key}">${esc(money(r[key], r.currency))}</b>`).join('') || '<b class="muted">暂无有效记录</b>'}</div>`;
    return `<div class="expense-summary-grid">${column('expenseMinor', '筛选范围内 · 支出', '')}${column('refundMinor', '筛选范围内 · 退款', 'refund')}${column('netMinor', '筛选范围内 · 净支出', 'net')}</div>`;
  }
  const pendingLink = q => '#/expenses?' + new URLSearchParams({ tab: 'pending', ...q });
  function totalsCards(o) {
    const currencies = [...new Set([...o.pending, ...o.actual].map(r => r.currency))];
    const values = (rows, key) => currencies.map(c => `<b data-ledger-value="${key}" data-currency="${c}">${esc(money(rows.find(r => r.currency === c)?.[key] || 0, c))}</b>`).join('') || '<b>暂无记录</b>';
    return `<div class="expense-ledger-totals"><a class="card" href="${pendingLink({})}"><span>待付款余额 · ${o.pendingCount} 笔</span>${values(o.pending, 'balanceMinor')}<small>未确认支付的款项，待核对</small></a>${[['expenseMinor', '实际支出'], ['refundMinor', '实际退款'], ['netMinor', '实际净支出']].map(([key, label]) => `<a class="card" href="#/expenses?tab=actual"><span>${label}</span>${values(o.actual, key)}<small>只计有效实际收支</small></a>`).join('')}</div>`;
  }
  function tabs(o, selected) {
    return `<nav class="payment-tabs expense-ledger-tabs" aria-label="费用账单状态"><a class="btn ${selected === 'pending' ? 'btn-primary' : 'btn-ghost'}" href="${pendingLink({})}">待付款 · ${o.pendingCount}</a><a class="btn ${selected === 'actual' ? 'btn-primary' : 'btn-ghost'}" href="#/expenses?tab=actual">实际支出 / 退款 · ${o.actualCount}</a></nav>`;
  }
  function home(o) {
    if (!o) return '';
    return `<section class="expense-ledger-home" aria-label="行政费用账单概览"><div class="expense-ledger-heading"><h2>${uiIcon('card')} 行政费用账单</h2><a class="btn btn-sm btn-ghost" href="#/expenses">查看账单 →</a></div>${totalsCards(o)}<div class="card expense-ledger-followup"><div><b>付款跟进</b><span class="muted">${o.supplierCount} 家收款方 · 已关联 ${o.linkedPlans} 笔合同计划（已去重） · ${o.undatedCount} 笔应付日待核对</span></div><div class="expense-ledger-top-suppliers">${o.topSuppliers.map(r => `<a href="${pendingLink({ supplier: r.supplier })}"><span>${esc(r.supplier)}</span><b>${r.summary.map(x => esc(money(x.balanceMinor, x.currency))).join(' / ')}</b></a>`).join('')}</div><p class="muted">${o.asOf ? esc(o.asOf) + ' 整理的待付余额待核对；' : ''}合同计划按实时剩余金额更新。未确认付款不会计入实际支出。</p></div></section>`;
  }
  function pendingRows(data, o) {
    const q = params();
    const options = (name, list, label) => `<select class="select" name="${name}" aria-label="${label}"><option value="">${label}</option>${list.map(v => `<option value="${esc(v)}" ${q.get(name) === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
    const plan = r => r.linkedPlanId ? `<a class="btn btn-xs btn-ghost" href="${PaymentUI.link(r.contractId, r.linkedPlanId)}">${esc(r.contractCode)} · 查看付款计划 ↗</a>` : `<button class="btn btn-xs" data-exp-action="pay-pending" data-entry-id="${esc(r.id)}">登记实际付款</button><div class="muted">合同 / 应付日待核对</div>`;
    $('#content').innerHTML = `<div class="expense-heading"><div><h1>行政费用账单</h1><p class="muted">待付款、实际支出和退款集中查看 · 同一笔合同付款只记一次</p></div><a class="btn btn-ghost" href="${esc(authUrl('/api/expense-entries/export?' + new URLSearchParams({ ...Object.fromEntries(q), view: 'pending' })))}">导出当前待付款 CSV</a></div>${totalsCards(o)}${tabs(o, 'pending')}<div class="payment-note">当前显示待付款 ${data.count} 笔。${data.asOf ? esc(data.asOf) + ' 待付余额已扣除已知付款；' : ''}已关联计划使用实时剩余金额，付清后自动移出待付款。未定应付日不判逾期。</div><form class="card payable-filters" id="expense-pending-filters"><input class="input" type="search" name="q" aria-label="搜索待付款账单" placeholder="事项 / 供应商 / 单据 / 部门" value="${esc(q.get('q') || '')}">${options('supplier', data.options.suppliers, '全部供应商')}${options('currency', data.options.currencies, '全部币种')}<button type="submit" class="btn btn-primary">应用筛选</button><a class="btn btn-ghost" href="${pendingLink({})}">重置</a></form><div class="expense-pending-filter-summary"><b>当前筛选 · ${data.count} 笔 / ${data.suppliers.length} 家</b><span>${data.summary.map(r => esc(money(r.balanceMinor, r.currency))).join(' · ') || '无待付款'}</span></div><div class="card expense-pending-table"><div class="table-wrap"><table class="table"><thead><tr><th>事项 / 收款方</th><th>待付余额</th><th>应付日 / 预算归属</th><th>付款计划</th></tr></thead><tbody>${data.items.map(r => `<tr data-pending-id="${esc(r.id)}"><td><b>${esc(r.title)}</b><div>${esc(r.supplier)}</div></td><td><b>${esc(money(r.balanceMinor, r.currency))}</b></td><td>${esc(r.dueDate || '日期待核对')}<div class="muted">${esc(r.department || '预算部门待补')}${r.expenseMonth ? ' · ' + esc(r.expenseMonth) : ''}</div></td><td>${plan(r)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">当前条件下无待付款账单</td></tr>'}</tbody></table></div></div><div class="expense-pending-mobile">${data.items.map(r => `<article class="card payable-item" data-pending-id="${esc(r.id)}"><div class="card-head"><div><b>${esc(r.title)}</b><div>${esc(r.supplier)}</div></div><strong>${esc(money(r.balanceMinor, r.currency))}</strong></div><div class="card-body"><p>应付日：${esc(r.dueDate || '待核对')}</p>${plan(r)}</div></article>`).join('')}</div>`;
    $('#expense-pending-filters').addEventListener('submit', e => { e.preventDefault(); const next = { tab: 'pending' }; for (const [k, v] of new FormData(e.currentTarget)) if (v) next[k] = v; const target = '#/expenses?' + new URLSearchParams(next); if (target === location.hash) render(); else location.hash = target; });
  }
  async function render() {
    const route = location.hash, query = params();
    const [o, pendingData] = await Promise.all([api('/api/expense-entries/overview'), api('/api/expense-entries/pending?' + query.toString())]);
    if (S.view !== 'expenses' || route !== location.hash) return;
    const actualFilter = query.has('entryId') || query.has('status') || query.has('kind') || query.has('month') || query.has('missing');
    if (query.get('tab') === 'pending' || (!query.has('tab') && !actualFilter && (o.pendingCount || pendingData.importedCount))) { pendingRows(pendingData, o); return; }
    const [result, meta] = await Promise.all([api('/api/expense-entries?' + query.toString()), api('/api/finance/meta')]);
    if (S.view !== 'expenses' || route !== location.hash) return;
    current = result;
    const f = result.filters;
    const filterSelect = (name, options) => select(name, options, f[name] || '');
    const row = e => `<tr data-entry-id="${e.id}" ${f.entryId === e.id ? 'class="expense-entry-focus"' : ''}><td>${esc(e.actualDate)}<div>${statusBadge(e)}</div></td><td class="expense-title-cell"><b>${esc(e.title)}</b><div class="muted payment-caption">${esc(e.supplier || '未填供应商')} · 经办 ${esc(e.operator || '未填写')}</div><div class="payment-caption">${related(e)}</div></td><td><b class="${e.kind === 'refund' ? 'expense-refund-amount' : ''}">${esc(money(e.amountMinor, e.currency))}</b>${e.kind === 'expense' ? `<div class="muted payment-caption">有效已退 ${esc(money(e.refundedMinor, e.currency))}</div>` : ''}</td><td>${esc(e.majorCategoryName || '待补分类')}<div class="muted">${esc(e.minorCategoryName || '—')}</div></td><td>${esc(e.departmentName)}</td><td>${e.voucherUrl ? `<a class="payment-link" href="${esc(e.voucherUrl)}" target="_blank" rel="noopener noreferrer">打开凭证 ↗</a>` : '<span class="badge badge-amber">缺凭证</span>'}${e.missingCategory ? '<div class="badge badge-amber">缺分类</div>' : ''}</td><td class="expense-note-cell">${esc(e.kind === 'refund' ? e.refundReason : e.note)}${e.voidReason ? `<div class="muted">作废：${esc(e.voidReason)}</div>` : ''}</td><td>${actions(e)}</td></tr>`;
    $('#content').innerHTML = `<div class="expense-heading"><div><h1>行政费用账单</h1><p class="muted">实际收支只记一次 · 合同付款自动展示 · 退款按实际日期归月</p></div><div class="payment-actions"><button class="btn btn-primary" data-exp-action="add">＋ 登记零星支出</button><a class="btn btn-ghost expense-export" href="${esc(authUrl('/api/expense-entries/export?' + query.toString()))}">导出当前筛选 CSV</a></div></div>
      ${tabs(o, 'actual')}${summary(result.summary)}<p class="expense-summary-note">只汇总有效实际记录；待付款不计入支出。各币种单独列示，押金等按现金收支记录；净支出可为负，不代表财务费用或利润。</p>
      <div class="card expense-filter-card"><form id="expense-filter-form"><div class="expense-filter-grid">
        ${field('关键词', 'q', input('q', f.q, 'search'))}
        ${field('实际收支月份（留空为全部）', 'month', input('month', f.month, 'month'))}
        ${field('币种', 'currency', filterSelect('currency', [['', '全部币种'], ...Object.keys(meta.currencies).map(c => [c, c])]))}
        ${field('费用大类', 'categoryId', filterSelect('categoryId', [['', '全部分类'], ...meta.categories.filter(x => !x.parentId).map(x => [x.id, x.name + (!x.active ? '（停用）' : '')])]))}
        ${field('费用小类', 'subcategoryId', filterSelect('subcategoryId', [['', '全部小类'], ...meta.categories.filter(x => x.parentId && (!f.categoryId || x.parentId === f.categoryId)).map(x => [x.id, x.name])]))}
        ${field('承担部门', 'departmentId', filterSelect('departmentId', [['', '全部部门'], ...meta.departments.map(x => [x.id, x.name + (!x.active ? '（停用）' : '')])]))}
        ${field('供应商', 'supplier', filterSelect('supplier', [['', '全部供应商'], ...result.options.suppliers.map(x => [x, x])]))}
        ${field('待补资料', 'missing', filterSelect('missing', [['', '全部资料情况'], ['category', '缺分类'], ['voucher', '缺凭证'], ['any', '缺分类或凭证'], ['complete', '分类及凭证齐全']]))}
        ${field('收支类型', 'kind', filterSelect('kind', [['', '支出与退款'], ['expense', '仅支出'], ['refund', '仅退款']]))}
        ${field('记录状态', 'status', filterSelect('status', [['valid', '仅有效'], ['all', '有效及已作废'], ['void', '仅已作废']]))}
      </div><div class="expense-filter-actions"><button class="btn btn-primary" type="submit">应用筛选</button><a class="btn btn-ghost" href="#/expenses?tab=actual">重置 / 查看全部</a><span class="muted">共 ${result.count} 条，其中 ${result.validCount} 条参与汇总${f.entryId ? ' · 当前定位单条记录' : ''}</span></div></form></div>
      <div class="card expense-table-card"><div class="table-wrap"><table class="table expense-table"><thead><tr><th>实际日期 / 类型</th><th>事项与来源</th><th>金额（按币种）</th><th>大类 / 小类</th><th>部门</th><th>资料</th><th>备注 / 原因</th><th>操作</th></tr></thead><tbody>${result.entries.map(row).join('') || '<tr><td colspan="8"><div class="empty">当前筛选下暂无账单。合同实际付款会自动出现，也可登记零星支出。</div></td></tr>'}</tbody></table></div></div>
      <div class="expense-mobile-list">${result.entries.map(e => `<article class="card expense-mobile-entry ${f.entryId === e.id ? 'expense-entry-focus' : ''}" data-entry-id="${e.id}"><div class="card-head"><div><b>${esc(e.title)}</b><div class="muted payment-caption">${esc(e.actualDate)} · ${statusBadge(e)}</div></div><b>${esc(money(e.amountMinor, e.currency))}</b></div><div class="card-body"><p>${esc(e.majorCategoryName || '待补分类')}${e.minorCategoryName ? ' / ' + esc(e.minorCategoryName) : ''} · ${esc(e.departmentName)}</p><p class="muted payment-caption">${esc(e.supplier || '未填供应商')} · 经办 ${esc(e.operator || '未填写')}</p><p class="payment-caption">${related(e)}</p><p class="muted payment-caption">${e.missingVoucher ? '缺凭证' : '已附凭证'}${e.missingCategory ? ' · 缺分类' : ''}${e.kind === 'expense' ? ' · 可退 ' + esc(money(e.refundableMinor, e.currency)) : ''}</p>${actions(e)}</div></article>`).join('') || '<div class="card empty">当前筛选下暂无账单</div>'}</div>`;
    const form = $('#expense-filter-form');
    form.querySelector('[name="categoryId"]').addEventListener('change', e => { form.querySelector('[name="subcategoryId"]').innerHTML = '<option value="">全部小类</option>' + meta.categories.filter(x => x.parentId && (!e.target.value || x.parentId === e.target.value)).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join(''); });
    form.addEventListener('submit', e => { e.preventDefault(); const q = new URLSearchParams({ tab: 'actual' }); for (const [k, v] of new FormData(form)) if (v) q.set(k, v); const target = '#/expenses?' + q.toString(); if (target === location.hash) render().catch(err => toast(err.message, 'err')); else location.hash = target; });
    if (f.entryId) [...document.querySelectorAll('.expense-entry-focus')].find(el => el.getClientRects().length)?.scrollIntoView({ block: 'center' });
  }
  async function newForm() {
    const meta = await api('/api/finance/meta'), key = PaymentUI.requestId();
    const m = openModal({ title: '登记无合同的零星支出', wide: true, body: `<div class="payment-note">合同实际付款已经自动进入账单，请勿在此重复登记。分类可暂缺，但有效支出仍会计入汇总。</div><form><div class="form-grid">${field('事项名称 *', 'title', input('title', '', 'text', true), true)}${field('实际支出日期 *', 'actualDate', input('actualDate', todayStr(), 'date', true, `max="${todayStr()}"`))}${field('币种 *', 'currency', select('currency', Object.keys(meta.currencies).map(c => [c, c]), 'CNY'))}${field('金额 *', 'amount', input('amount', '', 'text', true))}${field('款项性质', 'nature', select('nature', ['费用', '押金', '其他现金流'].map(x => [x, x]), '费用'))}${categories(meta)}${field('承担部门 *', 'departmentId', select('departmentId', [['', '请选择部门'], ...meta.departments.filter(x => x.active).map(x => [x.id, x.name])]))}${field('供应商', 'supplier', input('supplier'))}${field('经办人', 'operator', input('operator', S.user))}${field('凭证链接（选填）', 'voucherUrl', input('voucherUrl', '', 'url'))}${field('备注', 'note', input('note'), true)}</div>${footer('确认登记支出')}</form>` });
    bindCategories(m, meta);
    PaymentUI.bind(m, async b => { const { majorCategoryId, minorCategoryId, ...rest } = b; await api('/api/expense-entries', { method: 'POST', body: JSON.stringify({ ...rest, categoryId: minorCategoryId || majorCategoryId, requestId: key }) }); await refresh(); toast('支出已登记，同一记录已进入账单'); });
  }
  async function pendingPaymentForm(id) {
    const [data, meta] = await Promise.all([api('/api/expense-entries/pending?' + new URLSearchParams({ entryId: id })), api('/api/finance/meta')]);
    const entry = data.items[0]; if (!entry || entry.linkedPlanId) throw new Error('该账单已结清或需从合同计划登记付款，请刷新核对');
    const departmentId = meta.departments.find(r => r.active && r.name === entry.department)?.id || '';
    const key = PaymentUI.requestId();
    const m = openModal({ title: '登记账单实际付款', wide: true, body: `<div class="payment-warning"><b>${esc(entry.title)}</b><br>${esc(entry.supplier)} · 剩余待付 ${esc(money(entry.balanceMinor, entry.currency))}<br>仅在确认已经实际支付后登记。保存为同一条费用支出，待付余额及仪表盘同步减少。</div><form><div class="form-grid">${field('实际付款日期 *', 'actualDate', input('actualDate', todayStr(), 'date', true, `max="${todayStr()}"`))}${field('本次实际付款金额 * · ' + entry.currency, 'amount', input('amount', '', 'text', true))}${categories(meta)}${field('承担部门 *（请核对）', 'departmentId', select('departmentId', [['', '请选择部门'], ...meta.departments.filter(x => x.active).map(x => [x.id, x.name])], departmentId))}${field('经办人', 'operator', input('operator', S.user))}${field('凭证链接', 'voucherUrl', input('voucherUrl', '', 'url'), true)}${field('备注', 'note', input('note'), true)}</div>${footer('确认登记账单付款')}</form>` });
    bindCategories(m, meta);
    PaymentUI.bind(m, async b => { const { majorCategoryId, minorCategoryId, ...rest } = b; await api('/api/expense-entries', { method: 'POST', body: JSON.stringify({ ...rest, categoryId: minorCategoryId || majorCategoryId, payableId: entry.id, requestId: key }) }); await refresh(); toast('实际付款已登记，账单与仪表盘余额已更新'); });
  }
  async function refundForm(id) {
    const { entry } = await api('/api/expense-entries/' + encodeURIComponent(id)), key = PaymentUI.requestId();
    if (entry.status !== 'valid' || entry.kind !== 'expense' || entry.refundableMinor <= 0) throw new Error('该记录目前没有可退余额');
    const m = openModal({ title: '从原支出登记退款', body: `<div class="payment-warning"><b>${esc(entry.title)}</b><br>原支出 ${esc(money(entry.amountMinor, entry.currency))}；有效已退 ${esc(money(entry.refundedMinor, entry.currency))}；当前可退 <b>${esc(money(entry.refundableMinor, entry.currency))}</b>。退款按实际退款日期归月。</div><form><div class="form-grid">${field('实际退款日期 *', 'actualDate', input('actualDate', todayStr(), 'date', true, `min="${esc(entry.actualDate)}" max="${todayStr()}"`))}${field('退款金额 * · ' + entry.currency, 'amount', input('amount', '', 'text', true))}${field('退款原因 *', 'reason', input('reason', '', 'text', true), true)}${field('凭证链接（选填）', 'voucherUrl', input('voucherUrl', '', 'url'), true)}${field('经办人', 'operator', input('operator', S.user))}${field('备注', 'note', input('note'), true)}</div>${footer('确认登记退款')}</form>` });
    PaymentUI.bind(m, async b => { await api(`/api/expense-entries/${entry.id}/refunds`, { method: 'POST', body: JSON.stringify({ ...b, requestId: key }) }); await refresh(); toast('退款已登记，净已付、余额及提醒已更新'); });
  }
  async function detailsForm(id) {
    const [{ entry }, meta] = await Promise.all([api('/api/expense-entries/' + encodeURIComponent(id)), api('/api/finance/meta')]);
    const m = openModal({ title: '补充账单资料', wide: true, body: `<div class="payment-note">仅修改分类、凭证和备注，金额、实际日期及关联保持原记录。退款分类继承原支出；原支出分类修改会同时更新关联退款的费用归属并保留变更记录。</div><form><div class="form-grid">${entry.kind === 'expense' ? categories(meta, entry) : ''}${field('凭证链接', 'voucherUrl', input('voucherUrl', entry.voucherUrl, 'url'), true)}${field('备注', 'note', input('note', entry.note), true)}</div>${footer('保存补充资料')}</form>` });
    bindCategories(m, meta);
    PaymentUI.bind(m, async b => { const { majorCategoryId, minorCategoryId, ...rest } = b; await api(`/api/expense-entries/${entry.id}/details`, { method: 'PATCH', body: JSON.stringify({ ...rest, ...(entry.kind === 'expense' ? { categoryId: minorCategoryId || majorCategoryId } : {}), operator: S.user }) }); await refresh(); toast('资料已保存，实际收支金额未改变'); });
  }
  async function voidForm(id) {
    const { entry } = await api('/api/expense-entries/' + encodeURIComponent(id));
    const m = openModal({ title: '作废' + kindName(entry), body: `<div class="payment-warning">只用于错误登记的更正，不代表真实退款。原记录、原因和时间都会保留。原支出有有效退款时不可直接作废；退款后已补付时也不得造成计划超付。</div><form>${field('作废原因 *', 'reason', input('reason', '', 'text', true))}${footer('确认作废' + kindName(entry))}</form>` });
    PaymentUI.bind(m, async b => { await api(`/api/expense-entries/${entry.id}/void`, { method: 'POST', body: JSON.stringify({ ...b, operator: S.user }) }); await refresh(); toast('记录已作废，汇总与余额已重新计算'); });
  }
  async function view(id) {
    const { entry: e, refunds } = await api('/api/expense-entries/' + encodeURIComponent(id));
    const m = openModal({ title: '账单详情 · ' + kindName(e), wide: true, body: `<div class="payment-note">${statusBadge(e)}<span class="expense-record-id">记录 ID：${esc(e.id)}</span></div><dl class="payment-info">${[['事项', e.title], ['实际日期', e.actualDate], ['金额', money(e.amountMinor, e.currency)], ['费用分类', (e.majorCategoryName || '待补分类') + (e.minorCategoryName ? ' / ' + e.minorCategoryName : '')], ['部门', e.departmentName], ['供应商', e.supplier || '未填写'], ['经办人', e.operator || '未填写'], ['款项性质', e.nature || '费用'], ['备注', e.note], ['退款原因', e.refundReason], ['作废原因', e.voidReason]].filter(([, v]) => v).map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl><div class="payment-note">${e.voucherUrl ? `<a class="payment-link" href="${esc(e.voucherUrl)}" target="_blank" rel="noopener noreferrer">打开凭证 ↗</a>` : '未附凭证'}${e.contractId ? `<a href="${PaymentUI.link(e.contractId, e.paymentPlanId)}" data-exp-action="follow-link">查看合同及计划 ↗</a>` : ''}${e.originalEntryId ? `<a href="${entryLink(e.originalEntryId)}" data-exp-action="follow-link">查看原支出 ↗</a>` : ''}</div>${e.kind === 'expense' ? `<div class="payment-warning">有效已退 ${esc(money(e.refundedMinor, e.currency))} · 当前可退 ${esc(money(e.refundableMinor, e.currency))}</div>` : ''}${refunds.length ? `<h3 class="payment-preview-title">关联退款历史</h3>${refunds.map(r => `<p class="payment-caption"><a class="payment-link" href="${entryLink(r.id)}" data-exp-action="follow-link">${esc(r.actualDate)} · ${esc(money(r.amountMinor, r.currency))} · ${r.status === 'void' ? '已作废' : '有效退款'}</a> · ${esc(r.refundReason)}</p>`).join('')}` : ''}${actions(e)}` });
    m.classList.add('expense-view-modal');
  }
  function contractEntries(detail) {
    return `<div class="payment-note">付款与退款共用费用账单记录。净已付＝有效付款－有效退款；错误登记通过作废更正。</div><div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>实际日期 / 期次</th><th>类型 / 金额</th><th>费用归属</th><th>凭证 / 原因</th><th>结果</th><th>操作</th></tr></thead><tbody>${detail.entries.map(e => `<tr class="${e.status === 'void' ? 'is-void' : ''}"><td>${esc(e.actualDate)}<div class="muted">${esc(e.title)}</div></td><td>${kindName(e)}<div><b>${esc(money(e.amountMinor, e.currency))}</b></div></td><td>${esc(e.categorySnapshot || '待补分类')}<div class="muted">${esc(e.departmentSnapshot)}</div></td><td>${e.voucherUrl ? `<a class="payment-link" href="${esc(e.voucherUrl)}" target="_blank" rel="noopener noreferrer">打开凭证 ↗</a>` : '未附凭证'}<div class="payment-wrap">${esc(e.refundReason || e.note || '')}</div>${e.voidReason ? `<div class="payment-wrap muted">作废：${esc(e.voidReason)}</div>` : ''}</td><td>${statusBadge(e)}</td><td><a class="btn btn-xs btn-ghost" href="${entryLink(e.id)}">查看账单</a>${e.status === 'valid' ? `${e.kind === 'expense' ? `<button class="btn btn-xs" data-exp-action="refund" data-entry-id="${e.id}">登记退款</button>` : ''}<button class="btn btn-xs btn-ghost" data-exp-action="void" data-entry-id="${e.id}">${e.kind === 'expense' ? '作废并保留历史' : '作废退款'}</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6"><div class="empty">尚无实际付款记录</div></td></tr>'}</tbody></table></div></div>`;
  }
  document.addEventListener('click', async e => {
    const button = e.target.closest('[data-exp-action]'); if (!button) return; e.preventDefault();
    const action = button.dataset.expAction, id = button.dataset.entryId, parent = button.closest('.expense-view-modal');
    if (action !== 'view') parent?._close();
    try {
      if (action === 'follow-link') { location.hash = button.getAttribute('href'); return; }
      if (action === 'add') await newForm();
      if (action === 'pay-pending') await pendingPaymentForm(id);
      if (action === 'refund') await refundForm(id);
      if (action === 'void') await voidForm(id);
      if (action === 'details') await detailsForm(id);
      if (action === 'view') { parent?._close(); await view(id); }
    } catch (err) { toast(err.message, 'err'); }
  });
  return { render, contractEntries, home };
})();
