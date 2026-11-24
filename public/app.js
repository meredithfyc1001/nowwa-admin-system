'use strict';
/* ============================================================
 * 挪瓦行政管理系统 - 前端逻辑（原生 JS，无框架依赖）
 * ============================================================ */

/* ---------------- 工具函数 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

const fmtMoney = (n) => '¥' + Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const fmtDate = (iso) => (iso || '').slice(0, 10);
const shanghaiDateTime = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtDateTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return shanghaiDateTime.format(d);
};
const todayStr = () => {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
};

/* ---------------- API ---------------- */
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (S.token) headers.Authorization = 'Bearer ' + S.token;
  const res = await fetch(path, { headers, ...opts });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth/')) {
    S.token = '';
    localStorage.removeItem('warehouse_token');
    showLogin();
    throw new Error(data.error || '需要访问密码');
  }
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

/* 访问密码：登录弹层、退出、带 token 的下载链接 */
let loginShown = false;
function authUrl(path) {
  if (!S.token) return path;
  return path + (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(S.token);
}
function showLogin() {
  if (loginShown) return;
  loginShown = true;
  const name = (S.meta && S.meta.companyName) || '物资管理系统';
  const mask = document.createElement('div');
  mask.id = 'login-mask';
  mask.className = 'login-mask';
  mask.innerHTML = `
    <div class="login-box">
      <div class="login-logo">🔐</div>
      <div class="login-title">${esc(name)}</div>
      <div class="login-sub">系统已开启访问密码，请输入密码进入</div>
      <input class="input" id="login-pw" type="password" placeholder="访问密码" autocomplete="current-password" style="margin:12px 0 4px">
      <div id="login-err" style="display:none;color:var(--red);font-size:12.5px;min-height:18px"></div>
      <button class="btn btn-primary" id="login-btn" style="width:100%;margin-top:6px">进入系统</button>
    </div>`;
  document.body.appendChild(mask);
  const errEl = mask.querySelector('#login-err');
  const pwEl = mask.querySelector('#login-pw');
  const btn = mask.querySelector('#login-btn');
  const doLogin = async () => {
    const pw = pwEl.value;
    if (!pw) { errEl.style.display = ''; errEl.textContent = '请输入密码'; return; }
    btn.disabled = true;
    try {
      const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
      S.token = r.token;
      localStorage.setItem('warehouse_token', r.token);
      mask.remove();
      loginShown = false;
      await initApp();
    } catch (e) {
      errEl.style.display = '';
      errEl.textContent = e.message;
      btn.disabled = false;
      pwEl.select();
    }
  };
  btn.addEventListener('click', doLogin);
  pwEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  pwEl.focus();
}
async function doLogout() {
  try { if (S.token) await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch (e) { /* 忽略 */ }
  S.token = '';
  localStorage.removeItem('warehouse_token');
  location.hash = '#/dashboard';
  location.reload();
}

/* ---------------- 全局状态 ---------------- */
const S = {
  meta: null,
  view: 'dashboard',
  mapEditing: false,
  user: localStorage.getItem('warehouse_user') || '',
  token: localStorage.getItem('warehouse_token') || '',
  warehouse: localStorage.getItem('warehouse_active') || '',
  settingsWarehouse: '',
  theme: localStorage.getItem('wms_theme') || 'auto', // 主题：auto / light / dark
  selMode: false, // 物资列表多选模式（点击“批量出库”后开启，勾选框才显示）
  selItems: new Set(), // 多选模式下勾选的物资 id
  filters: {
    assets: { q: '', status: '', category: '', warehouse: '' },
    items: { q: '', category: '', low: '', warehouse: '' },
    cards: { q: '', status: '', departed: '' },
    contracts: { q: '', type: '', status: '', life: '', hasScan: '' },
    records: { q: '', type: '', kind: '' }
  }
};

/* ---- 仓库辅助 ---- */
function whList(meta) {
  return (meta.warehouses && meta.warehouses.length ? meta.warehouses : [{ name: '机房仓库', locations: meta.locations || [] }]).map((w) => w.name);
}
function whLocations(meta, name) {
  const w = (meta.warehouses || []).find((x) => x.name === name);
  return w ? w.locations : [];
}
function effWh(x) { return x.warehouse || whList(S.meta || {})[0] || '机房仓库'; }
function activeWh(meta) {
  const list = whList(meta);
  if (!list.includes(S.warehouse)) S.warehouse = list[0] || '机房仓库';
  return S.warehouse;
}

/* ---------------- 主题切换 ---------------- */
const THEME_MODES = ['auto', 'light', 'dark'];
const THEME_LABEL = { auto: '跟随系统', light: '浅色', dark: '深色' };

/* 实际生效的主题（auto 时跟随操作系统） */
function resolvedTheme() {
  const m = S.theme || 'auto';
  if (m === 'auto') {
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  return m;
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', resolvedTheme());
  const chip = $('#themeChip');
  if (chip) chip.querySelector('span').textContent = THEME_LABEL[S.theme] || THEME_LABEL.auto;
}

function cycleTheme() {
  const i = THEME_MODES.indexOf(S.theme);
  S.theme = THEME_MODES[(i + 1) % THEME_MODES.length];
  localStorage.setItem('wms_theme', S.theme);
  applyTheme();
  const name = { auto: '跟随系统', light: '浅色', dark: '深色' }[S.theme];
  toast('主题已切换：' + name);
}

/* ---------------- 提示 / 弹窗 ---------------- */
function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icon = type === 'err' ? '❌' : type === 'warn' ? '⚠️' : '✅';
  el.innerHTML = `<span>${icon}</span><span>${esc(msg)}</span>`;
  $('#toastRoot').appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(10px)';
    setTimeout(() => el.remove(), 260);
  }, 2600);
}

function openModal({ title, body, foot = '', wide = false }) {
  const mask = document.createElement('div');
  mask.className = 'modal-mask';
  mask.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}">
      <div class="modal-head">
        <div class="modal-title">${esc(title)}</div>
        <button type="button" class="modal-close" data-act="modal-close">✕</button>
      </div>
      <div class="modal-body">${body}</div>
      ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
    </div>`;
  $('#modalRoot').appendChild(mask);
  const close = () => mask.remove();
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  mask.querySelector('[data-act="modal-close"]').addEventListener('click', close);
  const modalEl = mask.querySelector('.modal');
  modalEl._close = close;
  return modalEl;
}

function askConfirm(message, { danger = true, title = '请确认' } = {}) {
  return new Promise((resolve) => {
    const m = openModal({
      title,
      body: `<div style="font-size:14px;line-height:1.8">${message}</div>`,
      foot: `
        <button type="button" class="btn btn-ghost" data-act="confirm-no">取消</button>
        <button type="button" class="btn ${danger ? 'btn-red' : 'btn-primary'}" data-act="confirm-yes">确定</button>`
    });
    m.querySelector('[data-act="confirm-no"]').addEventListener('click', () => { m._close(); resolve(false); });
    m.querySelector('[data-act="confirm-yes"]').addEventListener('click', () => { m._close(); resolve(true); });
  });
}

function bindForm(modalEl, onSubmit) {
  const form = modalEl.querySelector('form');
  let busy = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !form.reportValidity()) return;
    busy = true;
    const btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    try {
      await onSubmit(new FormData(form));
      modalEl._close();
    } catch (err) {
      toast(err.message, 'err');
      if (btn) btn.disabled = false;
    } finally { busy = false; }
  });
}

/* 表单构建辅助 */
function field(label, html, opts = {}) {
  const req = opts.req ? '<span class="req">*</span>' : '';
  const hint = opts.hint ? `<div class="hint">${opts.hint}</div>` : '';
  return `<div class="form-item ${opts.full ? 'full' : ''}">
    <label>${esc(label)}${req}</label>${html}${hint}</div>`;
}
function selOpts(list, selected) {
  const arr = list.map((v) => `<option value="${esc(v)}" ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const extra = selected && !list.includes(selected)
    ? `<option value="${esc(selected)}" selected>${esc(selected)}</option>` : '';
  return arr + extra;
}
const textInput = (name, val = '', ph = '') =>
  `<input class="input" name="${name}" value="${esc(val)}" placeholder="${esc(ph)}">`;
const numInput = (name, val = '', opts = '') =>
  `<input class="input" name="${name}" type="number" ${opts} value="${esc(val)}">`;

/* ---------------- 路由 ---------------- */
const TITLES = {
  dashboard: '仪表盘',
  assets: '固定资产',
  items: '物资库存',
  map: '仓库分布图',
  cards: '门禁实体卡',
  contracts: '合同管理',
  'contract-payment': '合同付款详情',
  payments: '应付跟进',
  expenses: '行政费用账单',
  records: '出入库流水',
  settings: '基础设置'
};

function router() {
  const previousView = S.view;
  const hash = location.hash || '#/dashboard';
  const view = (hash.replace('#/', '').split('?')[0]) || 'dashboard';
  if (view === 'payables') { const q = new URLSearchParams(hash.split('?')[1] || ''); q.set('tab', 'pending'); location.replace('#/expenses?' + q); return; }
  S.view = TITLES[view] ? view : 'dashboard';
  if (S.view !== 'items' && (S.selMode || S.selItems.size)) { // 离开物资页自动退出多选
    S.selMode = false;
    S.selItems.clear();
  }
  $('#pageTitle').textContent = TITLES[S.view];
  $$('#nav .nav-item').forEach((el) => el.classList.toggle('active', el.dataset.view === (S.view === 'contract-payment' ? 'contracts' : S.view === 'payments' ? 'dashboard' : S.view)));
  if (S.view === 'contract-payment' && (previousView !== 'contract-payment' || S.paymentHash !== hash)) { PaymentUI.resetTab(); S.paymentHash = hash; }
  const viewMap = {
    dashboard: renderDashboard,
    assets: renderAssets,
    items: renderItems,
    map: renderMap,
    cards: renderCards,
    contracts: renderContracts,
    'contract-payment': PaymentUI.renderContract,
    payments: PaymentUI.renderReminders,
    expenses: ExpenseUI.render,
    records: renderRecords,
    settings: renderSettings
  };
  viewMap[S.view]().catch((err) => {
    $('#content').innerHTML = `<div class="empty"><div class="empty-icon">😵</div><div class="empty-text">加载失败：${esc(err.message)}</div></div>`;
  });
}

/* ---------------- 徽章 ---------------- */
const ASSET_BADGE = { '在库': 'badge-blue', '已领用': 'badge-green', '维修中': 'badge-amber', '闲置': 'badge-gray', '盘亏': 'badge-red', '已报废': 'badge-gray' };
const RECORD_BADGE = {
  '入库': 'badge-green', '出库': 'badge-red', '申领': 'badge-blue', '发放': 'badge-red', '盘点调整': 'badge-amber',
  '领用': 'badge-blue', '归还': 'badge-green', '维修': 'badge-amber',
  '报废': 'badge-red', '恢复': 'badge-blue', '新增': 'badge-blue',
  '编辑': 'badge-gray', '删除': 'badge-gray', '导入': 'badge-green', '付款': 'badge-green', '作废': 'badge-red'
};
function itemLevel(i) {
  if (i.stock <= 0) return ['缺货', 'badge-red'];
  if (i.stock <= i.minStock) return ['库存偏低', 'badge-amber'];
  return ['正常', 'badge-green'];
}

/* ---------------- 合同 ---------------- */
const CONTRACT_STATUSES = ['正常履行', '到期终止', '提前终止', '到期续签', '一次性合同'];
const CONTRACT_BADGE = {
  '正常履行': 'badge-green', '到期终止': 'badge-gray', '提前终止': 'badge-red',
  '到期续签': 'badge-blue', '一次性合同': 'badge-gray'
};
const LIFE_BADGE = {
  '履行中': 'badge-green', '长期有效': 'badge-blue', '即将到期': 'badge-amber', '已到期': 'badge-red'
};

