'use strict';
/* ============================================================
 * 挪瓦行政管理系统 - 后端服务（零依赖，仅用 Node 内置模块）
 * 功能：固定资产 / 物资耗材 / 门禁实体卡 / 出入库流水 / 分类、仓库库位、
 *       部门管理 / 仓库分布图布局 / 备份恢复 / 局域网共享。
 * 数据：JSON 文件持久化（data/db.json），原子写入。
 * 启动：node server.js   （默认端口 8090，占用时自动 +1 重试）
 * ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const zlib = require('zlib');
const finance = require('./payments');
const expenses = require('./expenses');
const stock = require('./stock');
const payables = require('./payables');

const ROOT = __dirname;
const DATA_DIR = process.env.WMS_DATA_DIR ? path.resolve(process.env.WMS_DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DEFAULT_PORT = 8090;

/* ---------------- 工具函数 ---------------- */

function uid() { return crypto.randomUUID(); }
function nowIso() { return new Date().toISOString(); }
function todayStr() { return finance.today(); }

function pad(n, w) { return String(n).padStart(w, '0'); }

function nextCode(prefix) {
  db.seq[prefix] = (db.seq[prefix] || 0) + 1;
  const year = new Date().getFullYear();
  return `${prefix}-${year}-${pad(db.seq[prefix], 4)}`;
}

function round2(n) {
  const v = Number(n);
  return isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

/* 访问密码：PBKDF2 加盐哈希；会话自动清理 */
function hashPassword(pw, salt) {
  return crypto.pbkdf2Sync(String(pw), salt, 10000, 32, 'sha256').toString('hex');
}
function trimSessions(acc) {
  const now = Date.now();
  for (const k of Object.keys(acc.sessions)) if (acc.sessions[k].exp < now) delete acc.sessions[k];
  const keys = Object.keys(acc.sessions);
  if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete acc.sessions[k];
}

function escapeCsv(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function getLanIps() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push({ name, address: ni.address });
    }
  }
  return out;
}

/* ---------------- 数据库（JSON 持久化） ---------------- */

function defaultMapLayout() {
  return [
    { name: '设备区', x: 40, y: 70, w: 260, h: 200 },
    { name: '物料区', x: 330, y: 70, w: 340, h: 200 },
    { name: '咖啡区', x: 700, y: 70, w: 260, h: 200 },
    { name: '保洁用品区', x: 40, y: 300, w: 260, h: 160 },
    { name: '酒类区', x: 330, y: 300, w: 165, h: 160 },
    { name: '办公室', x: 525, y: 300, w: 145, h: 160 },
    { name: '其他', x: 700, y: 300, w: 260, h: 160 },
    { name: '收发区', x: 40, y: 490, w: 360, h: 120 },
    { name: '发货暂存区', x: 430, y: 490, w: 530, h: 120 }
  ];
}

function seedDb() {
  const today = todayStr();
  const t = (d) => new Date(d).toISOString();

  const meta = {
    companyName: '挪瓦行政管理系统',
    assetCategories: ['笔记本电脑', '台式机', '显示器', '手机', '平板电脑', '配件', '办公设备', '咖啡设备', '家具', '其他设备'],
    itemCategories: ['办公用品', '保洁用品', '物料', '咖啡物料', '酒类', '其他耗材'],
    locations: ['设备区', '物料区', '咖啡区', '酒类区', '保洁用品区', '发货暂存区', '收发区', '办公室', '其他'],
    warehouses: [
      { name: '机房仓库', locations: ['设备区', '物料区', '咖啡区', '酒类区', '保洁用品区', '发货暂存区', '收发区', '办公室', '其他'] },
      { name: '行政仓库', locations: ['办公用品区', '保洁用品区', '档案区', '耗材区', '暂存区'] }
    ],
    departments: ['办公室', '财务部', '采购部', '仓储部', '销售部', '咖啡门店', '其他']
  };

  const assets = [
    { id: uid(), code: 'GD-2025-0001', name: '联想 ThinkPad X1 笔记本电脑', warehouse: '机房仓库', category: '笔记本电脑', assetType: 'Windows 普通版', assetNo: '', model: 'ThinkPad X1 Carbon Gen12', serialNo: 'PF3X1234', location: '办公室', status: '已领用', custodian: '王芳', department: '财务部', city: '', supplierCode: '', purchaseDate: '2024-03-15', inUseDate: '', purchasePrice: 12999, supplier: '联想官方旗舰店', note: '财务专用机', issueDate: '2024-04-01', createdAt: t('2024-03-15T10:00:00Z') }
  ];

  const items = [
    { id: uid(), code: 'WZ-2025-0001', name: 'A4 复印纸（70g）', warehouse: '机房仓库', category: '办公用品', spec: '500张/包，5包/箱', unit: '箱', stock: 12, minStock: 5, location: '物料区', supplier: '得力', note: '', createdAt: t('2025-01-05T10:00:00Z') }
  ];

  const records = [
    { id: uid(), time: t('2025-02-10T09:00:00Z'), kind: 'stock', type: '入库', refId: items[0].id, refCode: items[0].code, refName: items[0].name, qty: 12, operator: '赵敏', department: '', supplier: '得力', note: '初始库存' }
  ];

  return { meta, assets, items, cards: [], contracts: [], records, mapLayout: { '机房仓库': defaultMapLayout(), '行政仓库': [] }, seq: { GD: 1, WZ: 1, RC: 1, MK: 0, NWA: 0 } };
}

/* 数据归一化：兼容旧版本备份 / 缺字段数据 */
function normalizeDb(d) {
  if (!Array.isArray(d.cards)) d.cards = [];
  if (!Array.isArray(d.contracts)) d.contracts = [];
  if (!d.meta) d.meta = {};
  // 访问密码配置（默认关闭）
  if (!d.access || typeof d.access !== 'object') {
    d.access = { enabled: false, salt: '', hash: '', sessions: {} };
  } else {
    d.access.enabled = !!d.access.enabled;
    d.access.salt = d.access.salt || '';
    d.access.hash = d.access.hash || '';
    d.access.sessions = d.access.sessions || {};
  }
  if (!Array.isArray(d.meta.warehouses) || !d.meta.warehouses.length) {
    d.meta.warehouses = [{ name: '机房仓库', locations: Array.isArray(d.meta.locations) ? d.meta.locations : [] }];
  }
  for (const w of d.meta.warehouses) {
    if (!w || typeof w.name !== 'string' || !w.name.trim()) continue;
    if (!Array.isArray(w.locations)) w.locations = [];
  }
  d.meta.warehouses = d.meta.warehouses.filter((w) => w && w.name && w.name.trim());
  if (!d.meta.warehouses.length) d.meta.warehouses = [{ name: '机房仓库', locations: [] }];
  if (!Array.isArray(d.meta.locations)) d.meta.locations = d.meta.warehouses.flatMap((w) => w.locations);
  const firstWh = d.meta.warehouses[0].name;
  if (!d.mapLayout || typeof d.mapLayout !== 'object' || Array.isArray(d.mapLayout)) {
    d.mapLayout = Array.isArray(d.mapLayout) ? { [firstWh]: d.mapLayout } : {};
  }
  for (const w of d.meta.warehouses) {
    if (!Array.isArray(d.mapLayout[w.name])) d.mapLayout[w.name] = [];
  }
  for (const i of (d.items || [])) if (!i.warehouse) i.warehouse = firstWh;
  for (const a of (d.assets || [])) if (!a.warehouse) a.warehouse = firstWh;
  return finance.normalize(d);
}

function isWarehouse(name) {
  return db.meta.warehouses.some((w) => w.name === name);
}

/* 默认仓库名：取第一个仓库，兜底「机房仓库」 */
function defaultWhName() {
  const w = db.meta.warehouses[0];
  return (w && w.name) || '机房仓库';
}

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.assets) && Array.isArray(parsed.items)) {
        const normalized = normalizeDb(parsed);
        finance.validateFinance(normalized);
        return normalized;
      }
      throw new Error('台账根结构无效');
    }
  } catch (e) {
    console.error('[ERROR] 读取数据库失败，已停止启动，原数据文件未覆盖：', e.message);
    throw e;
  }
  const fresh = normalizeDb(seedDb());
  saveDb(fresh);
  return fresh;
}

function saveDb(data) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

let db = loadDb();

function persist() { saveDb(db); }

function logRecord(r) {
  r.id = uid();
  r.time = r.time || nowIso();
  db.records.unshift(r);
  db.seq.RC = (db.seq.RC || 0) + 1;
  if (db.records.length > 5000) db.records.length = 5000;
  persist();
}

/* ---------------- 请求处理 ---------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function sendError(res, code, message) {
  sendJson(res, code, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 50 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function parsePath(url) {
  const u = new URL(url, 'http://localhost');
  const parts = u.pathname.split('/').filter(Boolean);
  const query = Object.fromEntries(u.searchParams);
  return { parts, query };
}

function matchAssets(p) { return p[0] === 'api' && p[1] === 'assets'; }
function matchItems(p) { return p[0] === 'api' && p[1] === 'items'; }


/* ---------------- 核心业务逻辑 ---------------- */

function getAssetById(id) { return db.assets.find((a) => a.id === id); }
function getItemById(id) { return db.items.find((i) => i.id === id); }
function getContractById(id) { return db.contracts.find((c) => c.id === id); }

/* ---------------- Excel(xlsx) 最小读写（零依赖） ---------------- */

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  return (crc ^ -1) >>> 0;
}

function zipStore(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const comp = zlib.deflateRawSync(e.data);
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0x0021, 10); lh.writeUInt16LE(0x0021, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    parts.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0x0021, 12); ch.writeUInt16LE(0x0021, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += 30 + name.length + comp.length;
  }
  const cdSize = central.reduce((s, buf) => s + buf.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, ...central, eocd]);
}

function colName(i) {
  let s = '';
  i++;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}
