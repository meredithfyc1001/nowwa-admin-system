'use strict';
// 使用现有页面、弹窗与 API；实际付款直接展示 expenseEntries，不复制付款数据。
const PaymentUI = (() => {
  const digits = { CNY: 2, USD: 2, EUR: 2, HKD: 2, GBP: 2, SGD: 2, AUD: 2, CAD: 2, JPY: 0, KRW: 0, KWD: 3 };
  let detail = null, meta = null, currentTab = 'plans';
  const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2, '0')).join('');
  const decimal = (n, c) => { const d = digits[c] ?? 2, factor = 10n ** BigInt(d), raw = BigInt(n || 0), value = raw < 0n ? -raw : raw; return (raw < 0n ? '-' : '') + (value / factor).toString() + (d ? '.' + (value % factor).toString().padStart(d, '0') : ''); };
  const money = (n, c) => { const [whole, frac] = decimal(n, c).split('.'); return `${c} ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${frac !== undefined ? '.' + frac : ''}`; };
  const amountGroups = (groups, empty = '暂无应付') => Object.entries(groups || {}).filter(([, n]) => n > 0).map(([c, n]) => `<span class="payment-money">${esc(money(n, c))}</span>`).join('') || `<span class="muted">${empty}</span>`;
  const params = () => new URLSearchParams(location.hash.split('?')[1] || '');
  const link = (contractId, planId = '') => `#/contract-payment?id=${encodeURIComponent(contractId)}${planId ? '&plan=' + encodeURIComponent(planId) : ''}`;
  const input = (name, value = '', type = 'text', required = false) => `<input class="input" id="pay-${name}" name="${name}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''}>`;
  const f = (label, name, control, full = false, hint = '') => `<div class="form-item ${full ? 'full' : ''}"><label for="pay-${name}">${esc(label)}</label>${control}${hint ? `<div class="hint">${hint}</div>` : ''}</div>`;
  const select = (name, opts, value) => `<select class="select" id="pay-${name}" name="${name}">${opts.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
  const currencyOptions = (value, allowUnknown = false) => select('currency', [...(allowUnknown ? [['', '币种待核对']] : []), ...Object.keys(digits).map(c => [c, c])], value || (allowUnknown ? '' : 'CNY'));
  const refSelect = (name, list, value) => select(name, [['', '请选择'], ...list.filter(x => x.active || x.id === value).map(x => [x.id, (x.parentId ? '↳ ' : '') + x.name + (!x.active ? '（已停用）' : '')])], value || '');
  const footer = label => `<div class="payment-form-error" role="alert"></div><div class="form-actions"><button type="button" class="btn btn-ghost" data-act="modal-close">取消</button><button type="submit" class="btn btn-primary">${label}</button></div>`;
  function bind(m, submit) {
    const form = m.querySelector('form'); let busy = false;
    form.addEventListener('submit', async e => {
      e.preventDefault(); if (busy || !form.reportValidity()) return;
      busy = true; const btn = form.querySelector('[type="submit"]'); btn.disabled = true;
      try { await submit(Object.fromEntries(new FormData(form))); m._close(); }
      catch (err) { form.querySelector('.payment-form-error').textContent = err.message; }
      finally { busy = false; btn.disabled = false; }
    });
  }
  async function loadMeta() { meta = await api('/api/finance/meta'); return meta; }
  function commonFields(p = {}, batch = false) {
    return `<div class="form-grid">
      ${f(batch ? '计划前缀' : '期次 / 名称 *', 'title', input('title', p.title || '', 'text', true))}
      ${f('币种 *（逐期独立结算）', 'currency', currencyOptions(p.currency || detail.contract.currency))}
      ${f(batch ? '每期金额 *' : '应付金额 *', 'amount', input('amount', p.amount ?? (p.amountMinor ? decimal(p.amountMinor, p.currency) : ''), 'text', true), false, '按币种限制小数位，不接受科学计数法')}
      ${batch ? f('付款周期', 'frequency', select('frequency', [['monthly', '等额月付'], ['quarterly', '等额季付'], ['yearly', '等额年付']], 'monthly')) + f('期数 *（1–120）', 'count', input('count', '3', 'number', true)) : ''}
      ${f(batch ? '首期应付日 *' : '应付日（可待定）', batch ? 'firstDueDate' : 'dueDate', input(batch ? 'firstDueDate' : 'dueDate', p.dueDate || '', 'date', batch))}
      ${f('服务开始日', 'serviceStart', input('serviceStart', p.serviceStart || '', 'date'))}
      ${batch ? '' : f('服务结束日', 'serviceEnd', input('serviceEnd', p.serviceEnd || '', 'date'))}
      ${f('费用分类 *', 'categoryId', refSelect('categoryId', meta.categories, p.categoryId))}
      ${f('承担部门 *', 'departmentId', refSelect('departmentId', meta.departments, p.departmentId))}
      ${f('内部负责人', 'owner', input('owner', p.owner ?? S.user))}
      ${f('资料准备状态', 'preparation', select('preparation', meta.preparation.map(s => [s, s]), p.preparation || '待准备'), false, '此状态不会改变已付金额；审批通过也不等于已付款')}
      ${f('款项性质', 'nature', select('nature', ['费用', '押金', '其他现金流'].map(s => [s, s]), p.nature || '费用'))}
      ${f('付款条件', 'conditions', input('conditions', p.conditions || ''), true)}
      ${f('备注', 'note', input('note', p.note || ''), true)}
    </div>`;
  }
  function home(r) {
    if (!r) return '';
    const cards = [['month', '本月应付', r.month], ['upcoming', `未来 ${r.days} 天应付`, r.upcoming], ['overdue', '逾期未付', r.overdue]];
    return `<section class="card payment-home" aria-label="付款提醒"><div class="card-head"><div class="card-title">${uiIcon('card')} 合同付款提醒</div><a class="payment-link" href="#/expenses?tab=pending">查看行政费用账单 ↗</a><span class="muted payment-caption">按上海日期 · ${esc(r.today)}</span></div>
      <div class="card-body"><div class="payment-reminder-grid">${cards.map(([key, title, data]) => `<a class="payment-reminder ${key === 'overdue' && data.count ? 'is-overdue' : ''}" href="#/payments?kind=${key}"><span>${title}</span><b>${data.count}<small> 项</small></b><div>${amountGroups(data.amounts)}</div><span class="payment-caption">查看明细 →</span></a>`).join('')}</div>
      <div class="payment-note"><a href="#/payments?kind=undated">日期待定 ${r.undated.count} 项</a><span>各入口可能重叠；金额为剩余应付，按币种分别汇总。</span>${r.unverifiedContracts ? `<a href="#/contracts">${r.unverifiedContracts} 份旧合同币种待核对</a>` : ''}</div></div></section>`;
  }
  async function renderReminders() {
    const r = await api('/api/finance/reminders');
    const kind = ['month', 'upcoming', 'overdue', 'undated'].includes(params().get('kind')) ? params().get('kind') : 'upcoming';
    const names = { month: '本月应付', upcoming: `未来 ${r.days} 天应付`, overdue: '逾期未付', undated: '日期待定' };
    const bucket = r[kind];
    $('#content').innerHTML = `${home(r)}<div class="payment-tabs" aria-label="应付筛选">${Object.entries(names).map(([key, label]) => `<a class="btn ${kind === key ? 'btn-primary' : 'btn-ghost'}" href="#/payments?kind=${key}">${label} · ${r[key].count}</a>`).join('')}</div>
    <div class="card"><div class="card-head"><div class="card-title">${names[kind]}</div><div>${amountGroups(bucket.amounts)}</div></div><div class="table-wrap"><table class="table"><thead><tr><th>合同 / 期次</th><th>应付日</th><th>剩余金额</th><th>负责人</th><th>付款情况</th></tr></thead><tbody>${bucket.items.map(p => `<tr><td><a class="payment-link" href="${link(p.contractId, p.id)}">${esc(p.contractCode)} · ${esc(p.title)}</a><div class="muted">${esc(p.contractName)}${p.contractArchived ? '（已归档，继续结款）' : ''}</div></td><td>${esc(p.dueDate || '日期待定')}${p.overdue ? '<div class="badge badge-red">逾期</div>' : ''}</td><td><b>${esc(money(p.remainingMinor, p.currency))}</b></td><td>${esc(p.owner || '未指定')}</td><td>${esc(p.paymentStatus)}<div class="muted">资料：${esc(p.preparation)}</div></td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">暂无待处理付款</div></td></tr>'}</tbody></table></div></div>`;
  }
  async function renderContract() {
    const contractId = params().get('id'); if (!contractId) throw new Error('缺少合同 ID');
    [detail, meta] = await Promise.all([api(`/api/contracts/${encodeURIComponent(contractId)}/payment-detail`), api('/api/finance/meta')]);
    const c = detail.contract, summary = detail.summary;
    const compare = c.currencyVerified && c.amountMinor != null && Object.keys(summary.planned).length
      ? (Object.keys(summary.planned).some(cur => cur !== c.currency) || summary.planned[c.currency] !== c.amountMinor ? '<div class="payment-warning">计划总额与合同总额不一致或包含不同币种，请核对付款条件；系统不会自动补齐或修改。</div>' : '') : '';
    $('#content').innerHTML = `<div class="payment-heading"><div><a class="payment-link" href="#/contracts">← 合同管理</a><h1>${esc(c.code)} · ${esc(c.name)}</h1><p class="muted">${esc(c.partyB || '未填写对方单位')} · ${esc(c.status)}${c.archivedAt ? ' · 已归档（未结款继续保留）' : ''}</p></div><button class="btn btn-ghost" data-pay-action="archive">${c.archivedAt ? '恢复归档' : '归档合同'}</button></div>
      ${!c.currencyVerified ? '<div class="payment-warning">旧合同总额币种待核对。请查看合同原件后明确选择币种，核对后再新增付款计划。</div>' : ''}
      <div class="payment-summary"><div><span>合同总额</span><b>${c.amount == null ? '金额未知' : c.currencyVerified && c.amountMinor != null ? esc(money(c.amountMinor, c.currency)) : esc(String(c.amount)) + '（币种待核对）'}</b></div><div><span>有效计划总额</span><div>${amountGroups(summary.planned, '尚未安排计划')}</div></div><div><span>剩余应付 · ${summary.pendingCount} 项</span><div>${amountGroups(summary.remaining)}</div></div></div>${compare}
      <div class="payment-tabs" role="tablist">${[['info', '合同资料'], ['plans', '付款计划'], ['entries', '付款记录']].map(([key, label]) => `<button class="btn ${currentTab === key ? 'btn-primary' : 'btn-ghost'}" role="tab" aria-selected="${currentTab === key}" data-pay-action="tab" data-tab="${key}">${label}${key === 'plans' ? ' · ' + detail.plans.length : key === 'entries' ? ' · ' + detail.entries.length : ''}</button>`).join('')}</div>
      <div id="payment-detail-body">${currentTab === 'info' ? info(c) : currentTab === 'entries' ? ExpenseUI.contractEntries(detail) : plans(c)}</div>`;
    if (params().get('plan') && currentTab === 'plans') document.getElementById('plan-' + params().get('plan'))?.scrollIntoView({ block: 'center' });
  }
  function info(c) {
    return `<div class="card"><div class="card-head"><div class="card-title">合同资料</div><div class="payment-actions"><button class="btn btn-sm" data-pay-action="edit-contract">编辑合同</button><button class="btn btn-sm" data-pay-action="scan">查看 / 关联合同扫描件（${c.files.length}）</button></div></div><div class="card-body"><dl class="payment-info">${[['甲方', c.partyA], ['乙方', c.partyB], ['合同类型', c.type], ['签订日期', c.signDate], ['履行期间', `${c.startDate || '待定'} ~ ${c.endDate || '待定'}`], ['联系人', `${c.contact || ''} ${c.phone || ''}`], ['合同内容', c.content], ['备注', c.note]].map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value || '—')}</dd></div>`).join('')}</dl><div class="payment-note">${esc(c.currencyVerified ? '总额币种已人工核对：' + c.currency : '币种待核对')}<button class="btn btn-sm btn-ghost" data-pay-action="currency">核对 / 修改总额币种</button></div></div></div>`;
  }
  function plans(c) {
    return `<div class="payment-actions payment-section-actions">${!c.currencyVerified ? '<button class="btn btn-primary" data-pay-action="currency">先核对合同币种</button>' : !c.archivedAt ? '<button class="btn btn-primary" data-pay-action="add-plan">＋ 手动新增计划</button><button class="btn" data-pay-action="batch">按月 / 季 / 年生成</button>' : ''}<span class="muted payment-caption">不会根据合同总额或履行日期自动生成欠款</span></div>
      <div class="payment-plan-list">${detail.plans.map(p => `<article class="card payment-plan ${p.status === 'cancelled' ? 'is-cancelled' : ''}" id="plan-${esc(p.id)}"><div class="card-head"><div><div class="card-title">${esc(p.title)}</div><div class="muted payment-caption">应付日 ${esc(p.dueDate || '待定')} · 负责人 ${esc(p.owner || '未指定')}</div></div><div class="payment-badges"><span class="badge ${p.paymentStatus === '已付清' ? 'badge-green' : p.paymentStatus === '部分付款' ? 'badge-amber' : 'badge-gray'}">${p.paymentStatus}</span>${p.overdue ? '<span class="badge badge-red">逾期</span>' : ''}${p.status === 'cancelled' ? '<span class="badge badge-gray">已取消</span>' : ''}</div></div>
      <div class="card-body"><div class="payment-plan-amounts"><div><span>本期应付</span><b>${esc(money(p.amountMinor, p.currency))}</b></div><div><span>净已付（扣退款）</span><b>${esc(money(p.paidMinor, p.currency))}</b></div><div><span>${p.status === 'cancelled' ? '已取消的未结余额' : '剩余应付'}</span><b class="payment-balance">${esc(money(p.remainingMinor, p.currency))}</b></div></div>
      <div class="payment-plan-meta"><span>服务期间：${esc(p.serviceStart || '待定')} ~ ${esc(p.serviceEnd || '待定')}</span><span>${esc(meta.categories.find(x => x.id === p.categoryId)?.name || p.categorySnapshot)} · ${esc(meta.departments.find(x => x.id === p.departmentId)?.name || p.departmentSnapshot)}</span><span>资料：${esc(p.preparation)} · ${esc(p.nature)}</span></div>
      ${p.conditions ? `<p class="payment-caption">付款条件：${esc(p.conditions)}</p>` : ''}${p.note ? `<p class="payment-caption">备注：${esc(p.note)}</p>` : ''}${p.cancelReason ? `<p class="payment-caption">取消原因：${esc(p.cancelReason)}</p>` : ''}
      <div class="payment-actions">${p.status !== 'cancelled' ? `${p.remainingMinor > 0 ? `<button class="btn btn-primary btn-sm" data-pay-action="pay" data-plan-id="${p.id}">登记实际付款</button>` : ''}<button class="btn btn-sm" data-pay-action="edit-plan" data-plan-id="${p.id}">编辑计划 / 资料状态</button><button class="btn btn-sm btn-ghost" data-pay-action="cancel-plan" data-plan-id="${p.id}">取消计划</button>` : ''}${!detail.entries.some(e => e.paymentPlanId === p.id) ? `<button class="btn btn-sm btn-ghost" data-pay-action="delete-plan" data-plan-id="${p.id}">删除</button>` : ''}</div></div></article>`).join('') || '<div class="card empty">尚未安排付款计划，请根据合同中的明确付款条件新增。</div>'}</div>`;
  }
  async function planForm(p = null) {
    await loadMeta(); const contractId = detail.contract.id, key = requestId();
    const m = openModal({ title: p ? '编辑付款计划 · ' + p.title : '手动新增付款计划', wide: true, body: `<form>${commonFields(p || {})}${footer('保存计划')}</form>` });
    bind(m, async b => { await api(p ? `/api/payment-plans/${p.id}` : `/api/contracts/${contractId}/payment-plans`, { method: p ? 'PUT' : 'POST', body: JSON.stringify({ ...b, requestId: key, operator: S.user }) }); await renderContract(); toast('付款计划已保存，未登记实际付款'); });
  }
  async function batchForm() {
    await loadMeta(); const contractId = detail.contract.id, key = requestId(); let base = null, generated = null, busy = false;
    const m = openModal({ title: '等额付款计划 · 先预览后保存', wide: true, body: `<form id="payment-batch-form">${commonFields({}, true)}<div class="payment-form-error" role="alert"></div><div class="form-actions"><button class="btn btn-primary" type="submit">生成预览（不保存）</button></div></form><div id="payment-preview"></div>` });
    m.querySelector('form').addEventListener('input', () => { generated = null; m.querySelector('#payment-preview').innerHTML = ''; });
    m.querySelector('form').addEventListener('change', () => { generated = null; m.querySelector('#payment-preview').innerHTML = ''; });
    m.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault(); if (busy) return; busy = true;
      const btn = m.querySelector('[type="submit"]'); btn.disabled = true;
      try {
        base = Object.fromEntries(new FormData(e.target)); const result = await api(`/api/contracts/${contractId}/payment-preview`, { method: 'POST', body: JSON.stringify(base) }); generated = result.items;
        m.querySelector('#payment-preview').innerHTML = `<h3 class="payment-preview-title">预览 ${generated.length} 期 · 可逐期修改日期、期间和金额</h3><div class="table-wrap"><table class="table payment-preview-table"><thead><tr><th>名称</th><th>应付日</th><th>金额 ${esc(base.currency)}</th><th>服务开始</th><th>服务结束</th></tr></thead><tbody>${generated.map((p, i) => `<tr data-preview-index="${i}"><td><input class="input" data-key="title" aria-label="第${i + 1}期名称" value="${esc(p.title)}"></td><td><input class="input" type="date" data-key="dueDate" aria-label="第${i + 1}期应付日" value="${p.dueDate}"></td><td><input class="input" data-key="amount" aria-label="第${i + 1}期金额" value="${esc(base.amount)}"></td><td><input class="input" type="date" data-key="serviceStart" aria-label="第${i + 1}期服务开始" value="${p.serviceStart}"></td><td><input class="input" type="date" data-key="serviceEnd" aria-label="第${i + 1}期服务结束" value="${p.serviceEnd}"></td></tr>`).join('')}</tbody></table></div><label class="payment-note"><input type="checkbox" id="payment-confirm-past"> 如包含过去应付日，我已逐期核对，确认这是明确约定的未结付款，不是系统推断的历史欠款。</label><div class="payment-form-error" id="payment-save-error" role="alert"></div><div class="form-actions"><button type="button" class="btn btn-ghost" data-act="modal-close">取消</button><button type="button" class="btn btn-primary" id="payment-save-batch">确认保存这 ${generated.length} 期</button></div>`;
        m.querySelector('#payment-save-batch').addEventListener('click', async e => {
          if (busy || !generated) return; busy = true; e.target.disabled = true;
          try { const items = [...m.querySelectorAll('[data-preview-index]')].map((row, i) => ({ ...base, ...generated[i], ...Object.fromEntries([...row.querySelectorAll('[data-key]')].map(el => [el.dataset.key, el.value])) })); await api(`/api/contracts/${contractId}/payment-plans`, { method: 'POST', body: JSON.stringify({ items, requestId: key, operator: S.user, confirmPast: m.querySelector('#payment-confirm-past').checked }) }); m._close(); await renderContract(); toast('批量计划已保存，每期仍可单独编辑'); }
          catch (err) { m.querySelector('#payment-save-error').textContent = err.message; e.target.disabled = false; }
          finally { busy = false; }
        });
        m.querySelector('.payment-form-error').textContent = '';
      } catch (err) { m.querySelector('.payment-form-error').textContent = err.message; }
      finally { busy = false; btn.disabled = false; }
    });
  }
  function paymentForm(p) {
    const key = requestId();
    const m = openModal({ title: '登记实际付款 · ' + p.title, body: `<div class="payment-warning">剩余 ${esc(money(p.remainingMinor, p.currency))}。请只登记已经实际支付的款项。</div><form><div class="form-grid">${f('实际付款日 *', 'actualDate', input('actualDate', todayStr(), 'date', true))}${f('实际付款金额 * · ' + p.currency, 'amount', input('amount', decimal(p.remainingMinor, p.currency), 'text', true))}${f('凭证链接（选填）', 'voucherUrl', input('voucherUrl', '', 'url'), true, '可留空；只支持完整 http / https 链接，不上传文件')}${f('付款备注', 'note', input('note'), true)}</div><div class="payment-note">带入 ${esc(p.categorySnapshot)} · ${esc(p.departmentSnapshot)} · ${esc(p.nature)}；保存后即成为同一份费用账单记录。</div>${footer('确认登记实际付款')}</form>` });
    bind(m, async b => { await api(`/api/payment-plans/${p.id}/payments`, { method: 'POST', body: JSON.stringify({ ...b, requestId: key, operator: S.user }) }); await renderContract(); toast('实际付款已登记，余额与提醒已更新'); });
  }
  function reasonForm(title, hint, path, extra = {}) {
    const m = openModal({ title, body: `<div class="payment-warning">${hint}</div><form>${f('原因 *', 'reason', input('reason', '', 'text', true))}${footer('确认' + title)}</form>` });
    bind(m, async b => { await api(path, { method: 'POST', body: JSON.stringify({ ...b, ...extra, operator: S.user }) }); await renderContract(); toast(title + '已完成'); });
  }
  function currencyForm() {
    const m = openModal({ title: '人工核对合同总额币种', body: `<form><div class="payment-warning">请查看合同原件。此处只确认合同总额的币种，不修改已有计划与付款的币种。</div>${f('合同总额币种', 'currency', currencyOptions(detail.contract.currency))}${footer('我已核对，保存币种')}</form>` });
    bind(m, async b => { await api(`/api/contracts/${detail.contract.id}/currency`, { method: 'PUT', body: JSON.stringify({ ...b, operator: S.user }) }); await renderContract(); });
  }
  async function settingsForm() {
    const data = await loadMeta();
    const rows = (items, category) => items.map(r => `<div class="payment-setting-row" data-ref-id="${r.id}"><input class="input" data-ref-name aria-label="名称" value="${esc(r.name)}">${category ? `<select class="select" data-ref-parent aria-label="所属大类"><option value="">大类</option>${data.categories.filter(x => !x.parentId && x.id !== r.id).map(x => `<option value="${x.id}" ${r.parentId === x.id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}<label><input type="checkbox" data-ref-active ${r.active ? 'checked' : ''}>启用</label></div>`).join('');
    const m = openModal({ title: '费用分类、部门与付款提醒', wide: true, body: `<form>${f('未来应付提醒天数（含今天，1–90）', 'reminderDays', input('reminderDays', data.reminderDays, 'number', true))}<div class="payment-note">名称修改保留稳定 ID；已使用的分类和部门请停用，历史付款快照保留。费用分类与库存分类独立。</div><h3 class="payment-preview-title">费用分类</h3><div id="payment-category-refs">${rows(data.categories, true)}</div><button type="button" class="btn btn-sm" data-add-ref="category">＋ 新增分类</button><h3 class="payment-preview-title">部门（与现有资产、库存共用名称）</h3><div id="payment-department-refs">${rows(data.departments, false)}</div><button type="button" class="btn btn-sm" data-add-ref="department">＋ 新增部门</button>${footer('保存设置')}</form>` });
    m.querySelectorAll('[data-add-ref]').forEach(btn => btn.addEventListener('click', () => { const category = btn.dataset.addRef === 'category'; m.querySelector(category ? '#payment-category-refs' : '#payment-department-refs').insertAdjacentHTML('beforeend', rows([{ id: requestId(), name: '', active: true }], category)); }));
    bind(m, async b => { const read = selector => [...m.querySelectorAll(selector + ' [data-ref-id]')].map(row => ({ id: row.dataset.refId, name: row.querySelector('[data-ref-name]').value, active: row.querySelector('[data-ref-active]').checked, parentId: row.querySelector('[data-ref-parent]')?.value || '' })); await api('/api/finance/meta', { method: 'PUT', body: JSON.stringify({ reminderDays: b.reminderDays, categories: read('#payment-category-refs'), departments: read('#payment-department-refs'), operator: S.user }) }); S.meta = await api('/api/meta'); await renderSettings(); toast('付款基础设置已保存'); });
  }
  document.addEventListener('click', async e => {
    const btn = e.target.closest('[data-pay-action]'); if (!btn) return; e.preventDefault();
    try {
      const action = btn.dataset.payAction, p = detail?.plans.find(x => x.id === btn.dataset.planId);
      if (action === 'settings') return await settingsForm();
      if (action === 'tab') { currentTab = btn.dataset.tab; return await renderContract(); }
      if (action === 'currency') return currencyForm();
      if (action === 'add-plan') return await planForm();
      if (action === 'edit-plan' && p) return await planForm(p);
      if (action === 'batch') return await batchForm();
      if (action === 'pay' && p) return paymentForm(p);
      if (action === 'scan') return await openContractScan(detail.contract.id);
      if (action === 'edit-contract') return await openContractForm(detail.contract);
      if (action === 'archive') return reasonForm(detail.contract.archivedAt ? '恢复归档' : '归档合同', '合同资料与全部付款历史保留，未结款继续提醒；归档不等于取消付款。', `/api/contracts/${detail.contract.id}/archive`, { archived: !detail.contract.archivedAt });
      if (action === 'cancel-plan' && p) return reasonForm('取消计划', '取消后不再待付，但已付金额与付款历史保留。实际已付款错误应单独作废。', `/api/payment-plans/${p.id}/cancel`);
      if (action === 'delete-plan' && p && await askConfirm('仅允许删除完全没有付款历史的计划，确认删除？')) { await api(`/api/payment-plans/${p.id}`, { method: 'DELETE' }); await renderContract(); }
    } catch (err) { toast(err.message, 'err'); }
  });
  return { home, renderContract, renderReminders, money, amountGroups, link, currencyOptions, bind, requestId, resetTab: () => { currentTab = 'plans'; } };
})();