/* 与后端一致：台账状态非「正常履行」直接用；否则按终止日期推导 */
function contractLife(c) {
  if (c.status !== '正常履行') return { label: c.status, days: null };
  const end = (c.endDate || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return { label: '长期有效', days: null };
  const days = Math.round((new Date(end + 'T00:00:00') - new Date(todayStr() + 'T00:00:00')) / 86400000);
  if (days < 0) return { label: '已到期', days };
  if (days <= 90) return { label: '即将到期', days };
  return { label: '履行中', days };
}

/* ============================================================
 * 仪表盘
 * ============================================================ */
function uiIcon(name) { return `<svg class="ui-icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`; }

async function renderDashboard() {
  const ov = await api('/api/overview');
  const a = ov.assets, it = ov.items;
  const ct = ov.contracts || { total: 0, active: 0, expiring: 0, expiredOpen: 0, longTerm: 0, totalAmount: 0, knownAmount: 0, upcoming: [] };

  const contractUpcomingRows = ct.upcoming.length ? ct.upcoming.map((u) => `
    <tr>
      <td><b>${esc(u.code)}</b></td>
      <td>${esc(u.name)}</td>
      <td><span class="tag">${esc(u.type || '其他')}</span></td>
      <td class="muted">${esc(u.partyB || '—')}</td>
      <td class="muted">${esc(u.endDate || '—')}</td>
      <td>${u.expired
        ? `<span class="badge badge-red">已到期 ${-u.days} 天</span>`
        : `<span class="badge badge-amber">剩 ${u.days} 天</span>`}</td>
    </tr>`).join('')
    : `<tr><td colspan="6"><div class="empty"><div class="empty-icon">🎉</div><div class="empty-text">未来 90 天内暂无合同到期</div></div></td></tr>`;

  const lowRows = ov.lowItems.slice(0, 5).length ? ov.lowItems.slice(0, 5).map((i) => `
    <tr>
      <td><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.code)} · ${esc(i.category)}</div></td>
      <td class="center">${esc(i.location)}</td>
      <td class="center"><b>${i.stock}</b> / ${i.minStock} ${esc(i.unit)}</td>
      <td class="center"><span class="badge ${itemLevel(i)[1]}">${itemLevel(i)[0]}</span></td>
      <td class="center"><button class="btn btn-sm btn-primary" data-act="item-stockin" data-id="${i.id}">入库</button></td>
    </tr>`).join('')
    : `<tr><td colspan="5"><div class="empty"><div class="empty-icon">🎉</div><div class="empty-text">库存充足，无低库存预警</div></div></td></tr>`;

  const statuses = [
    ['在库', a.byStatus['在库'], '#2563eb'],
    ['已领用', a.byStatus['已领用'], '#16a34a'],
    ['维修中', a.byStatus['维修中'], '#d97706'],
    ['闲置', a.byStatus['闲置'], '#94a3b8'],
    ['盘亏', a.byStatus['盘亏'], '#dc2626'],
    ['已报废', a.byStatus['已报废'], '#cbd5e1']
  ];
  const maxStatus = Math.max(1, ...statuses.map((s) => s[1]));
  const bars = statuses.map(([name, val, color]) => `
    <div class="asset-bar">
      <span class="lbl">${name}</span>
      <div class="track"><div class="fill" style="width:${Math.round(val / maxStatus * 100)}%;background:${color}"></div></div>
      <span class="val" style="color:${color}">${val}</span>
    </div>`).join('');

  const recentRows = ov.recentRecords.length ? ov.recentRecords.map((r) => `
    <tr>
      <td class="muted" style="font-size:12px">${esc(recordDateLabel(r))}${r.reversedBy ? '<div>已撤销</div>' : ''}</td>
      <td><span class="badge ${RECORD_BADGE[r.type] || 'badge-gray'}">${esc(r.type)}</span></td>
      <td>${esc(r.refName)}<div class="muted" style="font-size:12px">${esc(r.refCode || '')}</div></td>
      <td class="num">${r.kind === 'stock' ? (r.qty > 0 ? '+' : '') + r.qty : '—'}</td>
      <td>${esc(r.operator || '—')}</td>
      <td class="muted">${esc(r.note || '')}</td>
    </tr>`).join('')
    : `<tr><td colspan="6"><div class="empty"><div class="empty-text">暂无流水记录</div></div></td></tr>`;

  $('#content').innerHTML = `
    <section class="welcome-panel" aria-label="工作台概览">
      <div class="welcome-copy">
        <span class="welcome-kicker">行政工作台 <span class="welcome-kicker-dot"></span> OVERVIEW</span>
        <h1>重要事务，一目了然</h1>
        <p>资产、物资与合同动态，集中在这里查看和处理。</p>
      </div>
      <div class="welcome-decoration" aria-hidden="true"><span></span><span></span><span></span></div>
    </section>
    ${ExpenseUI.home(ov.expenses)}
    ${PaymentUI.home(ov.payments)}
    <div class="stat-grid three">
      <div class="stat-card">
        <div class="stat-icon blue">${uiIcon('monitor')}</div>
        <div class="stat-info">
          <div class="stat-value">${a.total}</div>
          <div class="stat-label">固定资产总数</div>
          <div class="stat-sub">在库 ${a.byStatus['在库']} · 已领用 ${a.byStatus['已领用']} · 维修中 ${a.byStatus['维修中']}</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon slate">${uiIcon('package')}</div>
        <div class="stat-info">
          <div class="stat-value">${it.totalStock}</div>
          <div class="stat-label">物资库存总量（${it.kinds} 种）</div>
          <div class="stat-sub">今日入库 +${ov.today.stockIn} · 出库 -${ov.today.stockOut}</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon ${it.outCount > 0 ? 'red' : (it.lowCount > 0 ? 'amber' : 'green')}">${uiIcon('alert')}</div>
        <div class="stat-info">
          <div class="stat-value">${it.lowCount + it.outCount}</div>
          <div class="stat-label">待补货物资</div>
          <div class="stat-sub">${it.lowCount} 种偏低 · ${it.outCount} 种缺货</div>
        </div>
      </div>
    </div>

    <div class="card quick-card" style="margin-top:16px">
      <div class="card-head"><div class="card-title">${uiIcon('bolt')} 快捷操作</div></div>
      <div class="card-body">
        <div class="quick-actions">
          <button class="quick-btn" data-act="asset-add"><span class="q-icon" style="background:var(--primary-light)">${uiIcon('monitor')}</span><span><div class="q-title">新增固定资产</div><div class="q-desc">登记电脑、显示器等设备</div></span></button>
          <button class="quick-btn" data-act="item-add"><span class="q-icon" style="background:var(--green-light)">${uiIcon('package')}</span><span><div class="q-title">新增物资</div><div class="q-desc">建立办公/保洁/物料档案</div></span></button>
          <button class="quick-btn" data-act="item-stockin"><span class="q-icon" style="background:var(--amber-light)">${uiIcon('in')}</span><span><div class="q-title">物资入库</div><div class="q-desc">采购到货、补货入库（可多选）</div></span></button>
          <button class="quick-btn" data-act="item-stockout"><span class="q-icon" style="background:var(--red-light)">${uiIcon('out')}</span><span><div class="q-title">物资出库</div><div class="q-desc">部门领用、消耗出库（可多选）</div></span></button>
          <button class="quick-btn" data-act="gift-out"><span class="q-icon" style="background:var(--primary-light)">${uiIcon('gift')}</span><span><div class="q-title">伴手礼出库</div><div class="q-desc">郭版 / 标版套装配发</div></span></button>
          <button class="quick-btn" data-act="onboard-open"><span class="q-icon" style="background:var(--green-light)">${uiIcon('user-plus')}</span><span><div class="q-title">入职配备</div><div class="q-desc">配资产、发用品、发门禁卡</div></span></button>
          <button class="quick-btn" data-act="offboard-open"><span class="q-icon" style="background:var(--amber-light)">${uiIcon('user-minus')}</span><span><div class="q-title">离职归还</div><div class="q-desc">一键归还名下资产与门禁卡</div></span></button>
        </div>
      </div>
    </div>

    <div class="dash-grid" style="margin-top:16px">
      <div class="card">
        <div class="card-head"><div class="card-title">${uiIcon('alert')} 低库存预警</div>
          <a class="btn btn-sm btn-ghost" href="#/items">查看全部 →</a></div>
        <div class="card-body no-pad">
          <div class="table-wrap"><table class="table mini-table">
            <thead><tr><th>物资</th><th class="center">库位</th><th class="center">库存 / 下限</th><th class="center">状态</th><th class="center">操作</th></tr></thead>
            <tbody>${lowRows}</tbody>
          </table></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title">${uiIcon('chart')} 资产状态分布</div></div>
        <div class="card-body"><div class="asset-bars">${bars}</div></div>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head"><div class="card-title">${uiIcon('clock')} 合同到期提醒</div>
        <a class="btn btn-sm btn-ghost" href="#/contracts">合同管理 →</a></div>
      <div class="card-body no-pad">
        <div class="table-wrap"><table class="table mini-table">
          <thead><tr><th>编号</th><th>合同名称</th><th>类型</th><th>对方单位</th><th>终止日期</th><th>状态</th></tr></thead>
          <tbody>${contractUpcomingRows}</tbody>
        </table></div>
      </div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="card-head"><div class="card-title">${uiIcon('records')} 最近动态</div>
        <a class="btn btn-sm btn-ghost" href="#/records">全部流水 →</a></div>
      <div class="card-body no-pad">
        <div class="table-wrap"><table class="table mini-table">
          <thead><tr><th>时间</th><th>类型</th><th>对象</th><th class="num">数量</th><th>经办人</th><th>备注</th></tr></thead>
          <tbody>${recentRows}</tbody>
        </table></div>
      </div>
    </div>`;
}

/* ============================================================
 * 固定资产
 * ============================================================ */
async function renderAssets() {
  const f = S.filters.assets;
  const qs = new URLSearchParams();
  if (f.warehouse) qs.set('warehouse', f.warehouse);
  if (f.status) qs.set('status', f.status);
  if (f.category) qs.set('category', f.category);
  if (f.q) qs.set('q', f.q);
  const [list, meta] = await Promise.all([api('/api/assets?' + qs.toString()), loadMeta()]);

  const rows = list.length ? list.map((a) => {
    const btns = {
      '在库': `<button class="icon-btn primary" title="领用" aria-label="领用" data-act="asset-issue" data-id="${a.id}">${uiIcon('out')}</button>
               <button class="icon-btn amber" title="送修" aria-label="送修" data-act="asset-repair" data-id="${a.id}">${uiIcon('repair')}</button>`,
      '已领用': `<button class="icon-btn green" title="归还" aria-label="归还" data-act="asset-return" data-id="${a.id}">${uiIcon('in')}</button>
                 <button class="icon-btn amber" title="送修" aria-label="送修" data-act="asset-repair" data-id="${a.id}">${uiIcon('repair')}</button>`,
      '维修中': `<button class="icon-btn green" title="维修完成，归还入库" aria-label="维修完成，归还入库" data-act="asset-return" data-id="${a.id}">${uiIcon('check')}</button>`,
      '闲置': `<button class="icon-btn primary" title="启用领用" aria-label="启用领用" data-act="asset-issue" data-id="${a.id}">${uiIcon('out')}</button>
               <button class="icon-btn amber" title="送修" aria-label="送修" data-act="asset-repair" data-id="${a.id}">${uiIcon('repair')}</button>`,
      '盘亏': `<button class="icon-btn blue" title="找回，恢复在库" aria-label="找回，恢复在库" data-act="asset-restore" data-id="${a.id}">${uiIcon('restore')}</button>`,
      '已报废': `<button class="icon-btn blue" title="恢复在库" aria-label="恢复在库" data-act="asset-restore" data-id="${a.id}">${uiIcon('restore')}</button>`
    }[a.status] || '';
    const btnRest = (a.status !== '已报废'
      ? `<button class="icon-btn red" title="报废" aria-label="报废" data-act="asset-scrap" data-id="${a.id}">${uiIcon('scrap')}</button>`
      : '') +
      `<button class="icon-btn" title="编辑" aria-label="编辑" data-act="asset-edit" data-id="${a.id}">${uiIcon('edit')}</button>
       <button class="icon-btn red" title="删除" aria-label="删除" data-act="asset-del" data-id="${a.id}">${uiIcon('trash')}</button>`;
    const hasUser = a.status === '已领用' || a.status === '闲置';
    return `<tr>
      <td><b>${esc(a.name)}</b><div class="muted" style="font-size:12px">${esc(a.code)}${a.assetNo ? ' · 台账号 ' + esc(a.assetNo) : ''}${a.assetType ? ' · ' + esc(a.assetType) : ''}</div></td>
      <td><span class="badge ${ASSET_BADGE[a.status] || 'badge-gray'}">${esc(a.status)}</span></td>
      <td>${esc(a.category)}</td>
      <td class="muted">${esc(a.model || '—')}${a.serialNo ? `<div style="font-size:12px">SN: ${esc(a.serialNo)}</div>` : ''}</td>
      <td>${hasUser ? `${esc(a.custodian || '—')}<div class="muted" style="font-size:12px">${esc(a.department || '')}${a.city ? ' · ' + esc(a.city) : ''}</div>` : '<span class="muted">—</span>'}</td>
      <td>${esc(a.location || '—')}<div class="muted" style="font-size:12px">${esc(effWh(a))}</div></td>
      <td class="muted">${fmtDate(a.purchaseDate)}</td>
      <td class="num">${a.purchasePrice ? fmtMoney(a.purchasePrice) : '<span class="muted">—</span>'}</td>
      <td class="center">${btns}${btnRest}</td>
    </tr>`;
  }).join('') : '';

  $('#content').innerHTML = `
    <div class="toolbar">
      <div class="search-box"><input class="input" id="f-assets-q" placeholder="搜索名称 / 编号 / 序列号 / 保管人..." value="${esc(f.q)}"></div>
      <select class="select" id="f-assets-warehouse">
        <option value="">全部仓库</option>
        ${whList(meta).map((w) => `<option ${f.warehouse === w ? 'selected' : ''}>${esc(w)}</option>`).join('')}
      </select>
      <select class="select" id="f-assets-status">
        <option value="">全部状态</option>
        ${['在库', '已领用', '维修中', '闲置', '盘亏', '已报废'].map((s) => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <select class="select" id="f-assets-category">
        <option value="">全部分类</option>
        ${meta.assetCategories.map((c) => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <div class="spacer"></div>
      <a class="btn btn-ghost" href="${authUrl('/api/export/assets')}">⬇ 导出 CSV</a>
      <button class="btn" data-act="assets-import">⬆ 导入</button>
      <button class="btn btn-primary" data-act="asset-add">＋ 新增固定资产</button>
    </div>
    <div class="card">
      <div class="card-body no-pad">
        <div class="table-wrap sticky-edges"><table class="table">
          <thead><tr>
            <th>资产</th><th>状态</th><th>分类</th><th>型号 / 序列号</th><th>保管人 / 部门</th>
            <th>库位</th><th>购置日期</th><th class="num">购置金额</th><th class="center">操作</th>
          </tr></thead>
          <tbody>${rows || `<tr><td colspan="9"><div class="empty"><div class="empty-icon">📭</div><div class="empty-text">暂无固定资产，点击右上角“新增固定资产”开始登记</div></div></td></tr>`}</tbody>
        </table></div>
      </div>
    </div>`;

  bindSearchInput('#f-assets-q', (v) => { f.q = v; }, renderAssets);
  $('#f-assets-warehouse').addEventListener('change', (e) => { f.warehouse = e.target.value; renderAssets(); });
  $('#f-assets-status').addEventListener('change', (e) => { f.status = e.target.value; renderAssets(); });
  $('#f-assets-category').addEventListener('change', (e) => { f.category = e.target.value; renderAssets(); });
  const awrap = $('.table-wrap.sticky-edges');
  attachHScroll(awrap);
  fitStickyTable(awrap);
}

/* 固定资产表单（新增 / 编辑） */
async function openAssetForm(asset) {
  const meta = await loadMeta();
  const isEdit = !!asset;
  const a = asset || {};
  const m = openModal({
    title: isEdit ? `编辑资产 · ${a.code}` : '新增固定资产',
    wide: true,
    body: `
      <form>
        <div class="form-grid">
          ${field('资产名称', textInput('name', a.name, '如：联想 ThinkPad X1 笔记本电脑'), { req: true, full: true })}
          ${field('分类', `<select class="select" name="category">${selOpts(meta.assetCategories, a.category || '笔记本电脑')}</select>`)}
          ${field('类型', textInput('assetType', a.assetType, '如：Windows 普通版'))}
          ${field('仓库', `<select class="select" name="warehouse" data-wh-select>${selOpts(whList(meta), effWh(a))}</select>`)}
          ${field('库位', `<select class="select" name="location" data-loc-select>${selOpts(whLocations(meta, effWh(a)), a.location || whLocations(meta, effWh(a))[0] || '设备区')}</select>`)}
          ${field('型号', textInput('model', a.model, '如：ThinkPad X1 Carbon Gen12'))}
          ${field('序列号 / SN', textInput('serialNo', a.serialNo))}
          ${field('台账资产编号', textInput('assetNo', a.assetNo, '如：00023'))}
          ${field('状态', `<select class="select" name="status">${selOpts(['在库', '已领用', '维修中', '闲置', '盘亏', '已报废'], a.status || '在库')}</select>`)}
          ${field('供应商', textInput('supplier', a.supplier, '如：京东自营'))}
          ${field('供应商编码', textInput('supplierCode', a.supplierCode))}
          ${field('购置日期', `<input class="input" name="purchaseDate" type="date" value="${esc(a.purchaseDate || todayStr())}">`)}
          ${field('实际投入使用日期', `<input class="input" name="inUseDate" type="date" value="${esc(a.inUseDate || '')}">`)}
          ${field('购置金额（元）', numInput('purchasePrice', a.purchasePrice ?? '', 'min="0" step="0.01"'))}
          ${field('城市', textInput('city', a.city, '如：上海'))}
          ${field('备注', textInput('note', a.note), { full: true })}
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">${isEdit ? '保存修改' : '创建资产'}</button>
        </div>
      </form>`
  });
  const whSel = m.querySelector('[data-wh-select]');
  const locSel = m.querySelector('[data-loc-select]');
  if (whSel && locSel) {
    whSel.addEventListener('change', () => {
      locSel.innerHTML = selOpts(whLocations(meta, whSel.value), whLocations(meta, whSel.value)[0] || '');
    });
  }
  bindForm(m, async (fd) => {
    const payload = {
      name: fd.get('name'), warehouse: fd.get('warehouse') || whList(meta)[0] || '机房仓库', category: fd.get('category'), location: fd.get('location'),
      assetType: fd.get('assetType'), assetNo: fd.get('assetNo'),
      model: fd.get('model'), serialNo: fd.get('serialNo'), purchaseDate: fd.get('purchaseDate'),
      inUseDate: fd.get('inUseDate'), purchasePrice: Number(fd.get('purchasePrice')) || 0,
      supplier: fd.get('supplier'), supplierCode: fd.get('supplierCode'), city: fd.get('city'), status: fd.get('status'), note: fd.get('note')
    };
    if (isEdit) {
      await api(`/api/assets/${a.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('资产信息已更新');
    } else {
      await api('/api/assets', { method: 'POST', body: JSON.stringify(payload) });
      toast('固定资产已创建');
    }
    renderAssets();
  });
}

function openIssueModal(asset) {
  loadMeta().then((meta) => {
    const m = openModal({
      title: `领用资产 · ${asset.code}`,
      body: `
        <form>
          <div class="form-grid">
            ${field('领用人', textInput('custodian', S.user || '', '如：王芳'), { req: true })}
            ${field('使用部门', `<select class="select" name="department">${selOpts(meta.departments, '')}</select>`)}
            ${field('领用日期', `<input class="input" name="issueDate" type="date" value="${todayStr()}">`)}
            ${field('备注', textInput('note', '', '选填'), { full: true })}
          </div>
          <div class="form-actions">
            <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
            <button type="submit" class="btn btn-primary">确认领用</button>
          </div>
        </form>`
    });
    bindForm(m, async (fd) => {
      const payload = { custodian: fd.get('custodian'), department: fd.get('department'), issueDate: fd.get('issueDate'), note: fd.get('note') };
      await api(`/api/assets/${asset.id}/issue`, { method: 'POST', body: JSON.stringify(payload) });
      toast(`「${asset.name}」已登记领用`);
      renderAssets();
    });
  });
}

function openNoteModal(title, apiPath, asset, confirmText) {
  const m = openModal({
    title,
    body: `
      <form>
        ${field('备注', textInput('note', '', '选填'), { full: true })}
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">${confirmText}</button>
        </div>
      </form>`
  });
  bindForm(m, async (fd) => {
    await api(apiPath, { method: 'POST', body: JSON.stringify({ note: fd.get('note') }) });
    toast('操作成功');
    renderAssets();
  });
}

/* 吸底横向滚动条：常驻表格底部，滚轮下滑页面时钉在视口底部
   （吸顶表头模式的表格自带横向滚动条，无需虚拟滚动条，直接跳过） */
function attachHScroll(wrap) {
  if (!wrap) return;
  if (wrap.classList.contains('sticky-edges') || wrap.classList.contains('sticky-head')) return;
  const bar = document.createElement('div');
  bar.className = 'hscrollbar';
  bar.innerHTML = '<div class="hscrollbar-thumb"></div>';
  wrap.parentNode.insertBefore(bar, wrap.nextSibling);
  const thumb = bar.querySelector('.hscrollbar-thumb');
  const update = () => {
    const max = wrap.scrollWidth - wrap.clientWidth;
    if (max <= 0) { bar.style.display = 'none'; return; }
    bar.style.display = '';
    const usable = bar.clientWidth;
    const ratio = wrap.clientWidth / wrap.scrollWidth;
    thumb.style.width = Math.max(40, Math.round(ratio * usable)) + 'px';
    const t = max > 0 ? wrap.scrollLeft / max : 0;
    thumb.style.left = Math.round(t * (usable - thumb.offsetWidth)) + 'px';
  };
  wrap.addEventListener('scroll', update);
  thumb.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startLeft = wrap.scrollLeft;
    const move = (ev) => {
      const max = wrap.scrollWidth - wrap.clientWidth;
      const usable = bar.clientWidth - thumb.offsetWidth;
      const ratio = usable > 0 ? max / usable : 0;
      wrap.scrollLeft = Math.max(0, Math.min(max, startLeft + (ev.clientX - startX) * ratio));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  bar.addEventListener('click', (e) => {
    if (e.target === thumb) return;
    const rect = bar.getBoundingClientRect();
    const max = wrap.scrollWidth - wrap.clientWidth;
    const usable = rect.width - thumb.offsetWidth;
    if (usable <= 0) return;
    const t = (e.clientX - rect.left - thumb.offsetWidth / 2) / usable;
    wrap.scrollLeft = Math.max(0, Math.min(max, t * max));
  });
  bar.addEventListener('wheel', (e) => {
    e.preventDefault();
    wrap.scrollLeft += e.deltaY || e.deltaX;
  }, { passive: false });
  if (window.ResizeObserver) new ResizeObserver(update).observe(wrap);
  requestAnimationFrame(update);
}

/* 长表格：把表格区域高度约束在视口内，配合 CSS 让表头在表格区域内吸顶。
   （旧实现是克隆 thead 到上方容器再用 transform 平移，横向滚动后列宽会累积偏差、
   且表头会溢出到侧边栏；现在改为「表格内部滚动 + 真表头吸顶」，永不与内容错位） */
let stickyTableWrap = null;
let stickyTableBound = false;

function applyStickyTableHeight() {
  const wrap = stickyTableWrap;
  // 顶栏高度实测一次，保证吸顶的工具条紧贴在顶栏下方
  const tb = document.querySelector('.topbar');
  if (tb) document.documentElement.style.setProperty('--topbar-h', tb.offsetHeight + 'px');
  if (!wrap || !document.body.contains(wrap)) return;
  const top = wrap.getBoundingClientRect().top;          // 相对视口的位置
  const h = Math.min(window.innerHeight - 120, window.innerHeight - top - 16);
  wrap.style.maxHeight = Math.round(Math.max(240, h)) + 'px';
}

function fitStickyTable(wrap) {
  if (!wrap) return;
  if (!wrap.classList.contains('sticky-edges') && !wrap.classList.contains('sticky-head')) return;
  stickyTableWrap = wrap;
  applyStickyTableHeight();
  if (!stickyTableBound) {
    stickyTableBound = true;
    window.addEventListener('resize', applyStickyTableHeight);
  }
}

/* ============================================================
 * 物资库存
 * ============================================================ */
async function renderItems() {
  const f = S.filters.items;
  const qs = new URLSearchParams();
  if (f.warehouse) qs.set('warehouse', f.warehouse);
  if (f.category) qs.set('category', f.category);
  if (f.low) qs.set('low', '1');
  if (f.q) qs.set('q', f.q);
  const [list, meta] = await Promise.all([api('/api/items?' + qs.toString()), loadMeta()]);

  const rows = list.length ? list.map((i) => {
    const [lvl, badge] = itemLevel(i);
    const checked = S.selItems.has(i.id) ? 'checked' : '';
    return `<tr>
      ${S.selMode ? `<td class="check-col center"><input type="checkbox" class="row-check" data-id="${i.id}" ${checked}></td>` : ''}
      <td class="name-col"><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.code)}</div></td>
      <td>${esc(i.category)}</td>
      <td class="muted">${esc(i.spec || '—')}</td>
      <td class="center">${esc(i.unit)}</td>
      <td class="num"><b style="font-size:15px">${i.stock}</b></td>
      <td class="num muted">${i.minStock}</td>
      <td class="center"><span class="badge ${badge}">${lvl}</span></td>
      <td>${esc(i.location || '—')}<div class="muted" style="font-size:12px">${esc(effWh(i))}</div></td>
      <td class="center">
        <button class="icon-btn green" title="入库" aria-label="入库" data-act="item-stockin" data-id="${i.id}">${uiIcon('in')}</button>
        <button class="icon-btn primary" title="出库" aria-label="出库" data-act="item-stockout" data-id="${i.id}">${uiIcon('out')}</button>
        <button class="icon-btn amber" title="盘点调整" aria-label="盘点调整" data-act="item-adjust" data-id="${i.id}">${uiIcon('adjust')}</button>
        <button class="icon-btn" title="编辑" aria-label="编辑" data-act="item-edit" data-id="${i.id}">${uiIcon('edit')}</button>
        <button class="icon-btn red" title="删除" aria-label="删除" data-act="item-del" data-id="${i.id}">${uiIcon('trash')}</button>
      </td>
    </tr>`;
  }).join('') : '';

  const allOn = S.selMode && list.length > 0 && list.every((i) => S.selItems.has(i.id));
  const colspan = S.selMode ? 10 : 9;

  $('#content').innerHTML = `
    <div class="toolbar">
      <div class="search-box"><input class="input" id="f-items-q" placeholder="搜索名称 / 编号 / 规格..." value="${esc(f.q)}"></div>
      <select class="select" id="f-items-warehouse">
        <option value="">全部仓库</option>
        ${whList(meta).map((w) => `<option ${f.warehouse === w ? 'selected' : ''}>${esc(w)}</option>`).join('')}
      </select>
      <select class="select" id="f-items-category">
        <option value="">全部分类</option>
        ${meta.itemCategories.map((c) => `<option ${f.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
      </select>
      <select class="select" id="f-items-low">
        <option value="">全部库存</option>
        <option value="1" ${f.low === '1' ? 'selected' : ''}>仅看低库存 / 缺货</option>
      </select>
      <div class="spacer"></div>
      <a class="btn btn-ghost" href="${authUrl('/api/export/items')}">⬇ 导出 CSV</a>
      <button class="btn" data-act="items-import">⬆ 导入</button>
      ${S.selMode
        ? '<button class="btn btn-ghost" data-act="items-sel-clear">✕ 取消多选</button>'
        : `<button class="btn" data-act="items-batch-mode">${uiIcon('settings')} 批量操作</button>`}
      <button class="btn btn-primary" data-act="item-add">＋ 新增物资</button>
    </div>
    ${S.selMode ? '<div id="items-sel-bar" class="sel-bar"></div>' : ''}
    <div class="card">
      <div class="card-body no-pad">
        <div class="table-wrap sticky-edges${S.selMode ? ' sel-mode' : ''}"><table class="table">
          <thead><tr>
            ${S.selMode ? '<th class="check-col center"><input type="checkbox" class="check-all" ' + (allOn ? 'checked' : '') + '></th>' : ''}
            <th class="name-col">物资</th><th>分类</th><th>规格</th><th class="center">单位</th>
            <th class="num">当前库存</th><th class="num">库存下限</th><th class="center">状态</th>
            <th>库位</th><th class="center">操作</th>
          </tr></thead>
          <tbody>${rows || `<tr><td colspan="${colspan}"><div class="empty"><div class="empty-icon">📭</div><div class="empty-text">暂无物资，点击右上角“新增物资”开始建档</div></div></td></tr>`}</tbody>
        </table></div>
      </div>
    </div>`;

  if (S.selMode) updateSelBar();

  bindSearchInput('#f-items-q', (v) => { f.q = v; }, renderItems);
  $('#f-items-warehouse').addEventListener('change', (e) => { f.warehouse = e.target.value; renderItems(); });
  $('#f-items-category').addEventListener('change', (e) => { f.category = e.target.value; renderItems(); });
  $('#f-items-low').addEventListener('change', (e) => { f.low = e.target.value; renderItems(); });
  const iwrap = $('.table-wrap.sticky-edges');
  attachHScroll(iwrap);
  fitStickyTable(iwrap);
}

/* 多选模式下蓝色选择栏：显示已选数量与批量出入库入口 */
function updateSelBar() {
  const bar = $('#items-sel-bar');
  if (!bar) return;
  const n = S.selItems.size;
  bar.innerHTML = `已选 <b>${n}</b> 项物资
    <button class="btn btn-sm btn-green" data-act="items-batch-in" ${n === 0 ? 'disabled' : ''}>${uiIcon('in')} 批量入库</button>
    <button class="btn btn-sm btn-primary" data-act="items-batch-out" ${n === 0 ? 'disabled' : ''}>${uiIcon('out')} 批量出库</button>
    <button class="btn btn-sm btn-ghost" data-act="items-sel-clear">取消选择</button>`;
}

async function openItemForm(item) {
  const meta = await loadMeta();
  const isEdit = !!item;
  const i = item || {};
  const m = openModal({
    title: isEdit ? `编辑物资 · ${i.code}` : '新增物资',
    wide: true,
    body: `
      <form>
        <div class="form-grid">
          ${field('物资名称', textInput('name', i.name, '如：A4 复印纸'), { req: true, full: true })}
          ${field('分类', `<select class="select" name="category">${selOpts(meta.itemCategories, i.category || '办公用品')}</select>`)}
          ${field('仓库', `<select class="select" name="warehouse" data-wh-select>${selOpts(whList(meta), effWh(i))}</select>`)}
          ${field('库位', `<select class="select" name="location" data-loc-select>${selOpts(whLocations(meta, effWh(i)), i.location || whLocations(meta, effWh(i))[0] || '')}</select>`)}
          ${field('规格', textInput('spec', i.spec, '如：500张/包，5包/箱'))}
          ${field('单位', textInput('unit', i.unit || '件', '如：箱 / 盒 / 个 / 瓶'))}
          ${field('库存下限（预警线）', numInput('minStock', i.minStock ?? 0, 'min="0"'))}
          ${isEdit ? '' : field('初始库存', numInput('stock', '', 'min="0"'), { hint: '入库时自动生成一条入库流水' })}
          ${field('供应商', textInput('supplier', i.supplier))}
          ${field('备注', textInput('note', i.note), { full: true })}
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">${isEdit ? '保存修改' : '创建物资'}</button>
        </div>
      </form>`
  });
  const whSel = m.querySelector('[data-wh-select]');
  const locSel = m.querySelector('[data-loc-select]');
  if (whSel && locSel) {
    whSel.addEventListener('change', () => {
      locSel.innerHTML = selOpts(whLocations(meta, whSel.value), whLocations(meta, whSel.value)[0] || '');
    });
  }
  bindForm(m, async (fd) => {
    const payload = {
      name: fd.get('name'), warehouse: fd.get('warehouse') || whList(meta)[0] || '机房仓库', category: fd.get('category'), location: fd.get('location'),
      spec: fd.get('spec'), unit: fd.get('unit'), minStock: Number(fd.get('minStock')) || 0,
      supplier: fd.get('supplier'), note: fd.get('note')
    };
    if (isEdit) {
      await api(`/api/items/${i.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('物资信息已更新');
    } else {
      payload.stock = Number(fd.get('stock')) || 0;
      await api('/api/items', { method: 'POST', body: JSON.stringify(payload) });
      toast('物资已创建');
    }
    renderItems();
  });
}

/* 入库 / 出库（item 为空时弹出物资选择） */
async function openStockModal(mode, item) {
  const meta = await loadMeta();
  if (!item) {
    const list = await api('/api/items');
    if (!list.length) { toast('请先新增物资', 'warn'); location.hash = '#/items'; return; }
    const picker = openModal({
      title: mode === 'in' ? '选择要入库的物资' : '选择要出库的物资',
      body: `
        <form>
          ${field('物资', `<select class="select" name="itemId">${list.map((i) => `<option value="${i.id}">${esc(i.code)} · ${esc(i.name)}（库存 ${i.stock} ${esc(i.unit)}）</option>`).join('')}</select>`)}
          <div class="form-actions">
            <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
            <button type="submit" class="btn btn-primary">下一步</button>
          </div>
        </form>`
    });
    bindForm(picker, async (fd) => {
      picker._close();
      const target = list.find((i) => i.id === fd.get('itemId'));
      openStockModal(mode, target);
    });
    return;
  }
  const isIn = mode === 'in';
  const maxStock = item.stock;
  const requestId = PaymentUI.requestId();
  const m = openModal({
    title: isIn ? `入库 · ${item.name}` : `出库 · ${item.name}`,
    body: `
      <form>
        <div class="form-grid">
          ${stockDateField()}
          ${isIn
            ? ''
            : field('出库类型', `<select class="select" name="outType"><option value="申领" selected>申领（部门/个人申请领用）</option><option value="发放">发放（仓库实际发放）</option></select>`)}
          ${field('数量（' + esc(item.unit) + '）', numInput('qty', '', `min="1" max="${isIn ? '' : maxStock}" step="1"`), { req: true })}
          ${isIn
            ? field('供应商', textInput('supplier', item.supplier || ''))
            : field('领用部门', `<select class="select" name="department">${selOpts(meta.departments, '')}</select>`)}
          ${isIn ? '' : `<div id="holder-wrap">${field('领用人', textInput('holder', '', '选填，如：张三'), { hint: '仅「申领」时填写' })}</div>`}
          ${field('经办人', textInput('operator', S.user || '', '如：赵敏'))}
          ${field('备注', textInput('note', '', '选填'), { full: true })}
        </div>
        <div class="hint" style="margin-top:10px;color:var(--text-3)">当前库存：<b>${item.stock}</b> ${esc(item.unit)}${isIn ? '' : `，本次最多可出库 <b>${maxStock}</b>`}${isIn ? '' : '<br>申领 / 发放都会立即扣减库存，仅作为流水类别区分。'}</div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn ${isIn ? 'btn-green' : 'btn-primary'}">确认${isIn ? '入库' : '出库'}</button>
        </div>
      </form>`
  });
  // 申领才显示「领用人」
  if (!isIn) {
    const typeSel = m.querySelector('select[name="outType"]');
    const holderWrap = m.querySelector('#holder-wrap');
    const syncHolder = () => { if (holderWrap) holderWrap.style.display = typeSel.value === '申领' ? '' : 'none'; };
    typeSel.addEventListener('change', syncHolder);
    syncHolder();
  }
  bindForm(m, async (fd) => {
    const payload = { qty: Number(fd.get('qty')), operator: fd.get('operator'), note: fd.get('note'), businessDate: fd.get('businessDate'), requestId };
    if (isIn) payload.supplier = fd.get('supplier');
    else {
      payload.department = fd.get('department');
      payload.type = fd.get('outType') || '申领';
      payload.holder = payload.type === '申领' ? (fd.get('holder') || '') : '';
    }
    await api(`/api/items/${item.id}/${isIn ? 'stockin' : 'stockout'}`, { method: 'POST', body: JSON.stringify(payload) });
    toast(isIn ? `已入库 ${payload.qty} ${item.unit}` : payload.type === '发放' ? `已发放 ${payload.qty} ${item.unit}` : `已登记申领 ${payload.qty} ${item.unit}`);
    if (S.view === 'items') renderItems();
    else if (S.view === 'map') renderMap();
    else renderDashboard();
  });
}

/* 批量出入库第二步：逐项填数量后统一提交 */
async function openBatchQtyModal(mode, items) {
  const meta = await loadMeta();
  const isIn = mode === 'in';
  const typeLabel = isIn ? '入库' : '出库';
  const requestId = PaymentUI.requestId();
  const m = openModal({
    title: `批量${typeLabel} · ${items.length} 项物资`,
    wide: true,
    body: `
      <form>
        <div class="form-grid">
          ${stockDateField()}
          ${isIn
            ? field('供应商', textInput('supplier', '', '如：晨光文具'), { full: true })
            : `${field('出库类型', `<select class="select" name="outType"><option value="申领" selected>申领（部门/个人申请领用）</option><option value="发放">发放（仓库实际发放）</option></select>`)}
              ${field('领用部门', `<select class="select" name="department">${selOpts(meta.departments, '')}</select>`)}
              <div id="holder-wrap">${field('领用人', textInput('holder', '', '选填，如：张三'), { hint: '仅「申领」时填写' })}</div>`}
          ${field('经办人', textInput('operator', S.user || '', '如：赵敏'))}
          ${field('备注', textInput('note', '', '选填'), { full: true })}
        </div>
        <div class="hint" style="margin:12px 0 6px;color:var(--text-2)">逐项填写本次${typeLabel}数量${isIn ? '' : '（默认 0，需逐项填写要出库的数量）'}，数量留 0 表示该项不操作：</div>
        <div class="batch-lines">
          ${items.map((i) => `
            <div class="batch-line">
              <div class="bl-name"><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.code)} · 当前库存 ${i.stock} ${esc(i.unit)} · ${esc(effWh(i))} / ${esc(i.location || '—')}</div></div>
              <input class="input" type="number" name="qty_${i.id}" min="0" max="${isIn ? '' : i.stock}" step="1" value="${isIn ? '' : 0}">
              <span class="muted" style="font-size:12px;width:32px">${esc(i.unit)}</span>
            </div>`).join('')}
        </div>
        <div class="hint" style="margin-top:10px;color:var(--text-3)">${isIn ? '入库会增加库存，每项物资各记一条入库流水。' : '申领 / 发放都会立即扣减库存，仅作为流水类别区分；每项物资会分别记一条流水。'}</div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">确认批量${typeLabel}（${items.length} 项）</button>
        </div>
      </form>`
  });
  // 批量出库：申领才显示「领用人」
  if (!isIn) {
    const typeSel = m.querySelector('select[name="outType"]');
    const holderWrap = m.querySelector('#holder-wrap');
    const syncHolder = () => { if (holderWrap) holderWrap.style.display = typeSel.value === '申领' ? '' : 'none'; };
    typeSel.addEventListener('change', syncHolder);
    syncHolder();
  }
  bindForm(m, async (fd) => {
    const lines = items
      .map((i) => ({ id: i.id, qty: Math.floor(Number(fd.get('qty_' + i.id))) }))
      .filter((l) => l.qty > 0);
    if (!lines.length) throw new Error(`请至少填写一项${typeLabel}数量`);
    const outType = fd.get('outType') || '申领';
    const payload = isIn
      ? { supplier: fd.get('supplier'), operator: fd.get('operator'), note: fd.get('note'), lines }
      : { type: outType, department: fd.get('department'), holder: outType === '申领' ? (fd.get('holder') || '') : '', operator: fd.get('operator'), note: fd.get('note'), lines };
    payload.businessDate = fd.get('businessDate'); payload.requestId = requestId;
    const r = await api(`/api/items/batch-${isIn ? 'stockin' : 'stockout'}`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    toast(isIn ? `批量入库完成：${r.count} 项物资` : r.type === '发放' ? `批量出库完成：${r.count} 项物资已发放` : `批量出库完成：${r.count} 项物资已登记申领`);
    S.selMode = false;
    S.selItems.clear();
    if (S.view === 'items') renderItems();
    else if (S.view === 'map') renderMap();
    else renderDashboard();
  });
}

/* 批量出入库第一步：多选物资（仪表盘快捷操作 / 无指定物资时的入口） */
async function openBatchPickFlow(mode) {
  const list = await api('/api/items');
  if (!list.length) { toast('请先新增物资', 'warn'); location.hash = '#/items'; return; }
  const isIn = mode === 'in';
  const typeLabel = isIn ? '入库' : '出库';
  const m = openModal({
    title: `批量${typeLabel} · 选择物资`,
    wide: true,
    body: `
      <div class="pick-box">
        <div class="pick-top">
          <input class="input" id="batch-pick-q" placeholder="搜索名称 / 编号 / 规格...">
          <label class="pick-all-label"><input type="checkbox" id="batch-pick-all"> 全选</label>
        </div>
        <div class="pick-list">
          ${list.map((i) => `
            <label class="pick-item" data-name="${esc((i.name + ' ' + i.code + ' ' + (i.spec || '')).toLowerCase())}">
              <input type="checkbox" class="pick-check" data-id="${i.id}">
              <span class="pick-text"><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.code)} · 库存 ${i.stock} ${esc(i.unit)} · ${esc(effWh(i))} / ${esc(i.location || '—')}</div></span>
            </label>`).join('')}
        </div>
      </div>`,
    foot: `
      <span style="margin-right:auto;font-size:13px;color:var(--text-2)">已选 <b id="batch-pick-count" style="color:var(--primary)">0</b> 项</span>
      <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
      <button type="button" class="btn btn-primary" data-act="batch-pick-next">下一步</button>`
  });
  const updateCount = () => {
    const n = m.querySelectorAll('.pick-check:checked').length;
    const el = m.querySelector('#batch-pick-count');
    if (el) el.textContent = n;
  };
  m.querySelectorAll('.pick-check').forEach((cb) => cb.addEventListener('change', updateCount));
  const all = m.querySelector('#batch-pick-all');
  if (all) all.addEventListener('change', () => {
    const on = all.checked;
    m.querySelectorAll('.pick-check').forEach((cb) => { cb.checked = on; });
    updateCount();
  });
  const q = m.querySelector('#batch-pick-q');
  if (q) q.addEventListener('input', debounce(() => {
    const kw = q.value.trim().toLowerCase();
    m.querySelectorAll('.pick-item').forEach((el) => {
      el.style.display = !kw || el.dataset.name.includes(kw) ? '' : 'none';
    });
  }, 150));
  m.querySelector('[data-act="batch-pick-next"]').addEventListener('click', () => {
    const ids = new Set(Array.from(m.querySelectorAll('.pick-check:checked')).map((cb) => cb.dataset.id));
    if (!ids.size) { toast('请至少勾选一项物资', 'warn'); return; }
    m._close();
    openBatchQtyModal(mode, list.filter((i) => ids.has(i.id)));
  });
}

/* ============================================================
 * 伴手礼出库（郭版 / 标版套装）
 * ============================================================ */
/* 套装配方（物料按名称匹配，需先在物资库存建档） */
const GIFT_PACKS = {
  '郭版': [
    { name: '原味咖啡液', qty: 2 },
    { name: '挂耳咖啡', qty: 1 },
    { name: '随行杯', qty: 1 },
    { name: '黄金贴', qty: 1 },
    { name: '编织袋', qty: 1 }
  ],
  '标版': [
    { name: '微甜咖啡液', qty: 1 },
    { name: '挂耳咖啡', qty: 1 },
    { name: '随行杯', qty: 1 },
    { name: '吨吨桶', qty: 1 },
    { name: '编织袋', qty: 1 }
  ]
};

/* 伴手礼出库：选版型 + 份数，按配方批量出库（发放） */
async function openGiftModal() {
  const meta = await loadMeta();
  const items = await api('/api/items');
  const findItem = (name) => items.find((i) => i.name === name);
  const missing = [...new Set(Object.values(GIFT_PACKS).flat().map((c) => c.name))].filter((n) => !findItem(n));
  if (missing.length) { toast('缺少物料：' + missing.join('、') + '，请先在物资库存建档', 'warn'); return; }
  const versions = Object.keys(GIFT_PACKS);
  const requestId = PaymentUI.requestId();
  const m = openModal({
    title: '🎁 伴手礼出库',
    wide: true,
    body: `
      <form>
        <label style="font-size:13px;color:var(--text-2);font-weight:600">选择版型</label>
        <div class="gift-versions">
          ${versions.map((v) => `
            <label class="gift-version ${v === '郭版' ? 'active' : ''}">
              <input type="radio" name="giftVersion" value="${esc(v)}" ${v === '郭版' ? 'checked' : ''}>
              <div class="gv-title">${esc(v)}</div>
              <div class="gv-items">${GIFT_PACKS[v].map((c) => `<div>· ${esc(c.name)} ×${c.qty}</div>`).join('')}</div>
            </label>`).join('')}
        </div>
        <div class="form-grid" style="margin-top:12px">
          ${stockDateField()}
          ${field('份数', numInput('qty', '1', 'min="1" step="1"'), { hint: '几份就按配方成倍扣减' })}
          ${field('领用部门', `<select class="select" name="department">${selOpts(meta.departments, '')}</select>`)}
          ${field('经办人', textInput('operator', S.user || '', '如：赵敏'))}
          ${field('备注', textInput('note', '', '选填，如：访客伴手礼'), { full: true })}
        </div>
        <div id="gift-check" style="margin-top:12px"></div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">确认伴手礼出库</button>
        </div>
      </form>`
  });
  const qtyEl = m.querySelector('input[name="qty"]');
  const checkEl = m.querySelector('#gift-check');
  const updateCheck = () => {
    const version = m.querySelector('input[name="giftVersion"]:checked').value;
    const n = Math.max(1, Math.floor(Number(qtyEl.value) || 1));
    const lines = GIFT_PACKS[version].map((c) => ({ item: findItem(c.name), qty: c.qty * n }));
    const short = lines.filter((l) => l.item.stock < l.qty);
    const total = lines.reduce((s, l) => s + l.qty, 0);
    checkEl.innerHTML = `<div style="font-size:13px;line-height:1.9;background:var(--primary-light);border:1px solid var(--border);border-radius:8px;padding:8px 12px">
      将出库（${esc(version)} ×${n} 份）：${lines.map((l) => esc(l.item.name) + '×' + l.qty).join('、')}（共 ${total} 项）
      ${short.length
        ? `<div style="color:var(--red)">⚠️ 库存不足：${short.map((l) => `${esc(l.item.name)} 需要 ${l.qty}，现有 ${l.item.stock}`).join('；')}</div>`
        : `<div style="color:var(--green)">✓ 库存充足，可出库</div>`}
    </div>`;
  };
  m.querySelectorAll('input[name="giftVersion"]').forEach((r) => r.addEventListener('change', () => {
    m.querySelectorAll('.gift-version').forEach((el) => el.classList.toggle('active', el.querySelector('input').checked));
    updateCheck();
  }));
  qtyEl.addEventListener('input', updateCheck);
  bindForm(m, async (fd) => {
    const version = fd.get('giftVersion');
    const n = Math.max(1, Math.floor(Number(fd.get('qty')) || 1));
    const lines = GIFT_PACKS[version].map((c) => ({ id: findItem(c.name).id, qty: c.qty * n }));
    const short = lines.filter((l) => {
      const it = items.find((x) => x.id === l.id);
      return it && it.stock < l.qty;
    });
    if (short.length) throw new Error('库存不足：' + short.map((l) => {
      const it = items.find((x) => x.id === l.id);
      return `${it.name} 需要 ${l.qty}，现有 ${it.stock}`;
    }).join('；'));
    const userNote = String(fd.get('note') || '').trim();
    const note = ['伴手礼出库（' + version + '）×' + n + '份', userNote].filter(Boolean).join(' · ');
    const r = await api('/api/items/batch-stockout', {
      method: 'POST',
      body: JSON.stringify({ type: '发放', department: fd.get('department'), operator: fd.get('operator'), note, lines, businessDate: fd.get('businessDate'), requestId })
    });
    toast(`伴手礼出库完成：${version} ×${n} 份（${r.count} 项物料已发放）`);
    renderDashboard();
  });
  updateCheck();
}

/* ============================================================
 * 入职一键配备 / 离职一键归还
 * ============================================================ */
const OB = { step: 1, person: '', empNo: '', department: '', assets: new Set(), cards: [], supplies: new Map(), note: '' };

async function openOnboardWizard() {
  if (OB.step === 1) openOnboardStep1();
  else if (OB.step === 2) await openOnboardStep2();
  else await openOnboardStep3();
}

/* 入职 · 第 1 步：人员信息 */
async function openOnboardStep1() {
  const meta = await loadMeta();
  const m = openModal({
    title: '入职一键配备 · 第 1 步：人员信息',
    body: `
      <form>
        <div class="form-grid">
          ${field('姓名', textInput('person', OB.person, '如：张三'), { req: true })}
          ${field('工号', textInput('empNo', OB.empNo, '如：E2026001'))}
          ${field('部门', `<select class="select" name="department">${selOpts(meta.departments, OB.department)}</select>`)}
          ${field('经办人', textInput('operator', S.user || '', '如：赵敏'))}
        </div>
        <div class="hint" style="margin-top:8px;color:var(--text-3)">第 1/3 步：先填人员信息，下一步选择固定资产和门禁卡。</div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">下一步：选资产和门禁卡 →</button>
        </div>
      </form>`
  });
  bindForm(m, (fd) => {
    OB.person = String(fd.get('person') || '').trim();
    if (!OB.person) throw new Error('请填写入职人员姓名');
    OB.empNo = String(fd.get('empNo') || '').trim();
    OB.department = fd.get('department') || '';
    OB.step = 2;
    openOnboardWizard();
  });
}

/* 入职 · 第 2 步：固定资产多选 + 门禁卡新增 */
async function openOnboardStep2() {
  const assets = await api('/api/assets');
  const aList = assets.filter((a) => ['在库', '闲置'].includes(a.status));
  const m = openModal({
    title: `入职一键配备 · 第 2 步（${OB.person}）`,
    wide: true,
    body: `
      <div class="onboard-sec">
        <div class="onboard-sec-title">💻 固定资产（在库 / 闲置，共 ${aList.length} 件）<span class="onboard-sec-count" id="ob-a-count">已选 0</span></div>
        <div class="pick-top" style="margin-bottom:6px"><input class="input" id="ob-a-q" placeholder="搜索资产..."></div>
        <div class="pick-list" style="max-height:24vh">${aList.map((a) => `
          <label class="pick-item" data-pick-list="a" data-name="${esc((a.code + ' ' + a.name + ' ' + (a.model || '') + ' ' + (a.serialNo || '') + ' ' + a.category).toLowerCase())}">
            <input type="checkbox" class="pick-check" data-id="${a.id}" ${OB.assets.has(a.id) ? 'checked' : ''}>
            <span class="pick-text"><b>${esc(a.name)}</b><div class="muted" style="font-size:12px">${esc(a.code)} · ${esc(a.category)} · ${esc(a.model || '—')} · ${esc(a.location || '')}</div></span>
          </label>`).join('')}</div>
      </div>
      <div class="onboard-sec">
        <div class="onboard-sec-title">💳 新增门禁卡（为 ${esc(OB.person)} 新建）<span class="onboard-sec-count" id="ob-c-count">已加 0 张</span></div>
        <div class="chip-add" style="display:flex;gap:8px;margin-bottom:8px">
          <input class="input" id="ob-card-input" placeholder="输入门禁卡卡号，回车或点“添加”">
          <button type="button" class="btn" data-act="ob-card-add">＋ 添加</button>
        </div>
        <div class="chip-box" id="ob-card-chips"></div>
        <div class="hint" style="margin-top:6px;color:var(--text-3)">入职是新增卡：输入卡号后自动为 ${esc(OB.person)} 新建卡，默认状态「在库」（卡片到岗发放时再到门禁卡模块办理领取），可添加多张（已存在于系统的卡号会被拦截）。</div>
      </div>`,
    foot: `
      <span style="margin-right:auto;font-size:13px;color:var(--text-2)">第 2/3 步</span>
      <button type="button" class="btn btn-ghost" data-act="ob-back">← 上一步</button>
      <button type="button" class="btn btn-primary" data-act="ob-next2">下一步：办公用品 →</button>`
  });
  const updCounts = () => {
    const ac = m.querySelectorAll('.pick-item[data-pick-list="a"] .pick-check:checked').length;
    m.querySelector('#ob-a-count').textContent = '已选 ' + ac;
    m.querySelector('#ob-c-count').textContent = '已加 ' + OB.cards.length + ' 张';
  };
  m.querySelectorAll('.pick-check').forEach((cb) => cb.addEventListener('change', updCounts));
  m.querySelector('#ob-a-q').addEventListener('input', debounce(() => {
    const kw = m.querySelector('#ob-a-q').value.trim().toLowerCase();
    m.querySelectorAll('.pick-item[data-pick-list="a"]').forEach((el) => {
      el.style.display = !kw || el.dataset.name.includes(kw) ? '' : 'none';
    });
  }, 150));
  // 新增门禁卡：卡号 chips
  const cardInput = m.querySelector('#ob-card-input');
  const chipsBox = m.querySelector('#ob-card-chips');
  const renderChips = () => {
    chipsBox.innerHTML = OB.cards.map((v, idx) => `<span class="chip">${esc(v)}<button type="button" class="chip-x" data-idx="${idx}">✕</button></span>`).join('');
    chipsBox.querySelectorAll('.chip-x').forEach((btn) => btn.addEventListener('click', () => {
      OB.cards.splice(Number(btn.dataset.idx), 1);
      renderChips();
    }));
    updCounts();
  };
  const addCard = () => {
    const v = cardInput.value.trim();
    if (!v) { toast('请输入卡号', 'warn'); return; }
    if (OB.cards.includes(v)) { toast('该卡号已添加', 'warn'); return; }
    OB.cards.push(v);
    cardInput.value = '';
    renderChips();
    cardInput.focus();
  };
  m.querySelector('[data-act="ob-card-add"]').addEventListener('click', addCard);
  cardInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCard(); } });
  renderChips();
  m.querySelector('[data-act="ob-back"]').addEventListener('click', () => { OB.step = 1; m._close(); openOnboardWizard(); });
  m.querySelector('[data-act="ob-next2"]').addEventListener('click', () => {
    OB.assets = new Set(Array.from(m.querySelectorAll('.pick-item[data-pick-list="a"] .pick-check:checked')).map((cb) => cb.dataset.id));
    m._close();
    OB.step = 3;
    openOnboardWizard();
  });
}

/* 入职 · 第 3 步：办公用品 + 备注 + 提交 */
async function openOnboardStep3() {
  const items = await api('/api/items');
  const m = openModal({
    title: `入职一键配备 · 第 3 步：办公用品（${OB.person}）`,
    wide: true,
    body: `
      <div class="onboard-sec">
        <div class="onboard-sec-title">📦 办公用品（勾选并填数量）<span class="onboard-sec-count" id="ob-s-count">已选 0</span></div>
        <div class="pick-top" style="margin-bottom:6px"><input class="input" id="ob-s-q" placeholder="搜索物资..."></div>
        <div class="pick-list" style="max-height:26vh">
          ${items.map((i) => `
            <div class="pick-item supply-row" data-name="${esc((i.name + ' ' + i.code + ' ' + (i.spec || '')).toLowerCase())}">
              <input type="checkbox" class="pick-check" data-id="${i.id}" ${OB.supplies.has(i.id) ? 'checked' : ''}>
              <span class="pick-text"><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.code)} · 库存 ${i.stock} ${esc(i.unit)} · ${esc(effWh(i))}</div></span>
              <input class="input" type="number" min="0" max="${i.stock}" step="1" value="${OB.supplies.get(i.id) || 0}" data-id="${i.id}" style="width:80px;flex-shrink:0">
              <span class="muted" style="font-size:12px;width:28px;flex-shrink:0">${esc(i.unit)}</span>
            </div>`).join('')}
        </div>
      </div>
      <div class="form-grid" style="margin-top:12px">
        ${stockDateField()}
        ${field('备注', textInput('note', OB.note, '选填，如：入职配备'), { full: true })}
      </div>
      <div class="hint" style="margin-top:8px;color:var(--text-3)">第 3/3 步：办公用品按部门发放（记「发放」流水，不记到个人）。提交后一次性完成：资产领用 + 用品出库 + 门禁卡发放。</div>`,
    foot: `
      <span style="margin-right:auto;font-size:13px;color:var(--text-2)">第 3/3 步</span>
      <button type="button" class="btn btn-ghost" data-act="ob-back2">← 上一步</button>
      <button type="button" class="btn btn-primary" data-act="ob-submit">✅ 完成入职配备</button>`
  });
  const updCount = () => {
    const n = m.querySelectorAll('.supply-row .pick-check:checked').length;
    m.querySelector('#ob-s-count').textContent = '已选 ' + n;
  };
  m.querySelectorAll('.supply-row .pick-check').forEach((cb) => cb.addEventListener('change', () => {
    if (!cb.checked) {
      const q = m.querySelector(`.supply-row input[data-id="${cb.dataset.id}"]`);
      if (q) q.value = 0;
      OB.supplies.delete(cb.dataset.id);
    }
    updCount();
  }));
  m.querySelectorAll('.supply-row input[type="number"]').forEach((q) => q.addEventListener('input', () => {
    const v = Math.floor(Number(q.value));
    if (v > 0) {
      OB.supplies.set(q.dataset.id, v);
      const cb = m.querySelector(`.supply-row .pick-check[data-id="${q.dataset.id}"]`);
      if (cb) cb.checked = true;
    } else OB.supplies.delete(q.dataset.id);
    updCount();
  }));
  m.querySelector('#ob-s-q').addEventListener('input', debounce(() => {
    const kw = m.querySelector('#ob-s-q').value.trim().toLowerCase();
    m.querySelectorAll('.supply-row').forEach((el) => {
      el.style.display = !kw || el.dataset.name.includes(kw) ? '' : 'none';
    });
  }, 150));
  m.querySelector('[data-act="ob-back2"]').addEventListener('click', () => { OB.step = 2; m._close(); openOnboardWizard(); });
  m.querySelector('[data-act="ob-submit"]').addEventListener('click', async () => {
    const btn = m.querySelector('[data-act="ob-submit"]');
    btn.disabled = true;
    try {
      OB.note = m.querySelector('input[name="note"]').value;
      const supplies = [];
      m.querySelectorAll('.supply-row').forEach((row) => {
        const cb = row.querySelector('.pick-check');
        const q = row.querySelector('input[type="number"]');
        const qty = Math.floor(Number(q.value));
        if (qty > 0) { supplies.push({ id: cb.dataset.id, qty }); OB.supplies.set(cb.dataset.id, qty); }
        else OB.supplies.delete(cb.dataset.id);
      });
      const payload = {
        person: OB.person, empNo: OB.empNo, department: OB.department, note: OB.note, operator: S.user, businessDate: m.querySelector('[name="businessDate"]').value,
        assets: Array.from(OB.assets), cards: OB.cards.slice(), supplies
      };
      if (!payload.assets.length && !payload.cards.length && !supplies.length) throw new Error('请至少选择一项：固定资产 / 办公用品 / 门禁卡');
      const r = await api('/api/onboard', { method: 'POST', body: JSON.stringify(payload) });
      toast(`入职配备完成：${OB.person} 固定资产 ${r.assets} 件、办公用品 ${r.supplies} 项、门禁卡 ${r.cards} 张`);
      m._close();
      OB.step = 1; OB.person = ''; OB.empNo = ''; OB.department = ''; OB.assets = new Set(); OB.cards = []; OB.supplies = new Map(); OB.note = '';
      if (S.view === 'dashboard') renderDashboard(); else router();
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
    }
  });
  updCount();
}

/* 离职一键归还 */
async function openOffboardModal() {
  const [assets, cards] = await Promise.all([api('/api/assets'), api('/api/cards')]);
  const names = new Set();
  assets.filter((a) => a.status === '已领用' && a.custodian).forEach((a) => names.add(a.custodian));
  cards.filter((c) => c.status === '已领取' && c.name).forEach((c) => names.add(c.name));
  const persons = Array.from(names).sort((a, b) => a.localeCompare(b, 'zh'));
  if (!persons.length) { toast('当前没有已领用资产 / 已领取门禁卡，无需归还', 'warn'); return; }
  // 姓名 → 工号（取门禁卡上的工号，方便搜索）
  const personInfo = {};
  cards.forEach((c) => { if (c.name) { personInfo[c.name] = personInfo[c.name] || {}; if (c.empNo && !personInfo[c.name].empNo) personInfo[c.name].empNo = c.empNo; } });
  const m = openModal({
    title: '离职一键归还',
    wide: true,
    body: `
      <form>
        <div class="form-grid">
          ${field('经办人', textInput('operator', S.user || '', '如：赵敏'))}
          ${field('备注', textInput('note', '', '选填，如：合同到期离职'), { full: true })}
        </div>
        <div style="margin-top:12px">
          <div class="muted" style="font-size:12.5px;margin-bottom:6px">① 搜索并选择离职人员（共 ${persons.length} 人，可搜姓名 / 工号）：</div>
          <input class="input" id="off-search" placeholder="输入姓名或工号搜索..." autocomplete="off">
          <div class="pick-list off-person-list" id="off-person-list" style="max-height:22vh;margin-top:6px"></div>
          <input type="hidden" name="person" id="off-person">
        </div>
        <div id="off-summary" style="margin-top:12px"></div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">确认离职归还</button>
        </div>
      </form>`
  });
  const listEl = m.querySelector('#off-person-list');
  const renderList = (filter) => {
    const kw = (filter || '').trim().toLowerCase();
    listEl.innerHTML = persons
      .filter((p) => !kw || p.toLowerCase().includes(kw) || (personInfo[p] && personInfo[p].empNo || '').toLowerCase().includes(kw))
      .map((p) => `
        <div class="pick-item off-person-item" data-person="${esc(p)}" data-name="${esc((p + ' ' + ((personInfo[p] && personInfo[p].empNo) || '')).toLowerCase())}">
          <span class="pick-text"><b>${esc(p)}</b>${personInfo[p] && personInfo[p].empNo ? `<div class="muted" style="font-size:12px">${esc(personInfo[p].empNo)}</div>` : ''}</span>
        </div>`)
      .join('') || `<div class="empty" style="padding:16px"><div class="empty-text">未找到匹配人员</div></div>`;
  };
  const selectPerson = (name) => {
    listEl.querySelectorAll('.off-person-item').forEach((el) => el.classList.toggle('selected', el.dataset.person === name));
    m.querySelector('#off-person').value = name;
    renderSummary(name);
  };
  listEl.addEventListener('click', (e) => {
    const item = e.target.closest('.off-person-item');
    if (item) selectPerson(item.dataset.person);
  });
  const search = m.querySelector('#off-search');
  search.addEventListener('input', debounce(() => {
    renderList(search.value);
    // 选中态跟随（已选人员在过滤后仍保持高亮）
    const cur = m.querySelector('#off-person').value;
    if (cur) listEl.querySelectorAll('.off-person-item').forEach((el) => el.classList.toggle('selected', el.dataset.person === cur));
  }, 120));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { // 回车选中列表第一项
      e.preventDefault();
      const first = listEl.querySelector('.off-person-item');
      if (first) selectPerson(first.dataset.person);
    }
  });
  const renderSummary = (name) => {
    const aLive = assets.filter((a) => a.custodian === name && a.status === '已领用');
    const aOther = assets.filter((a) => a.custodian === name && a.status !== '已领用');
    const cList = cards.filter((c) => c.name === name && c.status === '已领取');
    const lines = [`<div style="font-weight:700;color:var(--text)">已选：${esc(name)}</div>`];
    lines.push(aLive.length
      ? `<div>💻 固定资产 <b>${aLive.length}</b> 件将归还：${aLive.map((a) => esc(a.code + ' ' + a.name)).join('、')}</div>`
      : `<div class="muted">💻 无已领用固定资产</div>`);
    if (aOther.length) lines.push(`<div style="color:var(--amber)">⚠️ 另有 ${aOther.length} 件非在库资产不处理（${aOther.map((a) => esc(a.code + ' ' + a.name + '【' + a.status + '】')).join('、')}）</div>`);
    lines.push(cList.length
      ? `<div>💳 门禁卡 <b>${cList.length}</b> 张将归还并标记离职：${cList.map((c) => esc(c.cardNo || c.code)).join('、')}</div>`
      : `<div class="muted">💳 无已领取门禁卡</div>`);
    m.querySelector('#off-summary').innerHTML = `<div style="display:flex;flex-direction:column;gap:6px;font-size:13px;line-height:1.7;background:var(--primary-light);border:1px solid var(--border);border-radius:8px;padding:10px 14px">${lines.join('')}</div>`;
  };
  renderList('');
  bindForm(m, async (fd) => {
    const person = fd.get('person');
    if (!person) throw new Error('请先选择离职人员');
    const r = await api('/api/offboard', {
      method: 'POST',
      body: JSON.stringify({ person, operator: fd.get('operator'), note: fd.get('note') })
    });
    let msg = `离职归还完成：资产 ${r.assets} 件、门禁卡 ${r.cards} 张`;
    if (r.skipped && r.skipped.length) msg += `（跳过 ${r.skipped.length} 件非在库资产）`;
    toast(msg);
    renderDashboard();
  });
}

/* 导入成功后刷新对应列表（键与视图名一致） */
const openImportRefresh = { assets: renderAssets, items: renderItems, contracts: renderContracts };

/* 导入（固定资产 / 物资 / 合同台账） */
function openImportModal(kind) {
  const isAsset = kind === 'assets';
  const isContract = kind === 'contracts';
  const hint = isContract
    ? '• 必填列：合同名称；其余可留空<br>• 合同编号留空会自动按 NWA 顺序编号；编号已存在的行默认跳过<br>• 表格前面可以有标题行 / 说明行，会自动识别表头；日期支持 2026-01-01 / 20260101 / Excel 日期格式<br>• 甲乙方填「上海力醒」会自动记为「上海力醒科技有限公司」；导入为追加，不会清空现有数据'
    : (isAsset
      ? '• 必填列：名称；状态填 在库/已领用/维修中/闲置/盘亏/已报废（留空=在库）<br>• 分类留空会自动识别；已领用的资产请填领用人<br>• 编号留空自动生成；导入为追加，不会清空现有数据'
      : '• 必填列：名称；仓库填 机房仓库 / 行政仓库（留空=默认仓库）<br>• 库存可为小数；同名物资会跳过（避免重复）<br>• 导入为追加，不会清空现有数据，有库存会自动记入库流水');
  const m = openModal({
    title: isContract ? '⬆ 导入合同台账' : (isAsset ? '⬆ 导入固定资产' : '⬆ 导入物资'),
    wide: true,
    body: `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="${authUrl('/api/import/template/' + kind)}">⬇ 下载导入模板（Excel）</a>
          <span class="muted" style="font-size:12.5px">按模板格式填写后上传；也支持 CSV（UTF-8 / GBK）</span>
        </div>
        <div>
          <div class="muted" style="font-size:12.5px;margin-bottom:6px">选择文件（.xlsx 或 .csv）：</div>
          <input class="input" type="file" id="imp-file" accept=".xlsx,.csv" style="padding:8px">
        </div>
        ${isContract ? `<label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text-2);cursor:pointer">
          <input type="checkbox" id="imp-update"> 合同编号已存在的行，用本次表格内容覆盖更新（默认跳过）
        </label>` : ''}
        <div class="hint" style="color:var(--text-3);line-height:1.9">
          ${hint}
        </div>
        <div id="imp-result"></div>
      </div>`,
    foot: `
      <button type="button" class="btn btn-ghost" data-act="modal-close">关闭</button>
      <button type="button" class="btn btn-primary" data-act="imp-submit">开始导入</button>`
  });
  m.querySelector('[data-act="imp-submit"]').addEventListener('click', async () => {
    const f = m.querySelector('#imp-file').files && m.querySelector('#imp-file').files[0];
    if (!f) { toast('请先选择文件', 'warn'); return; }
    const btn = m.querySelector('[data-act="imp-submit"]');
    btn.disabled = true;
    btn.textContent = '导入中...';
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      let bin = '';
      const CH = 0x8000;
      for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
      const updBox = m.querySelector('#imp-update');
      const r = await api(`/api/import/${kind}`, {
        method: 'POST',
        body: JSON.stringify({ name: f.name, data: btoa(bin), operator: S.user, update: !!(updBox && updBox.checked) })
      });
      const updTxt = r.updated ? `，更新 ${r.updated} 条` : '';
      const okCount = (r.imported || 0) + (r.updated || 0);
      m.querySelector('#imp-result').innerHTML = `<div style="font-size:13px;line-height:1.9">
        <div style="color:${okCount ? 'var(--green)' : 'var(--amber)'};font-weight:700">${okCount ? '✅ 导入完成' : '⚠️ 没有可导入的数据'}：新增 ${r.imported || 0} 条${updTxt}</div>
        ${r.skipped ? `<div style="color:var(--amber)">跳过 ${r.skipped} 行：</div>
          <div style="max-height:160px;overflow:auto;background:var(--input-bg);border:1px solid var(--border);border-radius:6px;padding:6px 10px;font-size:12px">${r.errors.map((e) => '• ' + esc(e)).join('<br>')}</div>` : ''}
        <div class="muted">列表已自动刷新，点「关闭」结束。</div></div>`;
      btn.remove();
      if (S.view === kind) openImportRefresh[kind]();
      else router();
      toast(`导入完成：新增 ${r.imported || 0} 条${updTxt}`);
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
      btn.textContent = '开始导入';
    }
  });
}

function openAdjustModal(item) {
  const m = openModal({
    title: `盘点调整 · ${item.name}`,
    body: `
      <form>
        <div class="form-grid">
          ${field('实盘数量（' + esc(item.unit) + '）', numInput('stock', item.stock, 'min="0" step="1"'), { req: true })}
          ${field('调整原因', textInput('reason', '', '如：盘点差异 / 损耗报损'), { full: true })}
        </div>
        <div class="hint" style="margin-top:10px;color:var(--text-3)">账存数量：<b>${item.stock}</b> ${esc(item.unit)}，保存后将自动生成“盘点调整”流水。</div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">保存盘点结果</button>
        </div>
      </form>`
  });
  bindForm(m, async (fd) => {
    await api(`/api/items/${item.id}/adjust`, { method: 'POST', body: JSON.stringify({ stock: Number(fd.get('stock')), reason: fd.get('reason') }) });
    toast('盘点调整已保存');
    renderItems();
  });
}

/* ============================================================
 * 仓库分布图（俯视图）
 * ============================================================ */
/* 默认分区布局（SVG viewBox 0 0 1000 640 内坐标） */
const MAP_ZONES = [
  { name: '设备区',     x: 40,  y: 70,  w: 260, h: 200, icon: '💻' },
  { name: '物料区',     x: 330, y: 70,  w: 340, h: 200, icon: '📦' },
  { name: '咖啡区',     x: 700, y: 70,  w: 260, h: 200, icon: '☕' },
  { name: '保洁用品区', x: 40,  y: 300, w: 260, h: 160, icon: '🧹' },
  { name: '酒类区',     x: 330, y: 300, w: 165, h: 160, icon: '🍷' },
  { name: '办公室',     x: 525, y: 300, w: 145, h: 160, icon: '🏢' },
  { name: '其他',       x: 700, y: 300, w: 260, h: 160, icon: '📎' },
  { name: '收发区',     x: 40,  y: 490, w: 360, h: 120, icon: '🚪' },
  { name: '发货暂存区', x: 430, y: 490, w: 530, h: 120, icon: '📤' }
];

function groupByLocation(arr) {
  return arr.reduce((m, o) => {
    const loc = o.location || '其他';
    (m[loc] = m[loc] || []).push(o);
    return m;
  }, {});
}

/* 为新增库位自动寻找一个不与现有分区重叠的空位 */
function findFreeSpot(zones) {
  const slots = [];
  for (let y = 60; y <= 500; y += 110) {
    for (let x = 30; x <= 780; x += 170) {
      slots.push({ x, y, w: 150, h: 90 });
    }
  }
  const over = (a, b) => a.x < b.x + b.w + 12 && a.x + a.w + 12 > b.x && a.y < b.y + b.h + 12 && a.y + a.h + 12 > b.y;
  const s = slots.find((sl) => !zones.some((z) => over(sl, z)));
  return s || { x: 40 + (zones.length % 6) * 30, y: 540, w: 150, h: 90 };
}

function zoneCls(st) {
  if (st.outCount > 0) return 'zone-out';
  if (st.lowCount > 0) return 'zone-low';
  if (st.itemKinds > 0 || st.assetCount > 0) return 'zone-ok';
  return 'zone-empty';
}

async function renderMap() {
  const [items, assets, savedLayout, meta] = await Promise.all([api('/api/items'), api('/api/assets'), api('/api/map-layout'), loadMeta()]);
  const wh = activeWh(meta);
  const itemMap = groupByLocation(items.filter((i) => effWh(i) === wh));
  const assetMap = groupByLocation(assets.filter((a) => effWh(a) === wh));
  const stats = {};
  const touch = (loc) => (stats[loc] = stats[loc] || { itemKinds: 0, totalStock: 0, lowCount: 0, outCount: 0, assetCount: 0 });
  Object.keys(itemMap).forEach((loc) => {
    const st = touch(loc);
    const list = itemMap[loc];
    st.itemKinds = list.length;
    st.totalStock = list.reduce((s, i) => s + Number(i.stock || 0), 0);
    st.lowCount = list.filter((i) => i.stock > 0 && i.stock <= i.minStock).length;
    st.outCount = list.filter((i) => i.stock <= 0).length;
  });
  Object.keys(assetMap).forEach((loc) => { touch(loc).assetCount = assetMap[loc].length; });

  // 分区以该仓库在「基础设置 → 仓库与库位管理」中的库位为准；绘制顺序按已保存布局数组顺序（决定上下层），新库位追加末尾
  const whLocs = whLocations(meta, wh);
  const saved = savedLayout[wh] || [];
  const savedNames = saved.map((z) => z.name);
  const orderedNames = [...savedNames.filter((n) => whLocs.includes(n)), ...whLocs.filter((n) => !savedNames.includes(n))];
  const assigned = [];
  const zones = orderedNames.map((name) => {
    const l = saved.find((z) => z.name === name);
    const d = MAP_ZONES.find((z) => z.name === name);
    let pos;
    if (l) pos = { x: l.x, y: l.y, w: l.w, h: l.h };
    else if (d) pos = { x: d.x, y: d.y, w: d.w, h: d.h };
    else pos = findFreeSpot(assigned);
    const zone = { name, icon: d ? d.icon : '📦', x: pos.x, y: pos.y, w: pos.w, h: pos.h };
    assigned.push(zone);
    return zone;
  });

  const editing = !!S.mapEditing;
  mapState = { layout: zones.map(({ name, x, y, w, h }) => ({ name, x, y, w, h })), editing, groups: {} };

  const zonesSvg = zones.map((z) => {
    const st = stats[z.name] || { itemKinds: 0, totalStock: 0, lowCount: 0, outCount: 0, assetCount: 0 };
    const cls = zoneCls(st);
    const cx = z.x + z.w / 2;
    const warn = st.outCount > 0 ? `⚠ 缺货 ${st.outCount} 种` : st.lowCount > 0 ? `⚠ 偏低 ${st.lowCount} 种` : '';
    return `
      <g class="map-zone" ${editing ? '' : 'data-act="zone-open"'} data-zone="${esc(z.name)}">
        <rect class="zone-rect ${cls}" x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="10"/>
        <text x="${cx}" y="${z.y + 32}" text-anchor="middle" class="zone-name">${z.icon} ${esc(z.name)}</text>
        <text x="${cx}" y="${z.y + 58}" text-anchor="middle" class="zone-stat">物资 ${st.itemKinds} 种 · 库存 ${st.totalStock}</text>
        ${st.outCount || st.lowCount ? `<text x="${cx}" y="${z.y + 82}" text-anchor="middle" class="zone-warn">${warn}</text>` : ''}
        ${st.assetCount ? `<text x="${cx}" y="${z.y + 82}" text-anchor="middle" class="zone-asset">设备 ${st.assetCount} 台</text>` : ''}
        ${editing ? `
        <g class="zone-arrow" data-arrow="up" data-act="zone-up" data-zone="${esc(z.name)}" transform="translate(${z.x + 6},${z.y + 6})">
          <rect width="20" height="15" rx="3"/><text x="10" y="12" text-anchor="middle">▲</text>
        </g>
        <g class="zone-arrow" data-arrow="down" data-act="zone-down" data-zone="${esc(z.name)}" transform="translate(${z.x + 30},${z.y + 6})">
          <rect width="20" height="15" rx="3"/><text x="10" y="12" text-anchor="middle">▼</text>
        </g>
        <rect class="zone-handle" x="${z.x + z.w - 12}" y="${z.y + z.h - 12}" width="12" height="12" rx="3"/>` : ''}
      </g>`;
  }).join('');

  const extraLocs = Object.keys(stats).filter((l) => !whLocs.includes(l));
  const extraChips = extraLocs.length ? `
    <div class="map-extra">
      <span class="muted" style="font-size:12.5px">自定义库位：</span>
      ${extraLocs.map((l) => `<button class="btn btn-sm btn-ghost" data-act="zone-open" data-zone="${esc(l)}">${esc(l)}（${stats[l].itemKinds} 种物资）</button>`).join('')}
    </div>` : '';

  $('#content').innerHTML = `
    <div class="card">
      <div class="card-head" style="flex-wrap:wrap;gap:10px">
        <div class="card-title">${uiIcon('map')} 仓库俯视图</div>
        <div class="wh-tabs">
          ${whList(meta).map((w) => `<button type="button" class="wh-tab ${w === wh ? 'active' : ''}" data-act="map-warehouse" data-warehouse="${esc(w)}">${esc(w)}</button>`).join('')}
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-left:auto">
          ${editing
            ? `<span class="muted" style="font-size:12.5px">拖动区域移动 · 拖右下角手柄调整大小 · 点 ▲▼ 调整上下层</span>
               <button class="btn btn-sm btn-primary" data-act="map-layout-save">${uiIcon('check')} 保存布局</button>
               <button class="btn btn-sm btn-ghost" data-act="map-layout-cancel">取消</button>`
            : `<span class="muted" style="font-size:12.5px">点击分区查看物资 / 设备明细</span>
               <button class="btn btn-sm btn-ghost" data-act="map-edit">${uiIcon('edit')} 编辑布局</button>`}
        </div>
      </div>
      <div class="card-body">
        <svg class="map-svg ${editing ? 'map-editing' : ''}" viewBox="0 0 1000 640" role="img" aria-label="仓库俯视分布图">
          <rect class="map-wall" x="22" y="52" width="956" height="576" rx="12"/>
          <text x="500" y="42" text-anchor="middle" class="map-title">${esc(wh)} · 平面示意图</text>
          ${zonesSvg}
        </svg>
        <div class="map-legend">
          <span><i class="legend-swatch zone-ok"></i>正常</span>
          <span><i class="legend-swatch zone-low"></i>有库存偏低</span>
          <span><i class="legend-swatch zone-out"></i>有缺货</span>
          <span><i class="legend-swatch zone-empty"></i>暂无物资</span>
        </div>
        ${extraChips}
      </div>
    </div>`;

  const svg = $('.map-svg');
  $$('.map-zone', svg).forEach((g) => { mapState.groups[g.dataset.zone] = g; });
  if (editing) attachMapDrag(svg);
}

/* 分布图编辑：拖动区域移动、拖右下角手柄缩放 */
let mapState = { layout: [], editing: false, groups: {} };

function attachMapDrag(svg) {
  let drag = null;
  const toSvg = (ev) => {
    const r = svg.getBoundingClientRect();
    return [(ev.clientX - r.left) * 1000 / r.width, (ev.clientY - r.top) * 640 / r.height];
  };
  svg.addEventListener('pointerdown', (e) => {
    const zoneEl = e.target.closest('.map-zone');
    if (!zoneEl) return;
    if (e.target.closest('.zone-arrow')) return; // 箭头用于调整层级，不触发拖动
    const z = mapState.layout.find((l) => l.name === zoneEl.dataset.zone);
    if (!z) return;
    const [sx, sy] = toSvg(e);
    const mode = e.target.closest('.zone-handle') ? 'resize' : 'move';
    drag = { name: z.name, mode, sx, sy, ox: z.x, oy: z.y, ow: z.w, oh: z.h };
    e.preventDefault();
    const onMove = (ev) => {
      const [cx, cy] = toSvg(ev);
      const dx = cx - drag.sx, dy = cy - drag.sy;
      const zz = mapState.layout.find((l) => l.name === drag.name);
      if (drag.mode === 'move') {
        zz.x = Math.max(22, Math.min(978 - zz.w, Math.round(drag.ox + dx)));
        zz.y = Math.max(52, Math.min(628 - zz.h, Math.round(drag.oy + dy)));
      } else {
        zz.w = Math.max(80, Math.round(drag.ow + dx));
        zz.h = Math.max(60, Math.round(drag.oh + dy));
        zz.x = Math.max(22, Math.min(978 - zz.w, zz.x));
        zz.y = Math.max(52, Math.min(628 - zz.h, zz.y));
      }
      paintZone(zz);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

function paintZone(z) {
  const g = mapState.groups[z.name];
  if (!g) return;
  const cx = z.x + z.w / 2;
  const set = (sel, attrs) => {
    const el = g.querySelector(sel);
    if (el) Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  };
  set('.zone-rect', { x: z.x, y: z.y, width: z.w, height: z.h });
  set('.zone-name', { x: cx, y: z.y + 32 });
  set('.zone-stat', { x: cx, y: z.y + 58 });
  set('.zone-warn', { x: cx, y: z.y + 82 });
  set('.zone-asset', { x: cx, y: z.y + 82 });
  set('.zone-handle', { x: z.x + z.w - 12, y: z.y + z.h - 12 });
  set('.zone-arrow[data-arrow="up"]', { transform: `translate(${z.x + 6},${z.y + 6})` });
  set('.zone-arrow[data-arrow="down"]', { transform: `translate(${z.x + 30},${z.y + 6})` });
}

/* 调整区域上下层：up=移到上层（不被遮挡），down=移到下层 */
function zoneMove(name, dir) {
  const idx = mapState.layout.findIndex((z) => z.name === name);
  const g = mapState.groups[name];
  if (idx < 0 || !g) return;
  if (dir === 'up') {
    if (idx >= mapState.layout.length - 1) return;
    const [z] = mapState.layout.splice(idx, 1);
    mapState.layout.splice(idx + 1, 0, z);
    g.parentNode.appendChild(g);
  } else {
    if (idx <= 0) return;
    const [z] = mapState.layout.splice(idx, 1);
    mapState.layout.splice(idx - 1, 0, z);
    const prev = g.previousElementSibling;
    if (prev) g.parentNode.insertBefore(g, prev);
  }
}

async function openZoneModal(zone) {
  const [items, assets] = await Promise.all([api('/api/items'), api('/api/assets')]);
  const its = items.filter((i) => (i.location || '其他') === zone);
  const ass = assets.filter((a) => (a.location || '其他') === zone);
  const itemRows = its.length ? its.map((i) => {
    const [lvl, badge] = itemLevel(i);
    return `<tr>
      <td><b>${esc(i.name)}</b><div class="muted" style="font-size:12px">${esc(i.code)}</div></td>
      <td>${esc(i.category)}</td>
      <td class="center">${esc(i.unit)}</td>
      <td class="num"><b>${i.stock}</b> / ${i.minStock}</td>
      <td class="center"><span class="badge ${badge}">${lvl}</span></td>
      <td class="center">
        <button class="icon-btn green" title="入库" aria-label="入库" data-act="item-stockin" data-id="${i.id}">${uiIcon('in')}</button>
        <button class="icon-btn primary" title="出库" aria-label="出库" data-act="item-stockout" data-id="${i.id}">${uiIcon('out')}</button>
      </td>
    </tr>`;
  }).join('') : `<tr><td colspan="6"><div class="empty"><div class="empty-text">该区域暂无物资</div></div></td></tr>`;
  const assetRows = ass.length ? ass.map((a) => `<tr>
    <td><b>${esc(a.name)}</b><div class="muted" style="font-size:12px">${esc(a.code)}</div></td>
    <td>${esc(a.category)}</td>
    <td><span class="badge ${ASSET_BADGE[a.status] || 'badge-gray'}">${esc(a.status)}</span></td>
  </tr>`).join('') : `<tr><td colspan="3"><div class="empty"><div class="empty-text">该区域暂无设备</div></div></td></tr>`;

  openModal({
    title: `📍 ${zone} · 区域明细`,
    wide: true,
    body: `
      <div class="zone-modal-section">📦 物资（${its.length} 种，库存合计 ${its.reduce((s, i) => s + Number(i.stock || 0), 0)}）</div>
      <div class="table-wrap"><table class="table mini-table">
        <thead><tr><th>物资</th><th>分类</th><th class="center">单位</th><th class="num">库存 / 下限</th><th class="center">状态</th><th class="center">操作</th></tr></thead>
        <tbody>${itemRows}</tbody>
      </table></div>
      <div class="zone-modal-section" style="margin-top:18px">💻 固定资产（${ass.length} 台）</div>
      <div class="table-wrap"><table class="table mini-table">
        <thead><tr><th>资产</th><th>分类</th><th>状态</th></tr></thead>
        <tbody>${assetRows}</tbody>
      </table></div>`
  });
}

/* ============================================================
 * 门禁实体卡
 * ============================================================ */
const CARD_BADGE = { '在库': 'badge-blue', '已领取': 'badge-green' };

async function renderCards() {
  const f = S.filters.cards;
  const qs = new URLSearchParams();
  if (f.status) qs.set('status', f.status);
  if (f.departed === '1') qs.set('departed', '1');
  if (f.q) qs.set('q', f.q);
  const [list, all] = await Promise.all([api('/api/cards?' + qs.toString()), api('/api/cards')]);

  const cStat = (s) => all.filter((c) => c.status === s).length;
  const departedCount = all.filter((c) => c.departed).length;

  const rows = list.length ? list.map((c) => {
    const act = c.status === '已领取'
      ? `<button class="icon-btn green" title="归还入库" aria-label="归还入库" data-act="card-return" data-id="${c.id}">${uiIcon('in')}</button>`
      : `<button class="icon-btn primary" title="发放领取" aria-label="发放领取" data-act="card-issue" data-id="${c.id}">${uiIcon('out')}</button>`;
    return `<tr>
      <td><b>${esc(c.name)}</b>${c.departed ? ' <span class="badge badge-gray">离职</span>' : ''}<div class="muted" style="font-size:12px">${esc(c.empNo || '—')}</div></td>
      <td><span style="font-variant-numeric:tabular-nums">${esc(c.cardNo || '—')}</span></td>
      <td><span class="badge ${CARD_BADGE[c.status] || 'badge-gray'}">${esc(c.status)}</span></td>
      <td class="muted" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(c.org)}">${esc(c.org || '—')}</td>
      <td class="muted">${esc(c.note || '—')}</td>
      <td class="center">${act}
        <button class="icon-btn" title="编辑" aria-label="编辑" data-act="card-edit" data-id="${c.id}">${uiIcon('edit')}</button>
        <button class="icon-btn red" title="删除" aria-label="删除" data-act="card-del" data-id="${c.id}">${uiIcon('trash')}</button>
      </td>
    </tr>`;
  }).join('') : '';

  $('#content').innerHTML = `
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-icon blue">${uiIcon('card')}</div>
        <div class="stat-info">
          <div class="stat-value">${all.length}</div>
          <div class="stat-label">实体卡总数</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon green">${uiIcon('in')}</div>
        <div class="stat-info">
          <div class="stat-value">${cStat('在库')}</div>
          <div class="stat-label">在库（可发放）</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon slate">${uiIcon('user')}</div>
        <div class="stat-info">
          <div class="stat-value">${cStat('已领取')}</div>
          <div class="stat-label">已领取（使用中）</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon ${departedCount > 0 ? 'amber' : 'slate'}">${uiIcon('user-minus')}</div>
        <div class="stat-info">
          <div class="stat-value">${departedCount}</div>
          <div class="stat-label">离职人员</div>
          <div class="stat-sub">其卡均在库</div>
        </div>
      </div>
    </div>
    <div class="toolbar">
      <div class="search-box"><input class="input" id="f-cards-q" placeholder="搜索姓名 / 卡号 / 人员编号..." value="${esc(f.q)}"></div>
      <select class="select" id="f-cards-status">
        <option value="">全部状态</option>
        ${['在库', '已领取'].map((s) => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <select class="select" id="f-cards-departed">
        <option value="">全部人员</option>
        <option value="1" ${f.departed === '1' ? 'selected' : ''}>仅看离职人员</option>
      </select>
      <div class="spacer"></div>
      <a class="btn btn-ghost" href="${authUrl('/api/export/cards')}">⬇ 导出 CSV</a>
      <button class="btn btn-primary" data-act="card-add">＋ 新增门禁卡</button>
    </div>
    <div class="card">
      <div class="card-body no-pad">
        <div class="table-wrap sticky-edges"><table class="table">
          <thead><tr>
            <th>姓名</th><th>卡号</th><th>状态</th><th>组织</th><th>备注</th><th class="center">操作</th>
          </tr></thead>
          <tbody>${rows || `<tr><td colspan="6"><div class="empty"><div class="empty-icon">${uiIcon('card')}</div><div class="empty-text">暂无门禁卡数据，点击右上角“新增门禁卡”开始登记</div></div></td></tr>`}</tbody>
        </table></div>
      </div>
    </div>`;

  bindSearchInput('#f-cards-q', (v) => { f.q = v; }, renderCards);
  $('#f-cards-status').addEventListener('change', (e) => { f.status = e.target.value; renderCards(); });
  $('#f-cards-departed').addEventListener('change', (e) => { f.departed = e.target.value; renderCards(); });
  const cwrap = $('.table-wrap.sticky-edges');
  attachHScroll(cwrap);
  fitStickyTable(cwrap);
}

async function openCardForm(card) {
  const isEdit = !!card;
  const c = card || {};
  const m = openModal({
    title: isEdit ? `编辑门禁卡 · ${c.cardNo}` : '新增门禁卡',
    wide: true,
    body: `
      <form>
        <div class="form-grid">
          ${field('姓名', textInput('name', c.name, '如：张三'), { req: true })}
          ${field('卡号', textInput('cardNo', c.cardNo, '如：379352370'), { req: true })}
          ${field('人员编号', textInput('empNo', c.empNo))}
          ${field('状态', `<select class="select" name="status">${selOpts(['在库', '已领取'], c.status || '在库')}</select>`)}
          ${field('是否离职', `<select class="select" name="departed"><option value="">否</option><option value="1" ${c.departed ? 'selected' : ''}>是</option></select>`)}
          ${field('组织', textInput('org', c.org, '如：上海力醒科技有限公司'), { full: true })}
          ${field('备注', textInput('note', c.note), { full: true })}
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">${isEdit ? '保存修改' : '创建门禁卡'}</button>
        </div>
      </form>`
  });
  bindForm(m, async (fd) => {
    const payload = {
      name: fd.get('name'), cardNo: fd.get('cardNo'), empNo: fd.get('empNo'),
      status: fd.get('status'), departed: fd.get('departed') === '1',
      org: fd.get('org'), note: fd.get('note')
    };
    if (isEdit) {
      await api(`/api/cards/${c.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('门禁卡信息已更新');
    } else {
      await api('/api/cards', { method: 'POST', body: JSON.stringify(payload) });
      toast('门禁卡已创建');
    }
    renderCards();
  });
}

function openCardStatusModal(card, action) {
  const isIssue = action === 'issue';
  const m = openModal({
    title: isIssue ? `发放实体卡 · ${card.name}` : `归还实体卡 · ${card.name}`,
    body: `
      <form>
        <div class="form-grid">
          ${field('经办人', textInput('operator', S.user || '', '如：赵敏'))}
          ${field('备注', textInput('note', '', '选填'), { full: true })}
        </div>
        <div class="hint" style="margin-top:10px;color:var(--text-3)">卡号：<b>${esc(card.cardNo)}</b>，当前状态：<b>${esc(card.status)}</b></div>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">确认${isIssue ? '发放' : '归还'}</button>
        </div>
      </form>`
  });
  bindForm(m, async (fd) => {
    await api(`/api/cards/${card.id}/${isIssue ? 'issue' : 'return'}`, { method: 'POST', body: JSON.stringify({ operator: fd.get('operator'), note: fd.get('note') }) });
    toast(isIssue ? `「${card.name}」的实体卡已发放` : `「${card.name}」的实体卡已归还入库`);
    renderCards();
  });
}

/* ============================================================
 * 合同管理
 * ============================================================ */
/* 履行情况下拉：标准值 + 数据中已出现的其他值（导入的台账可能有自定义写法） */
function contractStatusOptions(all) {
  return [...new Set([...CONTRACT_STATUSES, ...all.map((c) => c.status).filter(Boolean)])];
}

async function renderContracts() {
  const f = S.filters.contracts;
  const qs = new URLSearchParams();
  if (f.type) qs.set('type', f.type);
  if (f.status) qs.set('status', f.status);
  if (f.life) qs.set('life', f.life);
  if (f.hasScan === '1') qs.set('hasScan', '1');
  if (f.q) qs.set('q', f.q);
  if (f.archived) qs.set('archived', 'all');
  const [list, all] = await Promise.all([api('/api/contracts?' + qs.toString()), api('/api/contracts?archived=all')]);

  const types = [...new Set(all.map((c) => c.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh'));
  const withScan = all.filter((c) => (c.files || []).length > 0).length;
  const lifeCount = (label) => all.filter((c) => contractLife(c).label === label).length;
  const actAmounts = all.filter(c => c.currencyVerified && c.amountMinor != null && !['到期终止', '提前终止'].includes(c.status))
    .reduce((s, c) => { s[c.currency] = (s[c.currency] || 0n) + BigInt(c.amountMinor); return s; }, {});

  const rows = list.length ? list.map((c) => {
    const life = contractLife(c);
    const daysTxt = life.days != null ? (life.days < 0 ? `已过期 ${-life.days} 天` : `剩 ${life.days} 天`) : '';
    const lifeCell = life.label !== c.status
      ? `<div style="margin-top:3px"><span class="badge ${LIFE_BADGE[life.label] || 'badge-gray'}">${esc(life.label)}</span>${daysTxt ? ` <span class="muted" style="font-size:12px">${daysTxt}</span>` : ''}</div>` : '';
    const files = c.files || [];
    const scanCell = files.length
      ? `<button class="btn btn-xs btn-green" data-act="contract-scan" data-id="${c.id}" title="查看扫描件（${files.length} 份）">${uiIcon('attach')} ${files.length}</button>`
      : `<button class="btn btn-xs btn-ghost" data-act="contract-scan" data-id="${c.id}" title="查看 / 关联扫描件">关联</button>`;
    return `<tr>
      <td><b>${esc(c.code)}</b></td>
      <td style="min-width:180px">${esc(c.name)}<div class="muted" style="font-size:12px"><span class="tag">${esc(c.type || '其他')}</span>${c.archivedAt ? '<span class="badge badge-gray">已归档</span>' : ''}</div></td>
      <td style="min-width:140px">${esc(c.partyA || '—')}</td>
      <td style="min-width:140px">${esc(c.partyB || '—')}</td>
      <td class="muted">${esc(c.signDate || '—')}</td>
      <td class="muted" style="min-width:120px">${esc(c.startDate || '—')}<div class="muted" style="font-size:12px">~ ${esc(c.endDate || '—')}</div></td>
      <td class="num">${c.amount == null ? '<span class="muted">—</span>' : c.currencyVerified && c.amountMinor != null ? esc(PaymentUI.money(c.amountMinor, c.currency)) : esc(String(c.amount)) + '<div class="badge badge-amber">币种待核对</div>'}</td>
      <td>${PaymentUI.amountGroups(c.paymentSummary?.remaining, c.paymentSummary?.count ? '已付清 / 无待付' : '尚无计划')}</td>
      <td><span class="badge ${CONTRACT_BADGE[c.status] || 'badge-gray'}">${esc(c.status)}</span>${lifeCell}</td>
      <td class="center">${scanCell}</td>
      <td>${esc(c.contact || '—')}${c.phone && c.phone !== '无' ? `<div class="muted" style="font-size:12px">${esc(c.phone)}</div>` : ''}</td>
      <td class="center">
        <a class="btn btn-xs btn-primary" href="${PaymentUI.link(c.id)}">付款计划</a>
        <button class="icon-btn" title="编辑" aria-label="编辑" data-act="contract-edit" data-id="${c.id}">${uiIcon('edit')}</button>
        <button class="icon-btn red" title="删除" aria-label="删除" data-act="contract-del" data-id="${c.id}">${uiIcon('trash')}</button>
      </td>
    </tr>`;
  }).join('') : '';

  $('#content').innerHTML = `
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-icon blue">${uiIcon('file')}</div>
        <div class="stat-info">
          <div class="stat-value">${all.length}</div>
          <div class="stat-label">合同总数</div>
          <div class="stat-sub">扫描件已关联 ${withScan}/${all.length} 份 · 币种待核对 ${all.filter(c => !c.currencyVerified).length} 份</div>
          <div class="stat-sub">已核对币种的在履行金额：${PaymentUI.amountGroups(actAmounts, '暂无已核对金额')}</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon green">${uiIcon('check')}</div>
        <div class="stat-info">
          <div class="stat-value">${lifeCount('履行中') + lifeCount('长期有效')}</div>
          <div class="stat-label">履行中（含长期）</div>
          <div class="stat-sub">长期有效（自动续期）${lifeCount('长期有效')} 份</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon ${lifeCount('即将到期') > 0 ? 'amber' : 'slate'}">${uiIcon('clock')}</div>
        <div class="stat-info">
          <div class="stat-value">${lifeCount('即将到期')}</div>
          <div class="stat-label">即将到期（90 天内）</div>
          <div class="stat-sub">请提前安排续签 / 终止</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon ${lifeCount('已到期') > 0 ? 'red' : 'slate'}">${uiIcon('alert')}</div>
        <div class="stat-info">
          <div class="stat-value">${lifeCount('已到期')}</div>
          <div class="stat-label">已到期待处理</div>
          <div class="stat-sub">履行状态仍为“正常履行”</div>
        </div>
      </div>
    </div>
    <div class="toolbar">
      <div class="search-box"><input class="input" id="f-contracts-q" placeholder="搜索编号 / 名称 / 单位 / 联系人..." value="${esc(f.q)}"></div>
      <select class="select" id="f-contracts-type">
        <option value="">全部类型</option>
        ${types.map((t) => `<option ${f.type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}
      </select>
      <select class="select" id="f-contracts-status">
        <option value="">全部履行情况</option>
        ${contractStatusOptions(all).map((s) => `<option ${f.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
      </select>
      <select class="select" id="f-contracts-life">
        <option value="">全部到期状态</option>
        ${['履行中', '长期有效', '即将到期', '已到期'].map((s) => `<option ${f.life === s ? 'selected' : ''}>${s}</option>`).join('')}
      </select>
      <label class="payment-caption"><input type="checkbox" id="f-contracts-archived" ${f.archived ? 'checked' : ''}> 含已归档</label>
      <div class="spacer"></div>
      <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--text-2);cursor:pointer;white-space:nowrap" title="只显示已关联扫描件的合同">
        <input type="checkbox" id="f-contracts-scan" ${f.hasScan === '1' ? 'checked' : ''}> 仅有扫描件
      </label>
      <button class="btn" data-act="contracts-import">⬆ 导入 Excel / CSV</button>
      <a class="btn btn-ghost" href="${authUrl('/api/export/contracts')}">⬇ 导出 CSV</a>
      <button class="btn btn-primary" data-act="contract-add">＋ 新增合同</button>
    </div>
    <div class="card">
      <div class="card-body no-pad">
        <div class="table-wrap sticky-edges"><table class="table">
          <thead><tr>
            <th>编号</th><th>合同名称</th><th>甲方</th><th>乙方</th><th>签订日期</th><th>合同期限</th><th class="num">合同金额</th><th>剩余应付（按币种）</th><th>履行情况</th><th class="center">扫描件</th><th>联系人</th><th class="center">操作</th>
          </tr></thead>
          <tbody>${rows || `<tr><td colspan="12"><div class="empty"><div class="empty-icon">${uiIcon('file')}</div><div class="empty-text">暂无合同数据，点击右上角“新增合同”开始登记</div></div></td></tr>`}</tbody>
        </table></div>
      </div>
    </div>`;

  bindSearchInput('#f-contracts-q', (v) => { f.q = v; }, renderContracts);
  $('#f-contracts-type').addEventListener('change', (e) => { f.type = e.target.value; renderContracts(); });
  $('#f-contracts-status').addEventListener('change', (e) => { f.status = e.target.value; renderContracts(); });
  $('#f-contracts-life').addEventListener('change', (e) => { f.life = e.target.value; renderContracts(); });
  $('#f-contracts-scan').addEventListener('change', (e) => { f.hasScan = e.target.checked ? '1' : ''; renderContracts(); });
  $('#f-contracts-archived').addEventListener('change', e => { f.archived = e.target.checked; renderContracts(); });
  const cwrap = $('.table-wrap.sticky-edges');
  attachHScroll(cwrap);
  fitStickyTable(cwrap);
}

/* ---------------- 合同扫描件（查看 / 关联） ---------------- */

function scanFileUrl(contract, name, dl) {
  return authUrl(`/api/contracts/${contract.id}/file?name=${encodeURIComponent(name)}${dl ? '&dl=1' : ''}`);
}

function fmtSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1048576) return (v / 1024).toFixed(0) + ' KB';
  return (v / 1048576).toFixed(1) + ' MB';
}

async function openContractScan(contractId, preselect) {
  const m = openModal({
    title: '📎 合同扫描件',
    wide: true,
    body: '<div id="scan-box"><div class="empty"><div class="empty-text">加载中…</div></div></div>'
  });
  const box = m.querySelector('#scan-box');
  const state = { current: preselect || '' };

  async function load() {
    const [all, folder] = await Promise.all([api('/api/contracts?archived=all'), api('/api/contract-files')]);
    const c = all.find((x) => x.id === contractId);
    if (!c) { box.innerHTML = '<div class="empty"><div class="empty-text">合同不存在</div></div>'; return; }
    render(c, folder);
  }

  function render(c, folder) {
    m.querySelector('.modal-title').textContent = `📎 ${c.code} · ${c.name}`;
    const files = c.files || [];
    if (!state.current || !files.some((x) => x.name === state.current)) state.current = files.length ? files[0].name : '';
    const cur = files.find((x) => x.name === state.current) || null;

    const dirLine = folder.exists
      ? `扫描件目录：<code>${esc(folder.dir)}</code> · 共 ${folder.total} 个文件 · 已关联 ${folder.matchedFiles} 个`
      : `<span style="color:var(--amber)">⚠️ 扫描件目录不可用：<code>${esc(folder.dir)}</code>${folder.error ? '（' + esc(folder.error) + '）' : ''} —— 可在「基础设置 → 📎 合同扫描件目录」中修改</span>`;

    const tabs = files.length > 1
      ? `<div style="display:flex;gap:6px;flex-wrap:wrap">${files.map((x) => `<button type="button" class="btn btn-xs ${x.name === state.current ? 'btn-primary' : 'btn-ghost'}" data-scan="${esc(x.name)}">📎 ${esc(x.name.length > 30 ? x.name.slice(0, 30) + '…' : x.name)}</button>`).join('')}</div>`
      : '';

    const viewer = cur
      ? (/\.(jpe?g|png|webp)$/i.test(cur.name)
        ? `<div style="text-align:center;background:var(--hover);border:1px solid var(--border);border-radius:8px;padding:8px"><img src="${scanFileUrl(c, cur.name)}" alt="${esc(cur.name)}" style="max-width:100%;max-height:66vh"></div>`
        : `<iframe src="${scanFileUrl(c, cur.name)}" title="${esc(cur.name)}" style="width:100%;height:66vh;border:1px solid var(--border);border-radius:8px;background:var(--input-bg)"></iframe>`)
      : (folder.exists
        ? `<div class="empty"><div class="empty-icon">📎</div><div class="empty-text">这份合同还没有扫描件<br><span class="muted" style="font-size:12.5px">文件名以「${esc(c.code)}」开头的 PDF 会自动关联；也可以在下拉框里手动关联</span></div></div>`
        : `<div class="empty"><div class="empty-icon">📁</div><div class="empty-text">未找到扫描件目录，无法显示扫描件</div></div>`);

    const actions = cur
      ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
           <a class="btn btn-primary btn-sm" href="${scanFileUrl(c, cur.name)}" target="_blank" rel="noopener">🔍 新标签页打开</a>
           <a class="btn btn-sm" href="${scanFileUrl(c, cur.name, true)}">⬇ 下载</a>
           <span class="muted" style="font-size:12.5px">${esc(cur.name)} · ${fmtSize(cur.size)}${cur.auto ? ' · 按编号自动关联' : ' · 手动关联'}</span>
           ${cur.auto ? '' : `<button type="button" class="btn btn-sm btn-red" data-scan-detach="${esc(cur.name)}">解除关联</button>`}
         </div>` : '';

    const candidates = (folder.unmatched || []).filter((x) => !files.some((y) => y.name === x.name));
    const attach = (folder.exists && candidates.length)
      ? `<div style="border-top:1px dashed var(--border);padding-top:12px">
           <div class="muted" style="font-size:12.5px;margin-bottom:6px">从目录中手动关联（适用于文件名不含 NWA 编号的扫描件）：</div>
           <div style="display:flex;gap:8px;flex-wrap:wrap">
             <select class="select" id="scan-pick" style="flex:1;min-width:240px">
               <option value="">— 选择文件 —</option>
               ${candidates.map((x) => `<option value="${esc(x.name)}">${esc(x.name)}（${fmtSize(x.size)}）</option>`).join('')}
             </select>
             <button type="button" class="btn" data-act="scan-attach">＋ 关联到本合同</button>
           </div>
         </div>` : '';

    box.innerHTML = `<div style="display:flex;flex-direction:column;gap:10px">
      <div class="hint" style="color:var(--text-3);font-size:12.5px">${dirLine}</div>
      ${tabs}${viewer}${actions}${attach}
    </div>`;

    box.querySelectorAll('[data-scan]').forEach((el) => el.addEventListener('click', () => {
      state.current = el.getAttribute('data-scan');
      render(c, folder);
    }));
    const detachBtn = box.querySelector('[data-scan-detach]');
    if (detachBtn) detachBtn.addEventListener('click', async () => {
      const name = detachBtn.getAttribute('data-scan-detach');
      const keep = files.filter((x) => !x.auto && x.name !== name).map((x) => x.name);
      detachBtn.disabled = true;
      try {
        await api(`/api/contracts/${c.id}/scans`, { method: 'PUT', body: JSON.stringify({ files: keep }) });
        toast('已解除关联');
        state.current = '';
        await load();
        if (S.view === 'contracts') renderContracts();
      } catch (err) { toast(err.message, 'err'); detachBtn.disabled = false; }
    });
    const attachBtn = box.querySelector('[data-act="scan-attach"]');
    if (attachBtn) attachBtn.addEventListener('click', async () => {
      const sel = box.querySelector('#scan-pick');
      const name = sel ? sel.value : '';
      if (!name) { toast('请先选择文件', 'warn'); return; }
      const keep = files.filter((x) => !x.auto).map((x) => x.name);
      if (!keep.includes(name)) keep.push(name);
      attachBtn.disabled = true;
      try {
        await api(`/api/contracts/${c.id}/scans`, { method: 'PUT', body: JSON.stringify({ files: keep }) });
        toast('已关联扫描件');
        state.current = name;
        await load();
        if (S.view === 'contracts') renderContracts();
      } catch (err) { toast(err.message, 'err'); attachBtn.disabled = false; }
    });
  }

  await load();
}

/* 合同表单（新增 / 编辑） */
async function openContractForm(contract) {
  const isEdit = !!contract;
  const c = contract || {};
  const all = await api('/api/contracts?archived=all');
  const types = [...new Set(all.map((x) => x.type).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh'));
  const nextCode = 'NWA' + String((all.reduce((m, x) => {
    const n = /^NWA(\d+)$/i.exec(String(x.code || ''));
    return n ? Math.max(m, parseInt(n[1], 10)) : m;
  }, 0)) + 1).padStart(3, '0');

  const m = openModal({
    title: isEdit ? `编辑合同 · ${c.code}` : '新增合同',
    wide: true,
    body: `
      <form>
        <div class="form-grid">
          ${field('合同名称', textInput('name', c.name, '如：凯旋中心房屋租赁合同'), { req: true, full: true })}
          ${field('合同编号', textInput('code', c.code || nextCode, '如：NWA126'), { hint: '新合同默认自动编号；也可手动修改（需以 NWA 开头）' })}
          ${field('合同类型', `<input class="input" name="type" list="contract-types" value="${esc(c.type || '')}" placeholder="如：房租 / 服务 / 资产 / 保洁...">`)}
          ${field('甲方单位', textInput('partyA', c.partyA, '如：上海力醒科技有限公司'))}
          ${field('乙方单位', textInput('partyB', c.partyB, '如：佳能(中国)'))}
          ${field('签订日期', `<input class="input" name="signDate" type="date" value="${esc(c.signDate || '')}">`)}
          ${field('合同起始日期', `<input class="input" name="startDate" type="date" value="${esc(c.startDate || '')}">`)}
          ${field('合同终止日期', textInput('endDate', c.endDate, '如：2026-12-31；无固定日期可填 自动续期'))}
          ${field('合同总金额', textInput('amount', c.amountDecimal ?? c.amount ?? ''), { hint: '留空表示金额未知，不自动生成付款计划' })}
          ${field('合同总额币种（请核对原件）', PaymentUI.currencyOptions(c.currency || (isEdit ? '' : 'CNY'), true), { hint: '旧合同不可根据原“元”标签推断；付款按计划所选币种独立记录' })}
          ${field('合同份数', numInput('copies', c.copies || '', 'min="0" step="1"'))}
          ${field('联系人', textInput('contact', c.contact, '无'))}
          ${field('联系电话', textInput('phone', c.phone, '无'))}
          ${field('履行情况', `<select class="select" name="status">${selOpts(CONTRACT_STATUSES, c.status || '正常履行')}</select>`)}
          ${field('合同内容', `<textarea class="input" name="content" rows="2" placeholder="简单注明合同内容">${esc(c.content || '')}</textarea>`, { full: true })}
          ${field('备注', `<textarea class="input" name="note" rows="2">${esc(c.note || '')}</textarea>`, { full: true })}
        </div>
        <datalist id="contract-types">${types.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">${isEdit ? '保存修改' : '创建合同'}</button>
        </div>
      </form>`
  });
  bindForm(m, async (fd) => {
    const payload = {
      name: fd.get('name'), code: fd.get('code').trim().toUpperCase(), type: fd.get('type'),
      partyA: fd.get('partyA'), partyB: fd.get('partyB'),
      signDate: fd.get('signDate'), startDate: fd.get('startDate'), endDate: fd.get('endDate'),
      amount: fd.get('amount') === '' ? null : fd.get('amount'), currency: fd.get('currency'),
      copies: fd.get('copies'), contact: fd.get('contact'), phone: fd.get('phone'),
      status: fd.get('status'), content: fd.get('content'), note: fd.get('note')
    };
    if (isEdit) {
      await api(`/api/contracts/${c.id}`, { method: 'PUT', body: JSON.stringify(payload) });
      toast('合同信息已更新');
    } else {
      await api('/api/contracts', { method: 'POST', body: JSON.stringify(payload) });
      toast(`合同「${payload.name}」已创建`);
    }
    if (S.view === 'contract-payment') await PaymentUI.renderContract(); else renderContracts();
  });
}

function openUserModal() {
  const m = openModal({
    title: '设置当前操作人',
    body: `
      <form>
        ${field('你的姓名', textInput('user', S.user, '如：张三'), { req: true, hint: '保存在本机浏览器，出入库 / 发放 / 领用等操作的“经办人”会自动填写，方便多人协作留痕' })}
        <div class="form-actions">
          <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
          <button type="submit" class="btn btn-primary">保存</button>
        </div>
      </form>`
  });
  bindForm(m, async (fd) => {
    const v = fd.get('user').trim();
    if (!v) throw new Error('姓名不能为空');
    S.user = v;
    localStorage.setItem('warehouse_user', v);
    $('#userChip span').textContent = v;
    toast(`操作人已设置为「${v}」`);
  });
}

/* ============================================================
 * 出入库流水
 * ============================================================ */
const RECORD_TYPES = ['入库', '申领', '发放', '撤销', '盘点调整', '领用', '归还', '维修', '报废', '恢复', '新增', '编辑', '删除', '导入', '付款', '作废', '支出', '退款'];
const stockDateField = () => field('出入库日期', `<input class="input" name="businessDate" type="date" value="${todayStr()}" min="1900-01-01" max="${todayStr()}" required>`, { req: true, hint: '按实际发生日期记账，默认今天' });
const recordDateLabel = r => r.businessDate || (r.time ? fmtDateTime(r.time).slice(0, 10) : '—');
async function openStockUndo(id) {
  const r = await api('/api/records/' + encodeURIComponent(id));
  if (!r.canUndo) throw new Error(r.undoBlockedReason);
  const m = openModal({ title: '撤销物资' + r.type, body: `<div class="payment-warning">${esc(recordDateLabel(r))} · ${esc(r.refName)} · 原数量 ${r.qty > 0 ? '+' : ''}${r.qty}<br>撤销将${r.qty > 0 ? '扣回' : '加回'}库存 ${Math.abs(r.qty)}，原流水保留并标注已撤销，同时生成今天的反向流水。批量登记按每项物资分别撤销；不撤销关联审批、资产或门禁卡。</div><form>${field('撤销原因', '<input class="input" name="reason" maxlength="2000" required placeholder="如：数量录错，撤销后重新登记">', { req: true })}${field('经办人', textInput('operator', S.user))}<div class="form-actions"><button type="button" class="btn btn-ghost" data-act="modal-close">取消</button><button type="submit" class="btn btn-red">确认撤销并恢复库存</button></div></form>` });
  bindForm(m, async fd => { await api(`/api/records/${r.id}/undo`, { method: 'POST', body: JSON.stringify({ reason: fd.get('reason'), operator: fd.get('operator') }) }); await renderRecords(); toast('已撤销，库存与反向流水已保存'); });
}

async function renderRecords() {
  const f = S.filters.records;
  const qs = new URLSearchParams();
  if (f.type) qs.set('type', f.type);
  if (f.kind) qs.set('kind', f.kind);
  if (f.q) qs.set('q', f.q);
  for (const key of ['from', 'to', 'status']) if (f[key]) qs.set(key, f[key]);
  const list = await api('/api/records?' + qs.toString());

  const rows = list.length ? list.map((r) => `
    <tr data-record-id="${r.id}" class="${r.reversedBy ? 'stock-reversed-row' : ''}">
      <td class="muted">${esc(recordDateLabel(r))}<div class="stock-entry-time" title="实际录入时间">录入 ${esc(fmtDateTime(r.time))}</div></td>
      <td><span class="badge ${RECORD_BADGE[r.type] || 'badge-gray'}">${esc(r.type)}</span></td>
      <td>${esc(r.refName)}<div class="muted" style="font-size:12px">${esc(r.refCode || '')}</div></td>
      <td class="num">${r.kind === 'stock'
        ? `<b style="color:${r.qty > 0 ? 'var(--green)' : r.qty < 0 ? 'var(--red)' : 'inherit'}">${r.qty > 0 ? '+' : ''}${r.qty}</b>`
        : '<span class="muted">—</span>'}</td>
      <td>${esc(r.operator || '—')}</td>
      <td>${r.holder ? esc(r.holder) : '<span class="muted">—</span>'}</td>
      <td class="muted">${esc(r.department || '—')}</td>
      <td class="muted">${esc(r.supplier || '—')}</td>
      <td class="muted stock-record-note">${esc(r.note || '—')}${r.undoReason ? `<div>撤销原因：${esc(r.undoReason)}</div>` : ''}</td>
      <td>${r.reversedBy ? '<span class="badge badge-gray">已撤销</span>' : r.reversalOf ? '<span class="badge badge-amber">撤销冲正</span>' : r.canUndo ? `<button class="btn btn-xs btn-ghost" data-act="stock-undo" data-id="${r.id}">撤销</button>` : `<span class="muted stock-undo-blocked">${r.kind === 'stock' && ['入库', '出库', '申领', '发放'].includes(r.type) ? esc(r.undoBlockedReason) : '—'}</span>`}</td>
    </tr>`).join('')
    : `<tr><td colspan="10"><div class="empty"><div class="empty-icon">🗒️</div><div class="empty-text">暂无流水记录</div></div></td></tr>`;

  $('#content').innerHTML = `
    <div class="toolbar">
      <div class="search-box"><input class="input" id="f-records-q" placeholder="搜索对象 / 编号 / 经办人 / 领用人 / 备注..." value="${esc(f.q)}"></div>
      <select class="select" id="f-records-type">
        <option value="">全部类型</option>
        ${RECORD_TYPES.map((t) => `<option ${f.type === t ? 'selected' : ''}>${t}</option>`).join('')}
      </select>
      <select class="select" id="f-records-kind">
        <option value="">全部对象</option>
        <option value="asset" ${f.kind === 'asset' ? 'selected' : ''}>固定资产</option>
        <option value="stock" ${f.kind === 'stock' ? 'selected' : ''}>物资耗材</option>
        <option value="card" ${f.kind === 'card' ? 'selected' : ''}>门禁实体卡</option>
        <option value="contract" ${f.kind === 'contract' ? 'selected' : ''}>合同</option>
        <option value="expense" ${f.kind === 'expense' ? 'selected' : ''}>费用账单</option>
      </select>
      <div class="spacer"></div>
      <a class="btn btn-ghost" href="${authUrl('/api/export/records?' + qs.toString())}">⬇ 导出 CSV</a>
    </div>
    <div class="stock-record-filters"><label>业务日期从 <input class="input" type="date" id="f-records-from" value="${esc(f.from || '')}"></label><label>至 <input class="input" type="date" id="f-records-to" value="${esc(f.to || '')}"></label><select class="select" id="f-records-status"><option value="">全部状态（含撤销留痕）</option><option value="active" ${f.status === 'active' ? 'selected' : ''}>有效原流水</option><option value="reversed" ${f.status === 'reversed' ? 'selected' : ''}>已撤销原流水</option></select><button class="btn btn-ghost" id="records-reset">重置筛选</button></div><p class="stock-record-hint">按业务日期查询，录入时间另行保留。撤销保留原记录并新增反向流水；首页出入库统计排除已撤销记录。这里只撤销物资数量，不撤回关联审批。</p>
    <div class="card">
      <div class="card-body no-pad">
        <div class="table-wrap sticky-head"><table class="table">
          <thead><tr>
            <th>业务日期 / 录入时间</th><th>类型</th><th>对象</th><th class="num">数量</th>
            <th>经办人</th><th>领用人</th><th>部门</th><th>供应商</th><th>备注</th><th>撤销 / 状态</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </div>
    </div>`;

  bindSearchInput('#f-records-q', (v) => { f.q = v; }, renderRecords);
  $('#f-records-type').addEventListener('change', (e) => { f.type = e.target.value; renderRecords(); });
  $('#f-records-kind').addEventListener('change', (e) => { f.kind = e.target.value; renderRecords(); });
  for (const key of ['from', 'to', 'status']) $('#f-records-' + key).addEventListener('change', e => { const next = { ...f, [key]: e.target.value }; if (next.from && next.to && next.from > next.to) { e.target.value = f[key] || ''; toast('开始日期不能晚于结束日期', 'err'); return; } f[key] = e.target.value; renderRecords().catch(err => toast(err.message, 'err')); });
  $('#records-reset').addEventListener('click', () => { S.filters.records = { q: '', type: '', kind: '' }; renderRecords(); });
  const rwrap = $('.table-wrap');
  attachHScroll(rwrap);
  fitStickyTable(rwrap);
}

/* ============================================================
 * 基础设置
 * ============================================================ */
function chipEditor(kind, title, items, desc) {
  return `
    <div class="card">
      <div class="card-head"><div class="card-title">${title}</div></div>
      <div class="card-body">
        <div class="muted" style="font-size:12.5px;margin-bottom:12px">${desc}</div>
        <div class="chip-box" data-chips="${kind}">
          ${items.map((v, idx) => `<span class="chip">${esc(v)}<button type="button" class="chip-x" data-act="chip-del" data-kind="${kind}" data-idx="${idx}">✕</button></span>`).join('')}
        </div>
        <div class="chip-add" style="margin-top:12px">
          <input class="input" placeholder="输入后回车添加" data-add="${kind}">
          <button class="btn btn-ghost" data-act="chip-add" data-kind="${kind}">添加</button>
          <button class="btn btn-primary btn-sm" data-act="chip-save" data-kind="${kind}">保存</button>
        </div>
      </div>
    </div>`;
}

async function renderSettings() {
  const [meta, info, authSt, scan] = await Promise.all([
    loadMeta(),
    api('/api/info').catch(() => null),
    api('/api/auth/status').catch(() => ({ required: false })),
    api('/api/contract-files').catch(() => null)
  ]);
  const scanInfo = scan
    ? (scan.exists
      ? `<div class="hint" style="margin-top:8px;color:var(--text-3);line-height:1.9">
           当前目录：<code>${esc(scan.dir)}</code><br>
           共 ${scan.total} 个文件，已关联 ${scan.matchedFiles} 个到合同；${scan.contracts} 份合同中 ${scan.withScan} 份有扫描件。
           ${scan.unmatched.length ? `<br>未关联：${scan.unmatched.slice(0, 6).map((f) => esc(f.name)).join('、')}${scan.unmatched.length > 6 ? ` 等 ${scan.unmatched.length} 个` : ''}` : ''}
         </div>`
      : `<div class="hint" style="margin-top:8px;color:var(--amber);line-height:1.9">⚠️ 目录不存在：<code>${esc(scan.dir)}</code>（${esc(scan.error || '')}）<br>请在下方填写正确路径后保存，或把扫描件放到该目录。</div>`)
    : '<div class="hint" style="margin-top:8px;color:var(--text-3)">无法读取扫描件目录信息</div>';
  const accReq = !!(authSt && authSt.required);
  const whs = whList(meta);
  if (!whs.includes(S.settingsWarehouse)) S.settingsWarehouse = whs[0] || '机房仓库';
  const shareUrls = info && info.ips.length
    ? `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">${info.ips.map((i) => `<a class="btn" href="http://${i.address}:${info.port}" target="_blank" rel="noopener">http://${i.address}:${info.port}</a>`).join('')}</div>
       <div class="hint" style="margin-top:8px;color:var(--text-3)">主机名：${esc(info.hostname)} · 端口：${info.port}</div>`
    : '<div class="hint" style="margin-top:8px;color:var(--text-3)">未检测到局域网地址</div>';
  $('#content').innerHTML = `
    <div class="settings-grid">
      <div class="card full">
        <div class="card-head"><div class="card-title">${uiIcon('share')} 共享给同事（局域网）</div></div>
        <div class="card-body">
          <div style="font-size:13px;color:var(--text-2)">同事在同一网络（WiFi / 内网）下，用浏览器打开下面任一地址即可访问并编辑：</div>
          ${shareUrls}
          <div class="hint" style="margin-top:10px;color:var(--text-3);line-height:1.9">
            ① 保持本机服务运行（不要关闭命令行窗口）；<br>
            ② 首次使用需放行防火墙：双击项目目录下「防火墙放行8090.bat」，在弹窗中点“是”即可；<br>
            ③ 每位同事在自己电脑上点右上角「👤 设置操作人」填写姓名，出入库 / 发放等操作会自动记录经办人；<br>
            ④ 数据保存在本机 <code>data/db.json</code>，多人同时编辑以最后保存为准，建议定期下载备份。
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title">${uiIcon('building')} 公司 / 系统名称</div></div>
        <div class="card-body">
          <div style="display:flex;gap:10px">
            <input class="input" id="set-company" value="${esc(meta.companyName)}" style="flex:1">
            <button class="btn btn-primary" data-act="save-company">保存</button>
          </div>
          <div class="hint" style="margin-top:8px;color:var(--text-3)">显示在左侧边栏顶部的系统名称。</div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title">${uiIcon('attach')} 合同扫描件目录</div></div>
        <div class="card-body">
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <input class="input" id="set-scan-dir" value="${esc(meta.contractFileDir || '')}" placeholder="${esc(scan ? scan.dir : '')}" style="flex:1;min-width:220px">
            <button class="btn btn-primary" data-act="save-scan-dir">保存</button>
            <button class="btn btn-ghost" data-act="rescan-files">${uiIcon('restore')} 重新扫描</button>
          </div>
          ${scanInfo}
          <div class="hint" style="margin-top:8px;color:var(--text-3);line-height:1.9">
            存放合同扫描件（PDF / 图片）的文件夹；留空则使用默认目录（项目同级的「合同」文件夹）。<br>
            文件名中包含合同编号（如 <code>NWA007-...</code>）的会自动关联；不符合命名规则的可在「合同管理 → 📎」里手动关联。<br>
            部署到服务器后，请把扫描件放到服务器上对应目录，或在此填写服务器上的实际路径。
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title">${uiIcon('database')} 数据管理</div></div>
        <div class="card-body">
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <a class="btn" href="${authUrl('/api/backup')}">⬇ 下载备份</a>
            <label class="btn" style="cursor:pointer">⬆ 恢复备份<input type="file" id="backup-file" accept=".json,application/json" style="display:none"></label>
            <button class="btn btn-red" data-act="reset-data">🧹 清空数据</button>
          </div>
          <div class="hint" style="margin-top:8px;color:var(--text-3)">
            数据保存在服务器 <code>data/db.json</code>。建议定期下载备份；恢复备份会覆盖当前全部数据。
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><div class="card-title">${uiIcon('lock')} 访问密码</div></div>
        <div class="card-body">
          <label style="display:flex;align-items:center;gap:8px;font-size:13.5px;color:var(--text-2);cursor:pointer;user-select:none">
            <input type="checkbox" id="set-access-on" ${accReq ? 'checked' : ''} style="width:15px;height:15px;accent-color:var(--primary);cursor:pointer">
            开启访问密码（部署到云服务器 / 公网访问前务必开启）
          </label>
          <div style="display:flex;gap:10px;margin-top:10px">
            <input class="input" id="set-access-pw" type="password" placeholder="设置 / 修改访问密码（至少 4 位）" autocomplete="new-password" style="flex:1">
            <button class="btn btn-primary" data-act="save-access">保存</button>
          </div>
          <div class="hint" style="margin-top:8px;color:var(--text-3);line-height:1.8">
            开启后，任何人访问系统都要先输入访问密码（每台电脑登录一次，90 天内免重复输入）。<br>
            修改密码后所有旧登录自动失效；局域网内若不需要，随时可关闭。
            ${S.token ? '<br>当前浏览器已登录，点 <a href="#" data-act="logout" style="color:var(--primary)">这里退出登录</a>。' : ''}
          </div>
        </div>
      </div>
      ${chipEditor('assetCategories', uiIcon('monitor') + ' 资产分类', meta.assetCategories, '固定资产的分类，如：笔记本电脑、显示器、手机、平板、配件等')}
      ${chipEditor('itemCategories', uiIcon('package') + ' 物资分类', meta.itemCategories, '耗材物资的分类，如：办公用品、保洁用品、物料、咖啡物料、酒类等')}
      <div class="card full">
        <div class="card-head"><div class="card-title">${uiIcon('map')} 仓库与库位管理</div></div>
        <div class="card-body">
          <div class="muted" style="font-size:12.5px;margin-bottom:10px">每个仓库有自己的库位分区，与「仓库分布图」对应；物资 / 资产录入时需选择归属仓库。</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px">
            <select class="select" id="set-warehouse" style="min-width:150px">
              ${whs.map((w) => `<option ${w === S.settingsWarehouse ? 'selected' : ''}>${esc(w)}</option>`).join('')}
            </select>
            <button class="btn btn-ghost" data-act="wh-add">＋ 新增仓库</button>
            <button class="btn btn-red" data-act="wh-del">${uiIcon('trash')} 删除当前仓库</button>
          </div>
          <div class="muted" style="font-size:12.5px;margin-bottom:10px">「${esc(S.settingsWarehouse)}」的库位分区：</div>
          <div class="chip-box" data-chips="wh-locations">
            ${whLocations(meta, S.settingsWarehouse).map((v, idx) => `<span class="chip">${esc(v)}<button type="button" class="chip-x" data-act="chip-del" data-kind="wh-locations" data-idx="${idx}">✕</button></span>`).join('')}
          </div>
          <div class="chip-add" style="margin-top:12px">
            <input class="input" placeholder="输入后回车添加" data-add="wh-locations">
            <button class="btn btn-ghost" data-act="chip-add" data-kind="wh-locations">添加</button>
            <button class="btn btn-primary btn-sm" data-act="chip-save" data-kind="wh-locations">保存</button>
          </div>
          <div class="hint" style="margin-top:8px;color:var(--text-3)">删除仓库前需先清空该仓库下的物资和资产；新增仓库后可在「仓库分布图」中编辑其布局。</div>
        </div>
      </div>
      <div class="card full"><div class="card-head"><div class="card-title">${uiIcon('card')} 付款基础设置与部门管理</div><button class="btn btn-primary btn-sm" data-pay-action="settings">维护分类 / 部门 / 提醒天数</button></div><div class="card-body"><p class="muted">费用分类独立于库存分类。部门改名保留稳定关联；停用后历史记录保留。未来应付默认提醒 ${meta.paymentReminderDays || 7} 天。</p><div class="chip-box">${meta.departments.map(name => `<span class="chip">${esc(name)}</span>`).join('')}</div></div></div>
    </div>`;

  $('#set-company').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCompany(); });
  $('#set-warehouse').addEventListener('change', (e) => { S.settingsWarehouse = e.target.value; renderSettings(); });
}

async function saveCompany() {
  const v = $('#set-company').value.trim();
  if (!v) return toast('名称不能为空', 'warn');
  S.meta = await api('/api/meta', { method: 'PUT', body: JSON.stringify({ companyName: v }) });
  $('#companyName').textContent = S.meta.companyName;
  document.title = S.meta.companyName;
  toast('系统名称已保存');
}

/* ---------------- 元数据 ---------------- */
async function loadMeta() {
  if (S.meta) return S.meta;
  S.meta = await api('/api/meta');
  return S.meta;
}

/* ---------------- 全局事件 ---------------- */
function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

/* 搜索框绑定：防抖 + 重绘后恢复焦点/光标 + 中文输入法组合保护。
   模块搜索会重绘整个列表（含搜索框本身），且渲染是异步的（await 接口），
   必须等渲染真正完成后再恢复焦点，否则恢复的是即将被销毁的旧输入框。 */
function bindSearchInput(sel, setQ, render, ms = 300) {
  const el = $(sel);
  if (!el) return;
  let timer = null;
  let ime = false; // 中文输入法组合输入中
  const run = () => {
    if (ime) return;
    const pos = el.selectionStart === null ? el.value.length : el.selectionStart;
    setQ(el.value.trim());
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { await render(); } catch (err) { console.error(err); }
      const after = $(sel); // 重绘完成后的新输入框
      if (after) {
        after.focus();
        const p = Math.min(pos, after.value.length);
        try { after.setSelectionRange(p, p); } catch (e) { }
      }
    }, ms);
  };
  el.addEventListener('input', run);
  el.addEventListener('compositionstart', () => { ime = true; });
  el.addEventListener('compositionend', () => { ime = false; run(); });
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const id = el.dataset.id;
  const kind = el.dataset.kind;

  try {
    switch (act) {
      /* ---- 固定资产 ---- */
      case 'asset-add': await openAssetForm(null); break;
      case 'asset-edit': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (a) await openAssetForm(a); break;
      }
      case 'asset-issue': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (a) openIssueModal(a); break;
      }
      case 'asset-return': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (!a) break;
        openNoteModal(`归还资产 · ${a.code}`, `/api/assets/${a.id}/return`, a, '确认归还');
        break;
      }
      case 'asset-repair': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (!a) break;
        openNoteModal(`送修 · ${a.code}`, `/api/assets/${a.id}/repair`, a, '确认送修');
        break;
      }
      case 'asset-scrap': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (!a) break;
        if (await askConfirm(`确认将「<b>${esc(a.name)}</b>」报废？<br>报废后将从在用资产中移除，可通过“恢复在库”还原。`)) {
          await api(`/api/assets/${a.id}/scrap`, { method: 'POST', body: '{}' });
          toast('资产已报废', 'warn');
          renderAssets();
        }
        break;
      }
      case 'asset-restore': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (!a) break;
        if (await askConfirm(`确认将「<b>${esc(a.name)}</b>」恢复为在库状态？`)) {
          await api(`/api/assets/${a.id}/restore`, { method: 'POST', body: '{}' });
          toast('资产已恢复在库');
          renderAssets();
        }
        break;
      }
      case 'asset-del': {
        const list = await api('/api/assets');
        const a = list.find((x) => x.id === id);
        if (!a) break;
        if (await askConfirm(`确认删除资产「<b>${esc(a.name)}</b>」？<br>删除后无法恢复（流水仍会保留记录）。`)) {
          await api(`/api/assets/${a.id}`, { method: 'DELETE' });
          toast('资产已删除', 'warn');
          renderAssets();
        }
        break;
      }

      /* ---- 物资 ---- */
      case 'item-add': await openItemForm(null); break;
      case 'items-batch-mode': {
        S.selMode = true; // 进入多选模式，勾选后由选择栏选择批量入库 / 出库
        S.selItems.clear();
        renderItems();
        break;
      }
      case 'items-batch-in': {
        if (!S.selMode) { S.selMode = true; S.selItems.clear(); renderItems(); break; }
        if (!S.selItems.size) { toast('请先在表格里勾选要入库的物资（表头勾选框可全选）', 'warn'); break; }
        const list = await api('/api/items');
        const items = list.filter((i) => S.selItems.has(i.id));
        if (items.length) await openBatchQtyModal('in', items);
        break;
      }
      case 'items-batch-out': {
        if (!S.selMode) { S.selMode = true; S.selItems.clear(); renderItems(); break; }
        if (!S.selItems.size) { toast('请先在表格里勾选要出库的物资（表头勾选框可全选）', 'warn'); break; }
        const list = await api('/api/items');
        const items = list.filter((i) => S.selItems.has(i.id));
        if (items.length) await openBatchQtyModal('out', items);
        break;
      }
      case 'items-sel-clear': {
        S.selMode = false;
        S.selItems.clear();
        renderItems();
        break;
      }
      case 'item-edit': {
        const list = await api('/api/items');
        const it = list.find((x) => x.id === id);
        if (it) await openItemForm(it); break;
      }
      case 'item-stockin': {
        if (id) {
          const list = await api('/api/items');
          const it = list.find((x) => x.id === id);
          await openStockModal('in', it || null);
        } else {
          await openBatchPickFlow('in'); // 仪表盘快捷操作：多选入库
        }
        break;
      }
      case 'item-stockout': {
        if (id) {
          const list = await api('/api/items');
          const it = list.find((x) => x.id === id);
          await openStockModal('out', it || null);
        } else {
          await openBatchPickFlow('out'); // 仪表盘快捷操作：多选出库
        }
        break;
      }
      case 'stock-undo': await openStockUndo(id); break;
      case 'item-adjust': {
        const list = await api('/api/items');
        const it = list.find((x) => x.id === id);
        if (it) openAdjustModal(it); break;
      }
      case 'item-del': {
        const list = await api('/api/items');
        const it = list.find((x) => x.id === id);
        if (!it) break;
        if (await askConfirm(`确认删除物资「<b>${esc(it.name)}</b>」？<br>当前库存 ${it.stock} ${esc(it.unit)}，删除后流水仍会保留记录。`)) {
          await api(`/api/items/${it.id}`, { method: 'DELETE' });
          toast('物资已删除', 'warn');
          renderItems();
        }
        break;
      }

      /* ---- 入职 / 离职 ---- */
      case 'onboard-open': await openOnboardWizard(); break;
      case 'offboard-open': await openOffboardModal(); break;
      case 'gift-out': await openGiftModal(); break;

      /* ---- 导入 ---- */
      case 'assets-import': openImportModal('assets'); break;
      case 'items-import': openImportModal('items'); break;
      case 'contracts-import': openImportModal('contracts'); break;

      /* ---- 仓库分布图 ---- */
      case 'zone-open': openZoneModal(el.dataset.zone); break;
      case 'zone-up': zoneMove(el.dataset.zone, 'up'); break;
      case 'zone-down': zoneMove(el.dataset.zone, 'down'); break;
      case 'map-edit': S.mapEditing = true; renderMap(); break;
      case 'map-layout-save': {
        const meta = await loadMeta();
        const wh = activeWh(meta);
        const locs = new Set(whLocations(meta, wh));
        await api('/api/map-layout', { method: 'PUT', body: JSON.stringify({ warehouse: wh, layout: mapState.layout.filter((z) => locs.has(z.name)) }) });
        toast('仓库布局已保存');
        S.mapEditing = false;
        renderMap();
        break;
      }
      case 'map-layout-cancel': S.mapEditing = false; renderMap(); break;
      case 'map-warehouse': {
        S.warehouse = el.dataset.warehouse;
        localStorage.setItem('warehouse_active', S.warehouse);
        S.mapEditing = false;
        renderMap();
        break;
      }

      /* ---- 门禁实体卡 ---- */
      case 'card-add': await openCardForm(null); break;
      case 'card-edit': {
        const list = await api('/api/cards');
        const c = list.find((x) => x.id === id);
        if (c) await openCardForm(c); break;
      }
      case 'card-issue': {
        const list = await api('/api/cards');
        const c = list.find((x) => x.id === id);
        if (c) openCardStatusModal(c, 'issue'); break;
      }
      case 'card-return': {
        const list = await api('/api/cards');
        const c = list.find((x) => x.id === id);
        if (c) openCardStatusModal(c, 'return'); break;
      }
      case 'card-del': {
        const list = await api('/api/cards');
        const c = list.find((x) => x.id === id);
        if (!c) break;
        if (await askConfirm(`确认删除「<b>${esc(c.name)}</b>」的门禁卡记录（卡号 ${esc(c.cardNo)}）？<br>删除后无法恢复（流水仍会保留记录）。`)) {
          await api(`/api/cards/${c.id}`, { method: 'DELETE' });
          toast('门禁卡记录已删除', 'warn');
          renderCards();
        }
        break;
      }

      /* ---- 合同管理 ---- */
      case 'contract-add': await openContractForm(null); break;
      case 'contract-scan': await openContractScan(id); break;
      case 'contract-edit': {
        const list = await api('/api/contracts?archived=all');
        const c = list.find((x) => x.id === id);
        if (c) await openContractForm(c); break;
      }
      case 'contract-del': {
        const list = await api('/api/contracts?archived=all');
        const c = list.find((x) => x.id === id);
        if (!c) break;
        if (await askConfirm(`确认删除合同「<b>${esc(c.name)}</b>」（${esc(c.code)}）？<br>删除后无法恢复（流水仍会保留记录）。`)) {
          await api(`/api/contracts/${c.id}`, { method: 'DELETE' });
          toast('合同记录已删除', 'warn');
          renderContracts();
        }
        break;
      }

      /* ---- 设置 ---- */
      case 'save-company': await saveCompany(); break;
      case 'save-access': {
        const on = $('#set-access-on').checked;
        const pw = String($('#set-access-pw').value || '').trim();
        if (on && pw.length < 4) { toast('访问密码至少 4 位', 'warn'); break; }
        await api('/api/auth/password', { method: 'PUT', body: JSON.stringify({ enabled: on, password: pw }) });
        if (on && pw) { // 保存后自动用新密码登录本机，避免立即被踢出
          const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
          S.token = r.token;
          localStorage.setItem('warehouse_token', r.token);
        } else {
          S.token = '';
          localStorage.removeItem('warehouse_token');
        }
        toast(on ? '访问密码已开启' : '访问密码已关闭');
        renderSettings();
        break;
      }
      case 'logout': await doLogout(); break;
      case 'wh-add': {
        const m = openModal({
          title: '新增仓库',
          body: `
            <form>
              ${field('仓库名称', textInput('name', '', '如：行政仓库'), { req: true, hint: '新增后可在下方为该仓库添加库位分区' })}
              <div class="form-actions">
                <button type="button" class="btn btn-ghost" data-act="modal-close">取消</button>
                <button type="submit" class="btn btn-primary">创建仓库</button>
              </div>
            </form>`
        });
        bindForm(m, async (fd) => {
          const name = fd.get('name').trim();
          if (!name) throw new Error('仓库名称不能为空');
          const meta = await loadMeta();
          if (whList(meta).includes(name)) throw new Error('该仓库已存在');
          const whs = meta.warehouses.map((w) => ({ name: w.name, locations: w.locations.slice() }));
          whs.push({ name, locations: [] });
          S.meta = await api('/api/meta', { method: 'PUT', body: JSON.stringify({ warehouses: whs }) });
          S.settingsWarehouse = name;
          toast(`仓库「${name}」已创建`);
          renderSettings();
        });
        break;
      }
      case 'wh-del': {
        const meta = await loadMeta();
        if (whList(meta).length <= 1) { toast('至少保留一个仓库', 'warn'); break; }
        const name = S.settingsWarehouse;
        if (!(await askConfirm(`确认删除仓库「<b>${esc(name)}</b>」？<br>该仓库下的物资 / 资产需先转移或删除。`))) break;
        const whs = meta.warehouses.filter((w) => w.name !== name).map((w) => ({ name: w.name, locations: w.locations.slice() }));
        S.meta = await api('/api/meta', { method: 'PUT', body: JSON.stringify({ warehouses: whs }) });
        S.settingsWarehouse = whList(S.meta)[0];
        toast('仓库已删除', 'warn');
        renderSettings();
        break;
      }
      case 'chip-add': {
        const input = $(`[data-add="${kind}"]`);
        const val = input.value.trim();
        if (!val) return;
        const box = $(`[data-chips="${kind}"]`);
        box.insertAdjacentHTML('beforeend', `<span class="chip">${esc(val)}<button type="button" class="chip-x" data-act="chip-del" data-kind="${kind}" data-idx="-1">✕</button></span>`);
        input.value = '';
        input.focus();
        break;
      }
      case 'chip-del': {
        const box = $(`[data-chips="${kind}"]`);
        const chip = el.closest('.chip');
        if (chip) chip.remove();
        break;
      }
      case 'chip-save': {
        const box = $(`[data-chips="${kind}"]`);
        const items = $$('.chip', box).map((c) => c.childNodes[0].textContent.trim());
        if (kind === 'wh-locations') {
          const meta = await loadMeta();
          const whs = meta.warehouses.map((w) => (w.name === S.settingsWarehouse ? { name: w.name, locations: items } : { name: w.name, locations: w.locations.slice() }));
          S.meta = await api('/api/meta', { method: 'PUT', body: JSON.stringify({ warehouses: whs }) });
          toast('库位设置已保存');
        } else {
          S.meta = await api('/api/meta', { method: 'PUT', body: JSON.stringify({ [kind]: items }) });
          toast('设置已保存');
        }
        renderSettings();
        break;
      }
      case 'save-scan-dir': {
      const v = (($('#set-scan-dir') || {}).value || '').trim();
      S.meta = await api('/api/meta', { method: 'PUT', body: JSON.stringify({ contractFileDir: v }) });
      toast(v ? '扫描件目录已保存' : '已恢复默认扫描件目录');
      renderSettings();
      break;
    }
    case 'rescan-files': {
      await api('/api/contract-files?refresh=1');
      toast('已重新扫描扫描件目录');
      renderSettings();
      break;
    }
    case 'reset-data': {
        if (await askConfirm('确认清空<b>全部</b>资产、物资、门禁卡和流水数据？<br>分类、库位、部门等基础设置会保留。<span style="color:var(--red)">此操作不可撤销</span>，建议先下载备份。')) {
          await api('/api/reset', { method: 'POST', body: '{}' });
          toast('数据已清空', 'warn');
          router();
        }
        break;
      }

      /* ---- 其他 ---- */
      case 'set-user': openUserModal(); break;
      case 'theme-toggle': cycleTheme(); break;
      case 'modal-close': {
        const mask = el.closest('.modal-mask');
        if (mask) mask.remove();
        break;
      }
    }
  } catch (err) {
    toast(err.message, 'err');
  }
});

/* 恢复备份文件 */
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'backup-file') return;
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const oldBackup = !Object.hasOwn(data, 'paymentPlans') && !Object.hasOwn(data, 'expenseEntries');
    const currentPayables = await api('/api/payables');
    const removePayables = !!currentPayables.id && !Object.hasOwn(data, 'payableRegister');
    if (removePayables && !await askConfirm(`此备份早于待付款清单导入，不含当前 <b>${currentPayables.totalCount} 笔</b>待付款整理记录。继续恢复将<b>移除这份清单</b>，回到备份状态。请先下载当前完整备份。确认移除当前待付款清单并继续？`)) return;
    const message = oldBackup ? '这是旧版备份，不含付款计划和费用账单。恢复将替换资产、库存等原有台账；<b>保留当前全部付款计划、账单、防重复记录、费用分类、部门及其关联合同</b>。建议先下载当前完整备份。确认按此方式恢复？' : '将用此完整备份替换当前台账，包含付款计划、费用账单和付款历史。请先下载当前完整备份。确认恢复？';
    if (!await askConfirm(message)) return;
    await api('/api/backup', { method: 'POST', body: JSON.stringify({ database: data, financeRestoreMode: oldBackup ? 'preserve' : 'replace', ...(removePayables ? { payableRestoreMode: 'replace' } : {}) }) });
    toast('备份恢复成功');
    location.hash = '#/dashboard';
    router();
  } catch (err) {
    toast('恢复失败：' + err.message, 'err');
  } finally {
    e.target.value = '';
  }
});

/* 物资列表多选：勾选 / 全选（表头吸顶克隆与隐藏表头同步状态） */
document.addEventListener('change', (e) => {
  const t = e.target;
  if (!t || t.type !== 'checkbox') return;
  if (t.matches('.check-all')) {
    const on = t.checked;
    const list = $$('#content tbody .row-check');
    list.forEach((cb) => { cb.checked = on; });
    list.forEach((cb) => { if (on) S.selItems.add(cb.dataset.id); else S.selItems.delete(cb.dataset.id); });
    $$('.check-all').forEach((c) => { c.checked = on; });
    updateSelBar();
  } else if (t.matches('.row-check')) {
    const id = t.dataset.id;
    if (t.checked) S.selItems.add(id); else S.selItems.delete(id);
    const list = $$('#content tbody .row-check');
    const allOn = list.length > 0 && list.every((cb) => cb.checked);
    $$('.check-all').forEach((c) => { c.checked = allOn; });
    updateSelBar();
  }
});

/* ---------------- 初始化 ---------------- */
async function initApp() {
  const meta = await loadMeta();
  $('#companyName').textContent = meta.companyName;
  document.title = meta.companyName;
  $('#userChip span').textContent = S.user || '设置操作人';
  const info = await api('/api/info').catch(() => ({}));
  $('#environmentBanner').hidden = !info.isolated;
  router();
}
async function init() {
  applyTheme(); // 应用主题（登录页同样生效）
  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onScheme = () => { if ((S.theme || 'auto') === 'auto') applyTheme(); };
    if (mq.addEventListener) mq.addEventListener('change', onScheme);
    else if (mq.addListener) mq.addListener(onScheme);
  }
  $('#todayLabel').textContent = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
  window.addEventListener('hashchange', router);
  let st = null;
  try { st = await api('/api/auth/status'); } catch (e) { /* 服务未就绪时走末尾错误提示 */ }
  if (st && st.required && !S.token) { showLogin(); return; } // 开启访问密码且未登录：先登录
  await initApp();
}

init().catch((err) => {
  if (loginShown) return; // 已在登录界面，不覆盖
  $('#content').innerHTML = `<div class="empty"><div class="empty-icon">🔌</div><div class="empty-text">无法连接服务器：${esc(err.message)}<br><br>请确认已通过 <code>node server.js</code> 启动后端服务。</div></div>`;
});