function colIndex(ref) {
  let n = 0;
  for (const ch of String(ref)) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function xmlUnescape(s) {
  return String(s)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function buildXlsx(sheets) {
  const entries = [];
  entries.push({ name: '[Content_Types].xml', data: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`, 'utf8') });
  entries.push({ name: '_rels/.rels', data: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`, 'utf8') });
  entries.push({ name: 'xl/workbook.xml', data: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((_, i) => `<sheet name="${xmlEscape(sheets[i].name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`, 'utf8') });
  entries.push({ name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('\n')}
<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`, 'utf8') });
  entries.push({ name: 'xl/styles.xml', data: Buffer.from(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>
</styleSheet>`, 'utf8') });
  sheets.forEach((sh, i) => {
    const cols = sh.rows[0] ? sh.rows[0].length : 1;
    const body = sh.rows.map((row, r) => {
      const cells = [];
      for (let c = 0; c < cols; c++) {
        const v = row[c] === undefined || row[c] === null ? '' : String(row[c]);
        const ref = colName(c) + (r + 1);
        if (v === '') { cells.push(`<c r="${ref}"/>`); continue; }
        if (/^-?\d+(\.\d+)?$/.test(v)) cells.push(`<c r="${ref}"><v>${v}</v></c>`);
        else cells.push(`<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(v)}</t></is></c>`);
      }
      return `<row r="${r + 1}">${cells.join('')}</row>`;
    }).join('');
    entries.push({ name: `xl/worksheets/sheet${i + 1}.xml`, data: Buffer.from(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`, 'utf8') });
  });
  return zipStore(entries);
}

function parseXlsx(buf) {
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const eocdPos = buf.lastIndexOf(sig);
  if (eocdPos < 0) throw new Error('不是有效的 xlsx 文件');
  const total = buf.readUInt16LE(eocdPos + 10);
  let cdOff = buf.readUInt32LE(eocdPos + 16);
  const entries = [];
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(cdOff) !== 0x02014b50) break;
    const nameLen = buf.readUInt16LE(cdOff + 28);
    const extraLen = buf.readUInt16LE(cdOff + 30);
    const commentLen = buf.readUInt16LE(cdOff + 32);
    const lho = buf.readUInt32LE(cdOff + 42);
    entries.push({ name: buf.toString('utf8', cdOff + 46, cdOff + 46 + nameLen), lho });
    cdOff += 46 + nameLen + extraLen + commentLen;
  }
  const readEntry = (n) => {
    const e = entries.find((x) => x.name === n);
    if (!e) return null;
    const compSize = buf.readUInt32LE(e.lho + 18);
    const method = buf.readUInt16LE(e.lho + 8);
    const nameLen = buf.readUInt16LE(e.lho + 26);
    const data = buf.slice(e.lho + 30 + nameLen, e.lho + 30 + nameLen + compSize);
    return method === 8 ? zlib.inflateRawSync(data) : data;
  };
  const shared = [];
  const ssXml = readEntry('xl/sharedStrings.xml');
  if (ssXml) {
    const m = ssXml.toString('utf8');
    const re = /<si>([\s\S]*?)<\/si>/g;
    let mm;
    while ((mm = re.exec(m))) {
      shared.push((mm[1].match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((x) => x.replace(/<t[^>]*>/, '').replace(/<\/t>/, '')).map(xmlUnescape).join(''));
    }
  }
  const sheetXml = readEntry('xl/worksheets/sheet1.xml');
  if (!sheetXml) throw new Error('xlsx 缺少工作表');
  const rows = [];
  const s = sheetXml.toString('utf8');
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(s))) {
    const cells = [];
    const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cRe.exec(rm[1]))) {
      const attrs = cm[1];
      const ref = (attrs.match(/r="([A-Z]+)\d+"/) || [])[1] || '';
      const t = (attrs.match(/t="([^"]+)"/) || [])[1] || '';
      const inner = cm[2] || '';
      let val = '';
      if (t === 's') {
        val = shared[Number((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '0')] || '';
      } else if (t === 'inlineStr' || t === 'str') {
        val = xmlUnescape((inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
      } else {
        val = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '';
      }
      cells.push({ ref, val });
    }
    const row = [];
    let lastIdx = -1;
    for (const c of cells) {
      const ci = c.ref ? colIndex(c.ref) : lastIdx + 1;
      lastIdx = ci;
      while (row.length < ci) row.push('');
      row[ci] = c.val;
    }
    rows.push(row);
  }
  return rows;
}

/* ---------------- CSV 解析 ---------------- */

function parseCsv(text) {
  const rows = [];
  let row = [], cur = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function decodeCsvBuf(buf) {
  let txt = buf.toString('utf8');
  if (txt.includes('\uFFFD')) {
    try { txt = new TextDecoder('gbk').decode(buf); } catch (e) { /* 保持 UTF-8 结果 */ }
  }
  if (txt.charCodeAt(0) === 0xFEFF) txt = txt.slice(1);
  return parseCsv(txt);
}

/* ---------------- 导入映射 ---------------- */

const ASSET_STATUSES = ['在库', '已领用', '维修中', '闲置', '盘亏', '已报废'];

function assetCategoryFromName(name) {
  const n = String(name || '').toLowerCase();
  const rules = [
    ['笔记本电脑', ['笔记本', 'thinkpad', 'macbook', 'matebook', '小新', '拯救者', 'surface', 'yoga', '便携']],
    ['显示器', ['显示器', '显示屏', 'monitor', 'lcd', 'led屏']],
    ['台式机', ['台式', '主机', 'desktop', '工作站', '一体机', '服务器']],
    ['手机', ['手机', 'iphone', 'phone', '华为', '荣耀', '小米', 'oppo', 'vivo']],
    ['平板', ['平板', 'ipad', 'tablet']],
    ['配件', ['配件', '鼠标', '键盘', '耳机', '摄像头', '扩展坞', '电源', '适配器', '转接', '打印', '投影']]
  ];
  for (const [cat, kws] of rules) if (kws.some((k) => n.includes(k))) return cat;
  return '其他';
}

function excelDateToStr(v) {
  const n = Number(v);
  if (!isFinite(n) || n < 1000 || n > 100000) return String(v);
  const d = new Date(Math.round((n - 25569) * 86400000));
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

function headerIdx(header, names) {
  return header.findIndex((h) => names.includes(h));
}

function importItems(rows, errors) {
  const header = rows[0].map((h) => String(h).trim().replace(/[＊*]/g, ''));
  const iName = headerIdx(header, ['名称', '物资名称']);
  const iCat = headerIdx(header, ['分类', '类别']);
  const iSpec = headerIdx(header, ['规格']);
  const iUnit = headerIdx(header, ['单位']);
  const iStock = headerIdx(header, ['当前库存', '库存', '数量']);
  const iMin = headerIdx(header, ['库存下限', '预警线', '下限']);
  const iWh = headerIdx(header, ['仓库']);
  const iLoc = headerIdx(header, ['库位', '位置']);
  const iSup = headerIdx(header, ['供应商']);
  const iNote = headerIdx(header, ['备注']);
  const seen = new Set(db.items.map((i) => i.name));
  const imported = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const get = (i) => (i >= 0 && row[i] !== undefined ? String(row[i]).trim() : '');
    const name = get(iName);
    if (!name) { errors.push(`第 ${r + 1} 行：名称为空`); continue; }
    if (seen.has(name)) { errors.push(`第 ${r + 1} 行：「${name}」已存在同名物资，跳过`); continue; }
    const stock = iStock >= 0 ? Number(get(iStock)) : 0;
    if (iStock >= 0 && get(iStock) !== '' && !isFinite(stock)) { errors.push(`第 ${r + 1} 行：「${name}」库存不是有效数字`); continue; }
    const wh = get(iWh) || defaultWhName();
    if (!isWarehouse(wh)) { errors.push(`第 ${r + 1} 行：「${name}」仓库「${wh}」不存在（可用：${db.meta.warehouses.map((w) => w.name).join('、')}）`); continue; }
    const item = {
      id: uid(),
      code: nextCode('WZ'),
      name,
      warehouse: wh,
      category: get(iCat) || '其他耗材',
      spec: get(iSpec),
      unit: get(iUnit) || '件',
      stock: Math.max(0, Number(stock) || 0),
      minStock: Math.max(0, Number(get(iMin)) || 0),
      location: get(iLoc) || '其他',
      supplier: get(iSup),
      note: get(iNote),
      createdAt: nowIso()
    };
    db.items.unshift(item);
    seen.add(name);
    imported.push(item);
  }
  return imported;
}

function importAssets(rows, errors) {
  const header = rows[0].map((h) => String(h).trim().replace(/[＊*]/g, ''));
  const iName = headerIdx(header, ['名称', '资产名称']);
  const iCat = headerIdx(header, ['分类', '类别']);
  const iType = headerIdx(header, ['类型', '资产类型']);
  const iModel = headerIdx(header, ['型号', '规格']);
  const iSn = headerIdx(header, ['序列号', '机身序列号']);
  const iAssetNo = headerIdx(header, ['资产编号', '台账编号']);
  const iCode = headerIdx(header, ['编号', '资产代码']);
  const iStatus = headerIdx(header, ['状态']);
  const iCust = headerIdx(header, ['领用人', '保管人', '负责人']);
  const iDept = headerIdx(header, ['部门', '使用部门']);
  const iCity = headerIdx(header, ['城市']);
  const iWh = headerIdx(header, ['仓库']);
  const iLoc = headerIdx(header, ['库位', '位置']);
  const iPurDate = headerIdx(header, ['购置日期', '采购日期', '购置时间']);
  const iInUse = headerIdx(header, ['实际入库日期', '入库日期']);
  const iPrice = headerIdx(header, ['购置金额(元)', '购置金额', '采购金额', '金额', '价格']);
  const iSup = headerIdx(header, ['供应商']);
  const iSupCode = headerIdx(header, ['供应商编码']);
  const iNote = headerIdx(header, ['备注']);
  const imported = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const get = (i) => (i >= 0 && row[i] !== undefined ? String(row[i]).trim() : '');
    const name = get(iName);
    if (!name) { errors.push(`第 ${r + 1} 行：名称为空`); continue; }
    const status = get(iStatus) || '在库';
    if (!ASSET_STATUSES.includes(status)) { errors.push(`第 ${r + 1} 行：「${name}」状态「${status}」无效（可用：在库/已领用/维修中/闲置/盘亏/已报废）`); continue; }
    const wh = get(iWh) || defaultWhName();
    if (!isWarehouse(wh)) { errors.push(`第 ${r + 1} 行：「${name}」仓库「${wh}」不存在`); continue; }
    let code = get(iCode);
    if (code && (db.assets.some((a) => a.code === code) || imported.some((a) => a.code === code))) {
      errors.push(`第 ${r + 1} 行：「${name}」编号 ${code} 已存在，已改用自动编号`);
      code = '';
    }
    const asset = {
      id: uid(),
      code: code || nextCode('GD'),
      name,
      warehouse: wh,
      category: get(iCat) || assetCategoryFromName(name),
      assetType: get(iType),
      assetNo: get(iAssetNo),
      model: get(iModel),
      serialNo: get(iSn),
      location: get(iLoc) || '其他',
      status,
      custodian: get(iCust),
      department: get(iDept),
      city: get(iCity),
      purchaseDate: excelDateToStr(get(iPurDate)),
      inUseDate: excelDateToStr(get(iInUse)),
      purchasePrice: round2(get(iPrice)),
      supplier: get(iSup),
      supplierCode: get(iSupCode),
      note: get(iNote),
      issueDate: '',
      createdAt: nowIso()
    };
    db.assets.unshift(asset);
    imported.push(asset);
  }
  return imported;
}

/* ---------------- 合同台账导入 ---------------- */

/* 合同表头别名（甲方单位名称 / 上海力醒 等按台账习惯容错） */
const CONTRACT_IMPORT_COLS = [
  ['code', ['合同编号', '编号', '合同号']],
  ['signDate', ['签订日期', '签署日期', '签约日期']],
  ['name', ['合同名称', '合同名', '名称']],
  ['type', ['合同类型', '类型']],
  ['partyA', ['甲方单位名称', '甲方单位', '甲方名称', '甲方']],
  ['partyB', ['乙方单位名称', '乙方单位', '乙方名称', '乙方']],
  ['content', ['合同内容', '内容']],
  ['startDate', ['合同起始日期', '起始日期', '合同开始日期', '开始日期']],
  ['endDate', ['合同终止日期', '终止日期', '合同结束日期', '结束日期', '到期日期']],
  ['amount', ['合同总金额(大致金额)', '合同总金额', '合同金额', '总金额', '金额']],
  ['copies', ['合同份数', '份数']],
  ['contact', ['联系人', '联系人姓名']],
  ['phone', ['联系电话', '电话', '联系方式']],
  ['status', ['合同履行情况', '履行情况', '合同状态']],
  ['note', ['备注', '说明']]
];

function normHeaderText(v) {
  return String(v == null ? '' : v)
    .replace(/[\s\u3000]+/g, '')
    .replace(/（/g, '(').replace(/）/g, ')')
    .replace(/[＊*]/g, '');
}

/* 列 → 字段映射：先精确匹配，再用「包含」补齐未识别字段（避免「甲方单位名称」被误判为「名称」） */
function contractHeaderMap(row) {
  const header = (row || []).map(normHeaderText);
  const map = {};
  const used = new Set();
  header.forEach((h, idx) => {
    if (!h) return;
    for (const [field, aliases] of CONTRACT_IMPORT_COLS) {
      if (map[field] !== undefined) continue;
      if (aliases.some((a) => normHeaderText(a) === h)) { map[field] = idx; used.add(idx); return; }
    }
  });
  for (const [field, aliases] of CONTRACT_IMPORT_COLS) {
    if (map[field] !== undefined) continue;
    for (let idx = 0; idx < header.length; idx++) {
      if (!header[idx] || used.has(idx)) continue;
      if (aliases.some((a) => header[idx].includes(normHeaderText(a)))) { map[field] = idx; used.add(idx); break; }
    }
  }
  return map;
}

/* 表头可能不在第 1 行（合同台账前面有标题行、说明行），取匹配列数最多的一行 */
function findContractHeaderRow(rows) {
  let best = { idx: -1, score: 0, map: {} };
  const limit = Math.min(rows.length, 20);
  for (let i = 0; i < limit; i++) {
    const map = contractHeaderMap(rows[i]);
    const score = Object.keys(map).length;
    if (score > best.score) best = { idx: i, score, map };
  }
  return best;
}

function impDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^\d+(\.\d+)?$/.test(s)) {
    if (/^\d{8}$/.test(s)) {
      const y = Number(s.slice(0, 4));
      if (y >= 1900 && y <= 2100) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    }
    const n = Number(s);
    if (n > 20000 && n < 80000) return excelDateToStr(n);   // Excel 日期序列号
    return '';
  }
  const t = s.replace(/[年月]/g, '-').replace(/日/g, '').replace(/[./]/g, '-').trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  return m ? `${m[1]}-${pad(m[2], 2)}-${pad(m[3], 2)}` : '';
}

function impText(v) {
  const s = String(v == null ? '' : v).trim();
  return s === '/' ? '' : s;
}

/* 台账约定：「上海力醒」=「上海力醒科技有限公司」 */
function impParty(v) {
  const s = impText(v);
  return s === '上海力醒' ? '上海力醒科技有限公司' : s;
}

function impAmount(v) {
  const s = String(v == null ? '' : v).trim().replace(/[¥￥,\s元]/g, '');
  if (!s || s === '/' || s === '-' || s === '—') return null;
  const n = Number(s);
  return isFinite(n) ? round2(n) : null;
}

function impInt(v) {
  const n = parseInt(String(v == null ? '' : v).replace(/[^\d]/g, ''), 10);
  return isFinite(n) && n > 0 ? n : 0;
}

function maxContractNo() {
  let max = Number(db.seq.NWA) || 0;
  for (const c of db.contracts) {
    const m = /^NWA(\d+)$/i.exec(String(c.code || ''));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return max;
}

/* opts.update = true 时，编号已存在的合同用表格内容覆盖更新（默认跳过） */
function importContracts(rows, errors, opts) {
  const update = !!(opts && opts.update);
  const hdr = findContractHeaderRow(rows);
  if (hdr.idx < 0 || hdr.score < 2 || hdr.map.name === undefined) {
    errors.push('未识别到合同表头行，请确认表格中包含「合同名称」「合同编号」等列名（前面可以有标题行或说明行）');
    return { imported: [], updated: 0, skipped: 0 };
  }
  const map = hdr.map;
  const imported = [];
  const updatedList = [];
  const dupCodes = [];
  let failed = 0;
  const byCode = new Map(db.contracts.map((c) => [String(c.code).toUpperCase(), c]));
  let nextNo = maxContractNo();

  for (let r = hdr.idx + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    if (!row.some((v) => String(v == null ? '' : v).trim() !== '')) continue;   // 空行
    const get = (f) => (map[f] === undefined || row[map[f]] === undefined ? '' : String(row[map[f]]).trim());
    const present = (f) => map[f] !== undefined;
    const name = get('name');
    if (!name) { errors.push(`第 ${r + 1} 行：合同名称不能为空`); failed++; continue; }

    let code = get('code').toUpperCase();
    if (code && !/^NWA\d+$/.test(code)) {
      errors.push(`第 ${r + 1} 行：「${name}」的合同编号「${code}」格式不正确（需 NWA + 数字）`);
      failed++;
      continue;
    }
    // 终止日期允许是「自动续期」等文字，可解析的日期统一格式
    const endRaw = impText(get('endDate'));
    const statusRaw = impText(get('status'));
    const data = {
      name,
      type: get('type') || '其他',
      partyA: impParty(get('partyA')),
      partyB: impParty(get('partyB')),
      content: impText(get('content')),
      signDate: impDate(get('signDate')),
      startDate: impDate(get('startDate')),
      endDate: endRaw ? (impDate(endRaw) || endRaw) : '',
      amount: impAmount(get('amount')),
      copies: impInt(get('copies')),
      contact: impText(get('contact')),
      phone: impText(get('phone')),
      status: statusRaw === '正常' ? '正常履行' : (statusRaw || '正常履行'),
      note: impText(get('note'))
    };

    if (code && byCode.has(code)) {
      if (!update) { dupCodes.push(code); continue; }
      // 更新模式：只覆盖本次表格里确实存在的列，避免把未填写的字段清空
      const patch = {};
      for (const k of Object.keys(data)) if (present(k)) patch[k] = data[k];
      patch.name = name;
      if (Object.hasOwn(patch, 'amount') && patch.amount !== byCode.get(code).amount) {
        patch.amountDecimal = patch.amount == null ? '' : String(patch.amount);
        patch.amountMinor = null; patch.currency = ''; patch.currencyVerified = false;
      }
      Object.assign(byCode.get(code), patch);
      updatedList.push(byCode.get(code));
      continue;
    }
    if (!code) {
      do { nextNo++; } while (byCode.has('NWA' + pad(nextNo, 3)));
      code = 'NWA' + pad(nextNo, 3);
    }
    const contract = Object.assign({ id: uid(), code, createdAt: data.signDate ? new Date(data.signDate + 'T00:00:00').toISOString() : nowIso() }, data);
    db.contracts.push(contract);
    byCode.set(code, contract);
    imported.push(contract);
  }

  if (dupCodes.length) {
    const shown = dupCodes.slice(0, 8).join('、');
    errors.push(`编号已存在，跳过 ${dupCodes.length} 条：${shown}${dupCodes.length > 8 ? ' 等' : ''}（如需覆盖，请勾选“更新已存在的合同”）`);
  }
  if (imported.length) db.seq.NWA = Math.max(Number(db.seq.NWA) || 0, maxContractNo());
  return { imported, updated: updatedList.length, skipped: dupCodes.length + failed };
}

/* ---------------- 合同管理 ---------------- */

const CONTRACT_STATUSES = ['正常履行', '到期终止', '提前终止', '到期续签', '一次性合同'];

function parseDateStr(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/* 本地日期（避免 UTC 跨日偏差） */
function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
}

/* 距今天数：dateStr 为 null 返回 null */
function daysUntil(dateStr) {
  const t = parseDateStr(dateStr);
  if (!t) return null;
  return Math.round((new Date(t + 'T00:00:00') - new Date(localToday() + 'T00:00:00')) / 86400000);
}

/* 到期状态推导：
 * 台账状态非「正常履行」时直接采用；「正常履行」按终止日期推导
 * 已到期 / 即将到期(≤90天) / 履行中 / 长期有效（终止日期为空或为“自动续期”等文本） */
function contractLife(c) {
  if (c.status !== '正常履行') return { label: c.status, days: null };
  const days = daysUntil(c.endDate);
  if (days === null) return { label: '长期有效', days: null };
  if (days < 0) return { label: '已到期', days };
  if (days <= 90) return { label: '即将到期', days };
  return { label: '履行中', days };
}

/* 新合同编号：NWA + 现有最大序号 + 1（如 NWA126） */
function nextContractCode() {
  let max = Number(db.seq.NWA) || 0;
  for (const c of db.contracts) {
    const m = /^NWA(\d+)$/i.exec(String(c.code || ''));
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  db.seq.NWA = max;
  return `NWA${pad(max + 1, 3)}`;
}

function contractStats() {
  const total = db.contracts.length;
  let active = 0, expiring = 0, expiredOpen = 0, longTerm = 0, knownAmount = 0;
  const upcoming = [];
  for (const c of db.contracts) {
    const life = contractLife(c);
    if (life.label === '履行中' || life.label === '长期有效') active++;
    if (life.label === '长期有效') longTerm++;
    if (life.label === '即将到期') {
      expiring++;
      upcoming.push({ id: c.id, code: c.code, name: c.name, type: c.type, partyB: c.partyB, endDate: c.endDate, days: life.days, expired: false });
    } else if (life.label === '已到期') {
      expiredOpen++;
      upcoming.push({ id: c.id, code: c.code, name: c.name, type: c.type, partyB: c.partyB, endDate: c.endDate, days: life.days, expired: true });
    }
    if (c.amountMinor != null && c.currencyVerified) {
      knownAmount++;
    }
  }
  upcoming.sort((a, b) => (a.expired !== b.expired ? (a.expired ? -1 : 1) : a.days - b.days));
  return {
    total, active, expiring, expiredOpen, longTerm,
    totalAmount: null, // 旧单一币种合计已停用；币种不明和多币种不得直接相加。
    knownAmount,
    upcoming: upcoming.slice(0, 8)
  };
}

/* ---------------- 合同扫描件（附件） ---------------- */

const SCAN_EXT = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];
const SCAN_MIME = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

/* 扫描件目录：优先 db.meta.contractFileDir（可在基础设置里改）→ 环境变量 → 项目同级的「合同」目录 */
function contractFilesDir() {
  const custom = (db.meta && db.meta.contractFileDir) ? String(db.meta.contractFileDir).trim() : '';
  if (custom) return path.resolve(custom);
  if (process.env.CONTRACT_FILES_DIR) return path.resolve(process.env.CONTRACT_FILES_DIR);
  return path.resolve(ROOT, '..', '合同');
}

let scanCache = { ts: 0, dir: '', index: null };

/* 扫描目录建立索引：文件名中出现的第一个 NWA+数字 作为合同编号 */
function scanFilesIndex(force) {
  const dir = contractFilesDir();
  const now = Date.now();
  if (!force && scanCache.index && scanCache.dir === dir && now - scanCache.ts < 5000) return scanCache.index;
  const index = { dir, exists: false, error: '', files: [], byCode: {} };
  try {
    if (fs.existsSync(dir)) {
      index.exists = true;
      for (const name of fs.readdirSync(dir)) {
        const ext = path.extname(name).toLowerCase();
        if (!SCAN_EXT.includes(ext)) continue;
        let st;
        try { st = fs.statSync(path.join(dir, name)); } catch (e) { continue; }
        if (!st.isFile()) continue;
        const m = /NWA\s*0*(\d+)/i.exec(name);
        const code = m ? 'NWA' + pad(parseInt(m[1], 10), 3) : '';
        const file = { name, size: st.size, mtime: st.mtimeMs, ext, code };
        index.files.push(file);
        if (code) (index.byCode[code] = index.byCode[code] || []).push(file);
      }
      index.files.sort((a, b) => a.name.localeCompare(b.name, 'zh'));
      for (const k of Object.keys(index.byCode)) index.byCode[k].sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    } else {
      index.error = '扫描件目录不存在';
    }
  } catch (e) {
    index.error = '读取目录失败：' + e.message;
  }
  scanCache = { ts: now, dir, index };
  return index;
}

/* 某合同的扫描件 = 按编号自动匹配 + 手工关联（contract.scanFiles） */
function contractFilesOf(contract, index) {
  const idx = index || scanFilesIndex();
  const code = String(contract.code || '').toUpperCase();
  const out = [];
  const seen = new Set();
  for (const f of (idx.byCode[code] || [])) {
    out.push({ name: f.name, size: f.size, mtime: f.mtime, ext: f.ext, auto: true });
    seen.add(f.name);
  }
  for (const name of (Array.isArray(contract.scanFiles) ? contract.scanFiles : [])) {
    if (seen.has(name)) continue;
    const f = idx.files.find((x) => x.name === name);
    if (f) { out.push({ name: f.name, size: f.size, mtime: f.mtime, ext: f.ext, auto: false }); seen.add(name); }
  }
  return out;
}

/* 输出扫描件：校验访问权限（必须是该合同的扫描件），支持 Range 请求 */
function sendScanFile(req, res, contract, name, download) {
  const index = scanFilesIndex();
  const dir = index.dir;
  if (!name) return sendError(res, 400, '缺少文件名');
  const allowed = contractFilesOf(contract, index).some((f) => f.name === name);
  if (!allowed) return sendError(res, 404, '未找到该合同的扫描件');
  const full = path.resolve(dir, name);
  if (full !== path.resolve(dir, path.basename(name)) || !full.startsWith(path.resolve(dir) + path.sep)) {
    return sendError(res, 403, '禁止访问');
  }
  let st;
  try { st = fs.statSync(full); } catch (e) { return sendError(res, 404, '扫描件文件不存在'); }
  const ext = path.extname(full).toLowerCase();
  const headers = {
    'Content-Type': SCAN_MIME[ext] || 'application/octet-stream',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=120'
  };
  const range = req.headers.range;
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(String(range).trim()) : null;
  if (m) {
    let start = m[1] === '' ? null : parseInt(m[1], 10);
    let end = m[2] === '' ? null : parseInt(m[2], 10);
    if (start === null && end !== null) { start = Math.max(0, st.size - end); end = st.size - 1; }
    if (start === null) start = 0;
    if (end === null || end >= st.size) end = st.size - 1;
    if (!isFinite(start) || start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    headers['Content-Length'] = end - start + 1;
    res.writeHead(206, headers);
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  return fs.createReadStream(full).pipe(res);
}

function buildOverview() {
  const lowItems = db.items
    .filter((i) => i.stock <= i.minStock)
    .sort((a, b) => a.stock - b.stock);

  const todayKey = todayStr();
  const monthKey = todayKey.slice(0, 7);
  const effective = db.records.filter(r => !r.reversedBy && !r.reversalOf);
  const inMonth = effective.filter((r) => stock.recordDate(r).slice(0, 7) === monthKey);
  const inToday = effective.filter((r) => stock.recordDate(r) === todayKey);
  const isStockOut = (r) => r.kind === 'stock' && ['出库', '申领', '发放'].includes(r.type);

  return {
    assets: {
      total: db.assets.length,
      byStatus: {
        '在库': db.assets.filter((a) => a.status === '在库').length,
        '已领用': db.assets.filter((a) => a.status === '已领用').length,
        '维修中': db.assets.filter((a) => a.status === '维修中').length,
        '闲置': db.assets.filter((a) => a.status === '闲置').length,
        '盘亏': db.assets.filter((a) => a.status === '盘亏').length,
        '已报废': db.assets.filter((a) => a.status === '已报废').length
      },
      totalValue: round2(db.assets.filter((a) => a.status !== '已报废' && a.status !== '盘亏').reduce((s, a) => s + Number(a.purchasePrice || 0), 0))
    },
    items: {
      kinds: db.items.length,
      totalStock: db.items.reduce((s, i) => s + Number(i.stock || 0), 0),
      lowCount: lowItems.filter((i) => i.stock > 0).length,
      outCount: lowItems.filter((i) => i.stock <= 0).length
    },
    today: {
      stockIn: inToday.filter((r) => r.kind === 'stock' && r.type === '入库').reduce((s, r) => s + Math.abs(r.qty), 0),
      stockOut: inToday.filter(isStockOut).reduce((s, r) => s + Math.abs(r.qty), 0)
    },
    month: {
      stockInCount: inMonth.filter((r) => r.kind === 'stock' && r.type === '入库').length,
      stockOutCount: inMonth.filter(isStockOut).length
    },
    lowItems: lowItems.slice(0, 10),
    recentRecords: db.records.slice(0, 10).map(r => ({ ...r, businessDate: stock.recordDate(r) })),
    contracts: contractStats()
  };
}

/* ---------------- 路由 ---------------- */

async function handleApi(req, res, parts, query) {
  const method = req.method;
  const p = parts;

  // ---- 访问密码门禁（开启后，除 /api/auth/* 外所有 API 需携带有效 token） ----
  const acc = db.access || (db.access = { enabled: false, salt: '', hash: '', sessions: {} });
  if (acc.enabled && acc.hash && !(p[0] === 'api' && p[1] === 'auth')) {
    const ah = req.headers['authorization'] || '';
    const token = (ah.startsWith('Bearer ') ? ah.slice(7) : query.token || '').trim();
    const sess = acc.sessions[token];
    if (!sess || sess.exp < Date.now()) {
      return sendError(res, 401, '需要访问密码，请先登录');
    }
  }

  // ---- 访问密码管理 ----
  if (p[0] === 'api' && p[1] === 'auth') {
    if (method === 'GET' && p[2] === 'status') {
      return sendJson(res, 200, { required: !!(acc.enabled && acc.hash) });
    }
    if (method === 'POST' && p[2] === 'login') {
      const b = await readBody(req);
      if (!acc.enabled || !acc.hash) return sendError(res, 400, '未开启访问密码');
      if (hashPassword(String(b.password || ''), acc.salt) !== acc.hash) return sendError(res, 401, '密码错误');
      const token = crypto.randomBytes(24).toString('hex');
      acc.sessions[token] = { exp: Date.now() + 90 * 86400000 };
      trimSessions(acc);
      persist();
      return sendJson(res, 200, { ok: true, token });
    }
    if (method === 'POST' && p[2] === 'logout') {
      const ah = req.headers['authorization'] || '';
      const token = (ah.startsWith('Bearer ') ? ah.slice(7) : '').trim();
      if (token) delete acc.sessions[token];
      persist();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'PUT' && p[2] === 'password') {
      const b = await readBody(req);
      const enabled = !!b.enabled;
      if (enabled) {
        const pw = String(b.password || '');
        if (pw.length < 4) return sendError(res, 400, '访问密码至少 4 位');
        acc.salt = crypto.randomBytes(16).toString('hex');
        acc.hash = hashPassword(pw, acc.salt);
      } else {
        acc.salt = '';
        acc.hash = '';
      }
      acc.enabled = enabled;
      acc.sessions = {}; // 修改密码 / 关闭后，旧会话全部失效
      persist();
      return sendJson(res, 200, { ok: true, enabled });
    }
    return sendError(res, 404, '未知操作');
  }

  // ---- 总览 ----
  const financeContext = { getDb: () => db, commit: next => { saveDb(next); db = next; }, readBody, sendJson, sendError, files: c => contractFilesOf(c, scanFilesIndex()) };
  if (await stock.handle(financeContext, req, res, p, query)) return;
  if (await payables.handle(financeContext, req, res, p, query)) return;
  if (await expenses.handle(financeContext, req, res, p, query)) return;
  if (await finance.handle(financeContext, req, res, p, query)) return;

  if (p[0] === 'api' && p[1] === 'overview' && method === 'GET') {
    return sendJson(res, 200, { ...buildOverview(), payments: finance.reminders(db), expenses: expenses.overview(db) });
  }

  // ---- 网络信息（局域网共享） ----
  if (p[0] === 'api' && p[1] === 'info' && method === 'GET') {
    return sendJson(res, 200, { hostname: os.hostname(), port: server.address().port, ips: getLanIps(), isolated: process.env.WMS_ISOLATED === '1' });
  }

  // ---- 元数据（分类 / 仓库库位 / 部门 / 公司名） ----
  if (p[0] === 'api' && p[1] === 'meta') {
    if (method === 'GET') return sendJson(res, 200, db.meta);
    if (method === 'PUT') {
      const body = await readBody(req);
      const m = db.meta;
      if (typeof body.companyName === 'string' && body.companyName.trim()) m.companyName = body.companyName.trim();
      if (typeof body.contractFileDir === 'string') {
        m.contractFileDir = body.contractFileDir.trim();
        scanCache = { ts: 0, dir: '', index: null };   // 目录变更后重新扫描
      }
      for (const key of ['assetCategories', 'itemCategories', 'departments']) {
        if (Array.isArray(body[key])) {
          m[key] = body[key].map((s) => String(s).trim()).filter(Boolean);
          if (key === 'departments') finance.normalizeDepartments(db);
        }
      }
      // 仓库管理：{ warehouses: [{ name, locations }] }
      if (Array.isArray(body.warehouses)) {
        const whs = body.warehouses
          .map((w) => (w && typeof w.name === 'string' && w.name.trim()
            ? { name: w.name.trim(), locations: Array.isArray(w.locations) ? w.locations.map((s) => String(s).trim()).filter(Boolean) : [] }
            : null))
          .filter(Boolean);
        if (!whs.length) return sendError(res, 400, '至少需要一个仓库');
        const names = new Set(whs.map((w) => w.name));
        if (names.size !== whs.length) return sendError(res, 400, '仓库名称不能重复');
        // 被删除的仓库若仍有物资/资产则禁止删除
        const used = new Set([...db.items, ...db.assets].map((x) => x.warehouse || defaultWhName()));
        for (const u of used) {
          if (!names.has(u)) return sendError(res, 400, `仓库「${u}」下仍有物资或资产，请先转移或删除后再操作`);
        }
        const oldNames = m.warehouses.map((w) => w.name);
        for (const w of whs) if (!oldNames.includes(w.name)) db.mapLayout[w.name] = []; // 新增仓库补布局
        for (const on of oldNames) if (!names.has(on)) delete db.mapLayout[on]; // 删除仓库清布局
        m.warehouses = whs;
        m.locations = whs.flatMap((w) => w.locations); // 兼容字段同步
      } else if (Array.isArray(body.locations)) {
        // 旧版：直接改 locations 时，同步到第一个仓库
        m.locations = body.locations.map((s) => String(s).trim()).filter(Boolean);
        if (m.warehouses.length) m.warehouses[0].locations = m.locations;
      }
      persist();
      return sendJson(res, 200, db.meta);
    }
  }

  // ---- 固定资产 ----
  if (matchAssets(p)) {
    const id = p[2];
    const assetId = id ? decodeURIComponent(id) : null;

    if (method === 'GET' && !id) {
      let list = db.assets.slice();
      if (query.warehouse) list = list.filter((a) => (a.warehouse || defaultWhName()) === query.warehouse);
      if (query.status) list = list.filter((a) => a.status === query.status);
      if (query.category) list = list.filter((a) => a.category === query.category);
      if (query.q) {
        const q = query.q.toLowerCase();
        list = list.filter((a) => [a.name, a.code, a.assetNo, a.assetType, a.model, a.serialNo, a.custodian, a.department, a.supplier, a.note]
          .some((v) => v && String(v).toLowerCase().includes(q)));
      }
      list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      return sendJson(res, 200, list);
    }

    if (method === 'POST' && !id) {
      const b = await readBody(req);
      if (!b.name || !String(b.name).trim()) return sendError(res, 400, '资产名称不能为空');
      const asset = {
        id: uid(),
        code: nextCode('GD'),
        name: String(b.name).trim(),
        warehouse: b.warehouse && isWarehouse(b.warehouse) ? b.warehouse : defaultWhName(),
        category: b.category || '其他设备',
        assetType: (b.assetType || '').trim(),
        assetNo: (b.assetNo || '').trim(),
        model: (b.model || '').trim(),
        serialNo: (b.serialNo || '').trim(),
        location: b.location || '其他',
        status: '在库',
        custodian: '',
        department: '',
        city: (b.city || '').trim(),
        supplierCode: (b.supplierCode || '').trim(),
        purchaseDate: b.purchaseDate || todayStr(),
        inUseDate: (b.inUseDate || '').trim(),
        purchasePrice: round2(b.purchasePrice),
        supplier: (b.supplier || '').trim(),
        note: (b.note || '').trim(),
        issueDate: '',
        createdAt: nowIso()
      };
      db.assets.unshift(asset);
      logRecord({ kind: 'asset', type: '新增', refId: asset.id, refCode: asset.code, refName: asset.name, qty: 0, operator: b.operator || '', department: '', supplier: '', note: '新增固定资产' });
      return sendJson(res, 200, asset);
    }

    if (id && assetId) {
      const asset = getAssetById(assetId);
      if (!asset) return sendError(res, 404, '资产不存在');

      if (method === 'PUT') {
        const b = await readBody(req);
        if (b.name !== undefined && !String(b.name).trim()) return sendError(res, 400, '资产名称不能为空');
        if (b.name !== undefined) asset.name = String(b.name).trim();
        if (b.warehouse !== undefined) asset.warehouse = b.warehouse && isWarehouse(b.warehouse) ? b.warehouse : asset.warehouse;
        if (b.category !== undefined) asset.category = b.category;
        if (b.assetType !== undefined) asset.assetType = (b.assetType || '').trim();
        if (b.assetNo !== undefined) asset.assetNo = (b.assetNo || '').trim();
        if (b.model !== undefined) asset.model = (b.model || '').trim();
        if (b.serialNo !== undefined) asset.serialNo = (b.serialNo || '').trim();
        if (b.location !== undefined) asset.location = b.location;
        if (b.status !== undefined) {
          const st = String(b.status);
          if (['在库', '已领用', '维修中', '闲置', '盘亏', '已报废'].includes(st)) asset.status = st;
        }
        if (b.custodian !== undefined) asset.custodian = (b.custodian || '').trim();
        if (b.department !== undefined) asset.department = (b.department || '').trim();
        if (b.city !== undefined) asset.city = (b.city || '').trim();
        if (b.supplierCode !== undefined) asset.supplierCode = (b.supplierCode || '').trim();
        if (b.purchaseDate !== undefined) asset.purchaseDate = b.purchaseDate || todayStr();
        if (b.inUseDate !== undefined) asset.inUseDate = (b.inUseDate || '').trim();
        if (b.purchasePrice !== undefined) asset.purchasePrice = round2(b.purchasePrice);
        if (b.supplier !== undefined) asset.supplier = (b.supplier || '').trim();
        if (b.note !== undefined) asset.note = (b.note || '').trim();
        persist();
        return sendJson(res, 200, asset);
      }

      if (method === 'DELETE') {
        const name = asset.name, code = asset.code, id2 = asset.id;
        db.assets = db.assets.filter((a) => a.id !== id2);
        logRecord({ kind: 'asset', type: '删除', refId: id2, refCode: code, refName: name, qty: 0, operator: '', department: '', supplier: '', note: '删除资产记录' });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && p[3] === 'issue') {
        const b = await readBody(req);
        if (!b.custodian || !String(b.custodian).trim()) return sendError(res, 400, '请填写领用人');
        if (asset.status === '已报废' || asset.status === '盘亏') return sendError(res, 400, '已报废 / 盘亏资产不能领用');
        asset.status = '已领用';
        asset.custodian = String(b.custodian).trim();
        asset.department = (b.department || '').trim();
        asset.issueDate = b.issueDate || todayStr();
        asset.note = (b.note || '').trim() || asset.note;
        persist();
        logRecord({ kind: 'asset', type: '领用', refId: asset.id, refCode: asset.code, refName: asset.name, qty: 0, operator: b.operator || asset.custodian, department: asset.department, supplier: '', note: (b.note || '').trim() });
        return sendJson(res, 200, asset);
      }

      if (method === 'POST' && p[3] === 'return') {
        const b = await readBody(req);
        if (asset.status === '已报废') return sendError(res, 400, '已报废资产无法归还');
        const prevCustodian = asset.custodian;
        asset.status = '在库';
        asset.custodian = '';
        asset.department = '';
        asset.issueDate = '';
        persist();
        logRecord({ kind: 'asset', type: '归还', refId: asset.id, refCode: asset.code, refName: asset.name, qty: 0, operator: (b.operator || '').trim() || prevCustodian, department: '', supplier: '', note: (b.note || '').trim() || '归还入库' });
        return sendJson(res, 200, asset);
      }

      if (method === 'POST' && p[3] === 'repair') {
        const b = await readBody(req);
        if (asset.status === '已报废' || asset.status === '盘亏') return sendError(res, 400, '已报废 / 盘亏资产无需维修');
        asset.status = '维修中';
        persist();
        logRecord({ kind: 'asset', type: '维修', refId: asset.id, refCode: asset.code, refName: asset.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: (b.note || '').trim() });
        return sendJson(res, 200, asset);
      }

      if (method === 'POST' && p[3] === 'scrap') {
        const b = await readBody(req);
        if (asset.status === '已报废') return sendError(res, 400, '该资产已是报废状态');
        asset.status = '已报废';
        asset.custodian = '';
        asset.department = '';
        asset.issueDate = '';
        persist();
        logRecord({ kind: 'asset', type: '报废', refId: asset.id, refCode: asset.code, refName: asset.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: (b.note || '').trim() || '资产报废' });
        return sendJson(res, 200, asset);
      }

      if (method === 'POST' && p[3] === 'restore') {
        const b = await readBody(req);
        if (asset.status !== '已报废' && asset.status !== '盘亏') return sendError(res, 400, '仅报废 / 盘亏资产可恢复在库');
        asset.status = '在库';
        persist();
        logRecord({ kind: 'asset', type: '恢复', refId: asset.id, refCode: asset.code, refName: asset.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: (b.note || '').trim() || '报废资产恢复在库' });
        return sendJson(res, 200, asset);
      }
    }
  }

  // ---- 物资耗材 ----
  if (matchItems(p)) {
    const id = p[2];
    const itemId = id ? decodeURIComponent(id) : null;

    if (method === 'GET' && !id) {
      let list = db.items.slice();
      if (query.warehouse) list = list.filter((i) => (i.warehouse || defaultWhName()) === query.warehouse);
      if (query.category) list = list.filter((i) => i.category === query.category);
      if (query.low === '1') list = list.filter((i) => i.stock <= i.minStock);
      if (query.q) {
        const q = query.q.toLowerCase();
        list = list.filter((i) => [i.name, i.code, i.spec, i.supplier, i.note]
          .some((v) => v && String(v).toLowerCase().includes(q)));
      }
      list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      return sendJson(res, 200, list);
    }

    if (method === 'POST' && !id) {
      const b = await readBody(req);
      if (!b.name || !String(b.name).trim()) return sendError(res, 400, '物资名称不能为空');
      const item = {
        id: uid(),
        code: nextCode('WZ'),
        name: String(b.name).trim(),
        warehouse: b.warehouse && isWarehouse(b.warehouse) ? b.warehouse : defaultWhName(),
        category: b.category || '其他耗材',
        spec: (b.spec || '').trim(),
        unit: (b.unit || '件').trim(),
        stock: Math.max(0, Math.floor(Number(b.stock) || 0)),
        minStock: Math.max(0, Math.floor(Number(b.minStock) || 0)),
        location: b.location || '其他',
        supplier: (b.supplier || '').trim(),
        note: (b.note || '').trim(),
        createdAt: nowIso()
      };
      db.items.unshift(item);
      if (item.stock > 0) {
        logRecord({ kind: 'stock', type: '入库', refId: item.id, refCode: item.code, refName: item.name, qty: item.stock, operator: (b.operator || '').trim(), department: '', supplier: item.supplier, note: '初始库存' });
      }
      persist();
      return sendJson(res, 200, item);
    }

    if (id && itemId) {
      const item = getItemById(itemId);
      if (!item) return sendError(res, 404, '物资不存在');

      if (method === 'PUT') {
        const b = await readBody(req);
        if (b.name !== undefined && !String(b.name).trim()) return sendError(res, 400, '物资名称不能为空');
        if (b.name !== undefined) item.name = String(b.name).trim();
        if (b.warehouse !== undefined) item.warehouse = b.warehouse && isWarehouse(b.warehouse) ? b.warehouse : item.warehouse;
        if (b.category !== undefined) item.category = b.category;
        if (b.spec !== undefined) item.spec = (b.spec || '').trim();
        if (b.unit !== undefined) item.unit = (b.unit || '件').trim();
        if (b.minStock !== undefined) item.minStock = Math.max(0, Math.floor(Number(b.minStock) || 0));
        if (b.location !== undefined) item.location = b.location;
        if (b.supplier !== undefined) item.supplier = (b.supplier || '').trim();
        if (b.note !== undefined) item.note = (b.note || '').trim();
        persist();
        return sendJson(res, 200, item);
      }

      if (method === 'DELETE') {
        const name = item.name, code = item.code, id2 = item.id;
        db.items = db.items.filter((i) => i.id !== id2);
        logRecord({ kind: 'stock', type: '删除', refId: id2, refCode: code, refName: name, qty: 0, operator: '', department: '', supplier: '', note: '删除物资记录' });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && p[3] === 'adjust') {
        const b = await readBody(req);
        const newStock = Math.floor(Number(b.stock));
        if (!isFinite(newStock) || newStock < 0) return sendError(res, 400, '盘点数量必须为不小于 0 的整数');
        const diff = newStock - item.stock;
        item.stock = newStock;
        persist();
        if (diff !== 0) {
          logRecord({ kind: 'stock', type: '盘点调整', refId: item.id, refCode: item.code, refName: item.name, qty: diff, operator: (b.operator || '').trim(), department: '', supplier: '', note: (b.reason || b.note || '').trim() || '库存盘点调整' });
        }
        return sendJson(res, 200, item);
      }
    }
  }

  // ---- 门禁实体卡 ----
  if (p[0] === 'api' && p[1] === 'cards') {
    const id = p[2];
    const cardId = id ? decodeURIComponent(id) : null;

    if (method === 'GET' && !id) {
      let list = db.cards.slice();
      if (query.status) list = list.filter((c) => c.status === query.status);
      if (query.departed === '1') list = list.filter((c) => c.departed);
      if (query.q) {
        const q = query.q.toLowerCase();
        list = list.filter((c) => [c.name, c.cardNo, c.empNo, c.org, c.code, c.note]
          .some((v) => v && String(v).toLowerCase().includes(q)));
      }
      list.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      return sendJson(res, 200, list);
    }

    if (method === 'POST' && !id) {
      const b = await readBody(req);
      if (!b.name || !String(b.name).trim()) return sendError(res, 400, '人员姓名不能为空');
      const card = {
        id: uid(),
        code: nextCode('MK'),
        empNo: (b.empNo || '').trim(),
        org: (b.org || '').trim(),
        name: String(b.name).trim(),
        cardNo: (b.cardNo || '').trim(),
        status: b.status === '已领取' ? '已领取' : '在库',
        departed: !!b.departed,
        note: (b.note || '').trim(),
        createdAt: nowIso()
      };
      db.cards.unshift(card);
      logRecord({ kind: 'card', type: '新增', refId: card.id, refCode: card.code, refName: card.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: '新增门禁卡' });
      return sendJson(res, 200, card);
    }

    if (id && cardId) {
      const card = db.cards.find((c) => c.id === cardId);
      if (!card) return sendError(res, 404, '门禁卡不存在');

      if (method === 'PUT') {
        const b = await readBody(req);
        if (b.name !== undefined && !String(b.name).trim()) return sendError(res, 400, '人员姓名不能为空');
        if (b.name !== undefined) card.name = String(b.name).trim();
        if (b.empNo !== undefined) card.empNo = (b.empNo || '').trim();
        if (b.org !== undefined) card.org = (b.org || '').trim();
        if (b.cardNo !== undefined) card.cardNo = (b.cardNo || '').trim();
        if (b.status !== undefined) card.status = b.status;
        if (b.departed !== undefined) card.departed = !!b.departed;
        if (b.note !== undefined) card.note = (b.note || '').trim();
        persist();
        logRecord({ kind: 'card', type: '编辑', refId: card.id, refCode: card.code, refName: card.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: '编辑门禁卡信息' });
        return sendJson(res, 200, card);
      }

      if (method === 'DELETE') {
        const name = card.name, code = card.code, id2 = card.id;
        db.cards = db.cards.filter((c) => c.id !== id2);
        logRecord({ kind: 'card', type: '删除', refId: id2, refCode: code, refName: name, qty: 0, operator: '', department: '', supplier: '', note: '删除门禁卡记录' });
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && p[3] === 'issue') {
        const b = await readBody(req);
        if (card.status === '已领取') return sendError(res, 400, '该卡已领取，无需重复发放');
        card.status = '已领取';
        card.departed = false;
        persist();
        logRecord({ kind: 'card', type: '领取', refId: card.id, refCode: card.code, refName: card.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: (b.note || '').trim() || '实体卡发放' });
        return sendJson(res, 200, card);
      }

      if (method === 'POST' && p[3] === 'return') {
        const b = await readBody(req);
        if (card.status === '在库') return sendError(res, 400, '该卡已在库');
        card.status = '在库';
        persist();
        logRecord({ kind: 'card', type: '归还', refId: card.id, refCode: card.code, refName: card.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: (b.note || '').trim() || '实体卡归还入库' });
        return sendJson(res, 200, card);
      }
    }
  }

  // ---- 入职一键配备 / 离职一键归还 ----
  if (p[0] === 'api' && (p[1] === 'onboard' || p[1] === 'offboard')) {
    if (method !== 'POST') return sendError(res, 405, '仅支持 POST');

    if (p[1] === 'onboard') {
      const b = await readBody(req);
      const businessDate = stock.businessDate(b.businessDate);
      const person = String(b.person || '').trim();
      if (!person) return sendError(res, 400, '请填写入职人员姓名');
      const empNo = (b.empNo || '').trim();
      const department = (b.department || '').trim();
      const operator = (b.operator || '').trim() || person;
      const note = (b.note || '').trim();

      // 先整体校验，再统一执行（保证不会出现部分成功）
      const assetPlans = [];
      for (const id of Array.isArray(b.assets) ? b.assets : []) {
        const a = db.assets.find((x) => x.id === String(id));
        if (!a) return sendError(res, 400, '存在无效资产，请刷新后重试');
        if (!['在库', '闲置'].includes(a.status)) return sendError(res, 400, `「${a.name}」状态为${a.status}，不能发放`);
        assetPlans.push(a);
      }
      // 门禁卡：入职为「新增」——按卡号新建卡并登记到本人名下（状态=已领取）
      const cardNos = [];
      for (const v of Array.isArray(b.cards) ? b.cards : []) {
        const cardNo = String(v || '').trim();
        if (!cardNo) return sendError(res, 400, '门禁卡卡号不能为空');
        if (cardNos.includes(cardNo)) return sendError(res, 400, `门禁卡卡号 ${cardNo} 重复`);
        const dup = db.cards.find((c) => c.cardNo === cardNo);
        if (dup) return sendError(res, 400, `卡号 ${cardNo} 已存在于系统（${dup.code}），请勿重复新增`);
        cardNos.push(cardNo);
      }
      const supplyPlans = [];
      for (const ln of Array.isArray(b.supplies) ? b.supplies : []) {
        const qty = Math.floor(Number(ln && ln.qty));
        const it = getItemById(String((ln && ln.id) || ''));
        if (!it) return sendError(res, 400, '存在无效物资，请刷新后重试');
        if (!isFinite(qty) || qty <= 0) continue;
        if (it.stock < qty) return sendError(res, 400, `「${it.name}」库存不足：当前库存 ${it.stock} ${it.unit}`);
        supplyPlans.push({ item: it, qty });
      }
      if (!assetPlans.length && !cardNos.length && !supplyPlans.length) return sendError(res, 400, '请至少选择一项：固定资产 / 办公用品 / 门禁卡');

      for (const a of assetPlans) {
        a.status = '已领用';
        a.custodian = person;
        a.department = department;
        a.issueDate = todayStr();
        if (note) a.note = note;
        logRecord({ kind: 'asset', type: '领用', refId: a.id, refCode: a.code, refName: a.name, qty: 0, operator, department, supplier: '', note: note || '入职配备' });
      }
      for (const { item, qty } of supplyPlans) {
        item.stock -= qty;
        logRecord({ kind: 'stock', type: '发放', refId: item.id, refCode: item.code, refName: item.name, qty: -qty, operator, department, supplier: '', note: note || `入职配备（${person}）`, businessDate, warehouse: item.warehouse || '', unit: item.unit || '', stockSource: 'onboard' });
      }
      for (const cardNo of cardNos) {
        const card = {
          id: uid(),
          code: nextCode('MK'),
          empNo,
          org: department,
          name: person,
          cardNo,
          status: '在库',
          departed: false,
          note: note || '入职新增',
          createdAt: nowIso()
        };
        db.cards.unshift(card);
        logRecord({ kind: 'card', type: '新增', refId: card.id, refCode: card.code, refName: card.name, qty: 0, operator, department, supplier: '', note: note || '入职新增门禁卡' });
      }
      persist();
      return sendJson(res, 200, { ok: true, assets: assetPlans.length, supplies: supplyPlans.length, cards: cardNos.length });
    }

    // 离职一键归还
    const b = await readBody(req);
    const person = String(b.person || '').trim();
    if (!person) return sendError(res, 400, '请选择离职人员');
    const operator = (b.operator || '').trim();
    const note = (b.note || '').trim() || '离职归还';
    const assetsReturned = [];
    const assetsSkipped = [];
    for (const a of db.assets) {
      if (a.custodian !== person) continue;
      if (a.status === '已领用') {
        a.status = '在库';
        a.custodian = '';
        a.department = '';
        a.issueDate = '';
        assetsReturned.push(a);
        logRecord({ kind: 'asset', type: '归还', refId: a.id, refCode: a.code, refName: a.name, qty: 0, operator: operator || person, department: '', supplier: '', note });
      } else {
        assetsSkipped.push({ code: a.code, name: a.name, status: a.status });
      }
    }
    const cardsReturned = [];
    for (const c of db.cards) {
      if (c.name !== person || c.status !== '已领取') continue;
      c.status = '在库';
      c.departed = true;
      cardsReturned.push(c);
      logRecord({ kind: 'card', type: '归还', refId: c.id, refCode: c.code, refName: c.name, qty: 0, operator: operator || person, department: '', supplier: '', note });
    }
    persist();
    return sendJson(res, 200, { ok: true, assets: assetsReturned.length, cards: cardsReturned.length, skipped: assetsSkipped });
  }

  // ---- 合同扫描件目录状态（附件） ----
  if (p[0] === 'api' && p[1] === 'contract-files' && method === 'GET') {
    const idx = scanFilesIndex(query.refresh === '1');
    const matchedNames = new Set();
    for (const c of db.contracts) for (const f of contractFilesOf(c, idx)) matchedNames.add(f.name);
    return sendJson(res, 200, {
      dir: idx.dir,
      exists: idx.exists,
      error: idx.error || '',
      total: idx.files.length,
      matchedFiles: matchedNames.size,
      unmatched: idx.files.filter((f) => !matchedNames.has(f.name)).map((f) => ({ name: f.name, size: f.size, code: f.code })),
      withScan: db.contracts.filter((c) => contractFilesOf(c, idx).length > 0).length,
      contracts: db.contracts.length
    });
  }

  // ---- 合同管理 ----
  if (p[0] === 'api' && p[1] === 'contracts') {
    const id = p[2];
    const contractId = id ? decodeURIComponent(id) : null;

    if (method === 'GET' && !id) {
      const sIdx = scanFilesIndex();
      let list = db.contracts.slice();
      if (query.archived !== 'all') list = list.filter(c => !c.archivedAt);
      if (query.type) list = list.filter((c) => c.type === query.type);
      if (query.status) list = list.filter((c) => c.status === query.status);
      if (query.life) list = list.filter((c) => contractLife(c).label === query.life);
      if (query.expiring === '1') list = list.filter((c) => ['即将到期', '已到期'].includes(contractLife(c).label));
      if (query.hasScan === '1') list = list.filter((c) => contractFilesOf(c, sIdx).length > 0);
      if (query.noScan === '1') list = list.filter((c) => contractFilesOf(c, sIdx).length === 0);
      if (query.q) {
        const q = query.q.toLowerCase();
        list = list.filter((c) => [c.code, c.name, c.type, c.partyA, c.partyB, c.content, c.contact, c.phone, c.note]
          .some((v) => v && String(v).toLowerCase().includes(q)));
      }
      list.sort((a, b) => String(b.code).localeCompare(String(a.code), undefined, { numeric: true }));
      return sendJson(res, 200, list.map((c) => Object.assign({}, c, { files: contractFilesOf(c, sIdx), paymentSummary: finance.contractSummary(db, c.id) })));
    }

    if (method === 'POST' && !id) {
      const b = await readBody(req);
      if (!b.name || !String(b.name).trim()) return sendError(res, 400, '合同名称不能为空');
      let contractAmountMinor = null;
      if (b.amount !== '' && b.amount != null && (!/^\d+(\.\d+)?$/.test(String(b.amount).trim()) || !Number.isFinite(Number(b.amount)))) return sendError(res, 400, '合同金额须为有效的非负十进制数字');
      if (b.currency && !Object.hasOwn(finance.CURRENCIES, b.currency)) return sendError(res, 400, '合同币种不支持');
      if (b.currency && b.amount !== '' && b.amount != null) {
        try { contractAmountMinor = finance.minor(String(b.amount), b.currency); } catch (e) { return sendError(res, 400, e.message); }
      }
      const code = String(b.code || '').trim().toUpperCase();
      if (code && !/^NWA\d+$/.test(code)) return sendError(res, 400, '合同编号需以 NWA 开头加数字，如 NWA126');
      if (code && db.contracts.some((c) => c.code === code)) return sendError(res, 400, `合同编号 ${code} 已存在`);
      const finalCode = code || nextContractCode();
      const contract = {
        id: uid(),
        code: finalCode,
        name: String(b.name).trim(),
        type: (b.type || '其他').trim() || '其他',
        partyA: (b.partyA || '').trim(),
        partyB: (b.partyB || '').trim(),
        content: (b.content || '').trim(),
        signDate: parseDateStr(b.signDate) || '',
        startDate: parseDateStr(b.startDate) || '',
        endDate: String(b.endDate || '').trim(),
        amount: (b.amount === '' || b.amount === null || b.amount === undefined) ? null : Number(b.amount),
        amountDecimal: b.amount == null ? '' : String(b.amount).trim(),
        currency: b.currency || '', currencyVerified: !!b.currency, amountMinor: contractAmountMinor,
        copies: Math.max(0, Math.floor(Number(b.copies) || 0)),
        contact: (b.contact || '').trim(),
        phone: (b.phone || '').trim(),
        status: CONTRACT_STATUSES.includes(String(b.status)) ? b.status : '正常履行',
        note: (b.note || '').trim(),
        createdAt: nowIso()
      };
      db.contracts.push(contract);
      const no = parseInt(finalCode.replace('NWA', ''), 10);
      if (no > (Number(db.seq.NWA) || 0)) db.seq.NWA = no;
      persist();
      logRecord({ kind: 'contract', type: '新增', refId: contract.id, refCode: contract.code, refName: contract.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: '新增合同台账' });
      return sendJson(res, 200, contract);
    }

    if (id && contractId) {
      const contract = getContractById(contractId);
      if (!contract) return sendError(res, 404, '合同不存在');

      /* 扫描件：查看 / 手工关联（必须在下面的通用 PUT 之前处理） */
      if (method === 'GET' && p[3] === 'file') {
        return sendScanFile(req, res, contract, query.name || '', query.dl === '1');
      }

      if (method === 'PUT' && p[3] === 'scans') {
        const b = await readBody(req);
        const idx = scanFilesIndex();
        const names = Array.isArray(b.files) ? b.files.map((s) => String(s).trim()).filter(Boolean) : [];
        for (const n of names) {
          if (!idx.files.some((f) => f.name === n)) return sendError(res, 400, `扫描件目录中找不到文件：${n}`);
        }
        contract.scanFiles = names;
        if (!names.length) delete contract.scanFiles;   // 空的就不留字段
        persist();
        return sendJson(res, 200, { ok: true, files: contractFilesOf(contract, idx) });
      }

      if (method === 'PUT' && !p[3]) {
        const b = await readBody(req);
        const nextCurrency = b.currency === undefined ? contract.currency : b.currency;
        if (nextCurrency && !Object.hasOwn(finance.CURRENCIES, nextCurrency)) return sendError(res, 400, '合同币种不支持');
        const nextAmount = b.amount === undefined ? (contract.amountDecimal ?? contract.amount) : b.amount;
        if (nextAmount !== '' && nextAmount != null && (!/^\d+(\.\d+)?$/.test(String(nextAmount).trim()) || !Number.isFinite(Number(nextAmount)))) return sendError(res, 400, '合同金额须为有效的非负十进制数字');
        let nextAmountMinor = null;
        if (nextCurrency && nextAmount !== '' && nextAmount != null) {
          try { nextAmountMinor = finance.minor(String(nextAmount), nextCurrency); } catch (e) { return sendError(res, 400, e.message); }
        }
        if (b.code !== undefined) {
          const code = String(b.code).trim().toUpperCase();
          if (!/^NWA\d+$/.test(code) || (code !== contract.code && db.contracts.some(c => c.code === code))) return sendError(res, 400, '合同编号格式错误或已存在');
        }
        if (b.name !== undefined && !String(b.name).trim()) return sendError(res, 400, '合同名称不能为空');
        if (b.name !== undefined) contract.name = String(b.name).trim();
        if (b.code !== undefined) {
          const code = String(b.code).trim().toUpperCase();
          if (!/^NWA\d+$/.test(code)) return sendError(res, 400, '合同编号需以 NWA 开头加数字');
          if (code !== contract.code && db.contracts.some((c) => c.code === code)) return sendError(res, 400, `合同编号 ${code} 已存在`);
          if (code !== contract.code) contract.scanFiles = [...new Set([...(contract.scanFiles || []), ...contractFilesOf(contract, scanFilesIndex()).map(f => f.name)])];
          contract.code = code;
        }
        if (b.type !== undefined) contract.type = (String(b.type).trim() || '其他');
        if (b.partyA !== undefined) contract.partyA = String(b.partyA).trim();
        if (b.partyB !== undefined) contract.partyB = String(b.partyB).trim();
        if (b.content !== undefined) contract.content = String(b.content).trim();
        if (b.signDate !== undefined) contract.signDate = parseDateStr(b.signDate) || '';
        if (b.startDate !== undefined) contract.startDate = parseDateStr(b.startDate) || '';
        if (b.endDate !== undefined) contract.endDate = String(b.endDate).trim();
        if (b.amount !== undefined) { contract.amount = (b.amount === '' || b.amount === null) ? null : Number(b.amount); contract.amountDecimal = b.amount == null ? '' : String(b.amount).trim(); }
        if (b.copies !== undefined) contract.copies = Math.max(0, Math.floor(Number(b.copies) || 0));
        if (b.contact !== undefined) contract.contact = String(b.contact).trim();
        if (b.phone !== undefined) contract.phone = String(b.phone).trim();
        if (b.status !== undefined && CONTRACT_STATUSES.includes(String(b.status))) contract.status = b.status;
        if (b.note !== undefined) contract.note = String(b.note).trim();
        contract.currency = nextCurrency || ''; contract.currencyVerified = !!nextCurrency; contract.amountMinor = nextAmountMinor;
        // 编号可能被改小，重新计算 NWA 计数上限
        let max = Number(db.seq.NWA) || 0;
        for (const c of db.contracts) {
          const m = /^NWA(\d+)$/i.exec(String(c.code || ''));
          if (m) max = Math.max(max, parseInt(m[1], 10));
        }
        db.seq.NWA = max;
        persist();
        logRecord({ kind: 'contract', type: '编辑', refId: contract.id, refCode: contract.code, refName: contract.name, qty: 0, operator: (b.operator || '').trim(), department: '', supplier: '', note: '编辑合同信息' });
        return sendJson(res, 200, contract);
      }

      if (method === 'DELETE') {
        if (db.paymentPlans.some(x => x.contractId === contract.id) || db.expenseEntries.some(x => x.contractId === contract.id)) return sendError(res, 409, '此合同已关联付款业务，不能删除；请使用归档，未结款仍保留');
        const name = contract.name, code = contract.code, id2 = contract.id;
        db.contracts = db.contracts.filter((c) => c.id !== id2);
        // 删除后重算 NWA 计数上限，避免编号空洞
        let mx = 0;
        for (const c of db.contracts) {
          const m = /^NWA(\d+)$/i.exec(String(c.code || ''));
          if (m) mx = Math.max(mx, parseInt(m[1], 10));
        }
        db.seq.NWA = mx;
        logRecord({ kind: 'contract', type: '删除', refId: id2, refCode: code, refName: name, qty: 0, operator: '', department: '', supplier: '', note: '删除合同记录' });
        return sendJson(res, 200, { ok: true });
      }
    }
  }

  // ---- 分布图布局（按仓库） ----
  if (p[0] === 'api' && p[1] === 'map-layout') {
    if (method === 'GET') return sendJson(res, 200, db.mapLayout);
    if (method === 'PUT') {
      const body = await readBody(req);
      const wh = (body.warehouse || '').trim() || defaultWhName();
      if (!isWarehouse(wh)) return sendError(res, 400, '仓库不存在');
      const arr = Array.isArray(body.layout) ? body.layout : [];
      const layout = [];
      for (const z of arr) {
        if (!z || typeof z.name !== 'string' || !z.name.trim()) continue;
        const x = Number(z.x), y = Number(z.y), w = Number(z.w), h = Number(z.h);
        if (![x, y, w, h].every(isFinite)) continue;
        layout.push({ name: String(z.name).trim(), x: Math.round(Math.max(0, x)), y: Math.round(Math.max(0, y)), w: Math.round(Math.max(50, w)), h: Math.round(Math.max(40, h)) });
      }
      if (!layout.length) return sendError(res, 400, '布局不能为空');
      db.mapLayout[wh] = layout;
      persist();
      return sendJson(res, 200, db.mapLayout[wh]);
    }
  }

  // ---- 备份 / 恢复 ----
  if (p[0] === 'api' && p[1] === 'backup') {
    if (method === 'GET') {
      const body = JSON.stringify(db, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="warehouse-backup-${todayStr()}.json"`
      });
      return res.end(body);
    }
    if (method === 'POST') {
      const request = await readBody(req);
      const body = request.database || request;
      if (!body || !Array.isArray(body.assets) || !Array.isArray(body.items)) {
        return sendError(res, 400, '备份文件格式不正确');
      }
      if ((Object.hasOwn(body, 'paymentPlans') || Object.hasOwn(body, 'expenseEntries')) && !Array.isArray(body.contracts)) return sendError(res, 400, '新版备份缺少合同数据，已拒绝恢复');
      if (!body.meta) body.meta = db.meta;
      if (!Array.isArray(body.records)) body.records = [];
      if (!Array.isArray(body.cards)) body.cards = db.cards;
      if (!Array.isArray(body.contracts)) body.contracts = db.contracts;
      if (!body.mapLayout || typeof body.mapLayout !== 'object') body.mapLayout = db.mapLayout;
      if (!body.seq || typeof body.seq !== 'object') body.seq = db.seq;
      try {
        const next = normalizeDb(finance.restoreDatabase(db, body, request.financeRestoreMode, request.payableRestoreMode));
        saveDb(next); db = next;
      } catch (e) { return sendError(res, e.status || 500, e.message); }
      return sendJson(res, 200, { ok: true, message: '备份恢复成功；旧备份按明确选择保留当前付款模块' });
    }
  }

  // ---- 清空数据（保留基础设置） ----
  if (p[0] === 'api' && p[1] === 'reset' && method === 'POST') {
    if (db.paymentPlans.length || db.expenseEntries.length || db.payableRegister) return sendError(res, 409, '已有付款数据或待付款清单，禁止直接清空。请先下载完整备份，通过审核后的完整备份恢复处理');
    db.assets = [];
    db.items = [];
    db.cards = [];
    db.contracts = [];
    db.records = [];
    persist();
    return sendJson(res, 200, { ok: true, message: '数据已清空' });
  }

  // ---- 导入 / 模板（Excel xlsx / CSV） ----
  if (p[0] === 'api' && p[1] === 'import') {
    if (p[2] === 'template' && p[3]) {
      const t = p[3];
      let buf;
      if (t === 'items') {
        buf = buildXlsx([
          { name: '物资导入', rows: [
            ['名称', '分类', '规格', '单位', '当前库存', '库存下限', '仓库', '库位', '供应商', '备注'],
            ['A4复印纸', '办公用品', '500张/包', '包', 100, 20, '行政仓库', '办公用品', '晨光', '示例行，可删除'],
            ['洗手液', '保洁用品', '500ml', '瓶', 30, 10, '', '', '', '示例行，可删除']
          ] },
          { name: '填写说明', rows: [
            ['填写说明'], ['必填列：名称'], ['仓库：机房仓库 / 行政仓库，留空=默认仓库'],
            ['库存可为小数'], ['分类可填：办公用品/保洁用品/防疫物资/IT配件/其他耗材'],
            ['同名物资会跳过（避免重复）'], ['导入为追加，不会清空现有数据']
          ] }
        ]);
      } else if (t === 'assets') {
        buf = buildXlsx([
          { name: '固定资产导入', rows: [
            ['名称', '分类', '类型', '型号', '序列号', '资产编号', '状态', '领用人', '使用部门', '仓库', '库位', '购置日期', '购置金额(元)', '供应商', '备注'],
            ['联想 ThinkPad X1 笔记本电脑', '', 'Windows 普通版', 'X1 Carbon Gen12', 'PF3X0001', '', '已领用', '张三', '行政部', '机房仓库', '设备区', '2025-01-10', 8999, '联想官方旗舰店', '示例行，可删除'],
            ['戴尔显示器', '显示器', '', 'P2422H', 'SN2025001', '', '在库', '', '', '', '设备区', '2025-02-01', 1599, '', '示例行，可删除']
          ] },
          { name: '填写说明', rows: [
            ['填写说明'], ['必填列：名称'], ['状态：在库/已领用/维修中/闲置/盘亏/已报废，留空=在库'],
            ['分类留空会自动识别（笔记本/显示器/台式机/手机/平板/配件）'],
            ['已领用的资产请填领用人'], ['编号留空自动生成；购置日期格式如 2025-01-10'],
            ['导入为追加，不会清空现有数据']
          ] }
        ]);
      } else if (t === 'contracts') {
        buf = buildXlsx([
          { name: '合同台账导入', rows: [
            ['序号', '合同编号', '签订日期', '合同名称', '合同类型', '甲方单位名称', '乙方单位名称', '合同内容', '合同起始日期', '合同终止日期', '合同总金额(大致金额)', '合同份数', '联系人', '联系电话', '合同履行情况', '备注'],
            [1, 'NWA001', '2026-01-01', '示例：办公室租赁合同', '房租', '上海力醒', '示例物业管理有限公司', '办公室租赁', '2026-01-01', '2027-12-31', 120000, 2, '张三', '13800000000', '正常履行', '示例行，导入前请删除'],
            ['', '', '2026-03-15', '示例：保洁服务合同', '保洁', '上海力醒科技有限公司', '示例保洁服务有限公司', '日常保洁服务', '2026-04-01', '2027-03-31', '', 2, '无', '无', '正常履行', '金额未知可留空']
          ] },
          { name: '填写说明', rows: [
            ['填写说明'],
            ['必填列：合同名称；其余可留空'],
            ['合同编号：留空自动按 NWA 顺序编号；编号已存在的行默认跳过'],
            ['甲方/乙方：写「上海力醒」会自动记为「上海力醒科技有限公司」'],
            ['日期：支持 2026-01-01 / 20260101 / Excel 日期格式；终止日期可填「自动续期」等文字'],
            ['合同总金额：填数字，未知可留空或填 /'],
            ['合同履行情况：正常履行 / 到期终止 / 提前终止 / 到期续签 / 一次性合同（留空=正常履行）'],
            ['本表格前面可以有标题行、说明行，导入时会自动识别表头'],
            ['导入为追加，不会清空现有数据']
          ] }
        ]);
      } else return sendError(res, 404, '未知模板');
      res.writeHead(200, {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${t}-template-${todayStr()}.xlsx"`
      });
      return res.end(buf);
    }
    if (method !== 'POST' || !['items', 'assets', 'contracts'].includes(p[2])) return sendError(res, 404, '未知导入类型');
    const b = await readBody(req);
    const raw = Buffer.from(String(b.data || ''), 'base64');
    if (!raw.length) return sendError(res, 400, '未收到文件内容');
    const fname = String(b.name || '').toLowerCase();
    if (fname.endsWith('.xls') && !fname.endsWith('.xlsx')) return sendError(res, 400, '不支持 .xls 旧格式，请在 Excel 中另存为 .xlsx 后再导入');
    const isXlsx = fname.endsWith('.xlsx');
    const errors = [];
    let rows;
    try {
      rows = isXlsx ? parseXlsx(raw) : decodeCsvBuf(raw);
    } catch (e) {
      return sendError(res, 400, '文件解析失败：' + e.message);
    }
    if (!rows.length || !rows[0].length) return sendError(res, 400, '文件为空或缺少表头');
    let imported, updated = 0, skipped = 0;
    if (p[2] === 'items') {
      imported = importItems(rows, errors);
      skipped = errors.length;
    } else if (p[2] === 'assets') {
      imported = importAssets(rows, errors);
      skipped = errors.length;
    } else {
      const r2 = importContracts(rows, errors, { update: !!b.update });
      imported = r2.imported;
      updated = r2.updated;
      skipped = r2.skipped;
    }
    if (imported.length || updated) persist();
    if (p[2] === 'items') {
      for (const it of imported) {
        if (it.stock > 0) {
          logRecord({ kind: 'stock', type: '入库', refId: it.id, refCode: it.code, refName: it.name, qty: it.stock, operator: (b.operator || '').trim(), department: '', supplier: it.supplier, note: '导入初始库存' });
        }
      }
    } else if (p[2] === 'contracts' && (imported.length || updated)) {
      logRecord({
        kind: 'contract', type: '导入', refId: '', refCode: '', qty: 0,
        refName: `合同台账导入：新增 ${imported.length} 条${updated ? ` / 更新 ${updated} 条` : ''}`,
        operator: (b.operator || '').trim(), department: '', supplier: '',
        note: `来源文件：${String(b.name || '').slice(0, 80)}`
      });
    }
    return sendJson(res, 200, { ok: true, imported: imported.length, updated, skipped, errors: errors.slice(0, 50) });
  }

  // ---- CSV 导出 ----
  if (p[0] === 'api' && p[1] === 'export') {
    const type = p[2];
    let rows = [], header = [];
    if (type === 'assets') {
      header = ['资产编号', '台账编号', '名称', '类型', '分类', '型号', '序列号', '仓库', '库位', '状态', '保管人', '使用部门', '城市', '购置日期', '实际入库日期', '购置金额(元)', '供应商', '供应商编码', '备注'];
      rows = db.assets.map((a) => [a.code, a.assetNo || '', a.name, a.assetType || '', a.category, a.model, a.serialNo, a.warehouse || defaultWhName(), a.location, a.status, a.custodian, a.department, a.city || '', a.purchaseDate, a.inUseDate || '', a.purchasePrice, a.supplier, a.supplierCode || '', a.note]);
    } else if (type === 'items') {
      header = ['物资编号', '名称', '分类', '规格', '单位', '当前库存', '库存下限', '仓库', '库位', '供应商', '备注'];
      rows = db.items.map((i) => [i.code, i.name, i.category, i.spec, i.unit, i.stock, i.minStock, i.warehouse || defaultWhName(), i.location, i.supplier, i.note]);
    } else if (type === 'records') {
      header = ['业务日期', '录入时间', '类型', '对象编号', '对象名称', '数量', '经办人', '领用人', '部门', '供应商', '备注', '状态', '原流水ID', '反向流水ID', '撤销原因'];
      rows = stock.records(db, query).map((r) => [r.businessDate, r.time, r.type, r.refCode, r.refName, r.qty, r.operator, r.holder || '', r.department, r.supplier, r.note, r.reversedBy ? '已撤销' : r.reversalOf ? '撤销冲正' : '有效', r.reversalOf || '', r.reversedBy || '', r.undoReason || '']);
    } else if (type === 'cards') {
      header = ['卡号', '姓名', '人员编号', '组织', '状态', '是否离职', '备注'];
      rows = db.cards.map((c) => [c.cardNo, c.name, c.empNo, c.org, c.status, c.departed ? '是' : '', c.note]);
    } else if (type === 'contracts') {
      header = ['合同编号', '合同名称', '合同类型', '甲方单位', '乙方单位', '签订日期', '起始日期', '终止日期', '合同金额', '份数', '联系人', '联系电话', '履行情况', '到期状态', '合同内容', '备注', '币种', '币种已核对'];
      rows = db.contracts.map((c) => [c.code, c.name, c.type, c.partyA, c.partyB, c.signDate, c.startDate, c.endDate, c.amount == null ? '' : (c.amountDecimal ?? c.amount), c.copies, c.contact, c.phone, c.status, contractLife(c).label, c.content, c.note, c.currency || '待核对', c.currencyVerified ? '是' : '否']);
    } else {
      return sendError(res, 404, '未知导出类型');
    }
    const csv = '\uFEFF' + header.map(escapeCsv).join(',') + '\r\n' +
      rows.map((r) => r.map(escapeCsv).join(',')).join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${type}-${todayStr()}.csv"`
    });
    return res.end(csv);
  }

  return sendError(res, 404, '接口不存在');
}

/* ---------------- 静态文件 ---------------- */

function serveStatic(req, res, pathname) {
  let filePath;
  if (pathname === '/' || pathname === '/index.html') {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  } else {
    filePath = path.join(PUBLIC_DIR, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ''));
  }
  if (!filePath.startsWith(PUBLIC_DIR)) return sendError(res, 403, '禁止访问');
  fs.readFile(filePath, (err, data) => {
    if (err) {
      if (pathname === '/') return sendError(res, 404, '缺少 index.html，请检查 public 目录');
      return sendError(res, 404, 'Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': pathname === '/' || pathname === '/index.html' ? 'no-store' : 'no-cache'
    });
    res.end(data);
  });
}

/* ---------------- 服务器 ---------------- */

const server = http.createServer(async (req, res) => {
  const { parts, query } = parsePath(req.url);
  try {
    if (parts[0] === 'api') {
      await handleApi(req, res, parts, query);
    } else {
      serveStatic(req, res, decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    }
  } catch (e) {
    if (!res.headersSent) sendError(res, e.status || 500, e instanceof finance.BusinessError ? e.message : `服务器错误：${e.message}`);
    else res.end();
    console.error('[ERROR]', e);
  }
});

/* 探测某端口上是否已是本系统在运行（避免重复启动产生两个实例抢同一个数据库） */
function probeSelf(port, cb) {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/info', timeout: 2500 }, (res) => {
    res.resume();
    cb(res.statusCode === 200);
  });
  req.on('error', () => cb(false));
  req.on('timeout', () => { req.destroy(); cb(false); });
}

function start(port) {
  server.once('error', (err) => {
    if (err.code !== 'EADDRINUSE') {
      console.error('启动失败：', err.message);
      process.exit(1);
    }
    if (process.env.WMS_STRICT_PORT === '1') { console.error('隔离验证端口已占用'); process.exit(1); }
    // 端口被占用：若本系统已在运行则直接退出，否则顺延端口
    probeSelf(port, (mine) => {
      if (mine) {
        console.log(`检测到本系统已在端口 ${port} 运行，本次启动自动退出（无需重复启动）。`);
        process.exit(0);
      }
      if (port < DEFAULT_PORT + 20) {
        console.log(`端口 ${port} 被其它程序占用，尝试 ${port + 1} ...`);
        start(port + 1);
      } else {
        console.error(`端口 ${port} 起连续被占用，启动失败`);
        process.exit(1);
      }
    });
  });
  server.listen(port, process.env.WMS_HOST || undefined, () => {
    console.log('==============================================');
    console.log('  挪瓦行政管理系统已启动');
    console.log(`  本机访问：   http://127.0.0.1:${port}`);
    const ips = getLanIps();
    if (ips.length && process.env.WMS_HOST !== '127.0.0.1') {
      console.log('  同事访问(局域网)： ' + ips.map((i) => `http://${i.address}:${port}`).join('  '));
      console.log('  提示：同事无法访问时，运行「防火墙放行8090.bat」开放端口');
    }
    console.log('  按 Ctrl+C 停止服务');
    console.log('==============================================');
  });
}

const port = Number(process.env.PORT) || DEFAULT_PORT;
start(port);
