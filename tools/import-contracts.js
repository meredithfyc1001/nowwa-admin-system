'use strict';
/* ============================================================
 * 合同台账导入脚本（零依赖）
 * 读取 tools/contracts-raw.json（由 export-excel-contracts.ps1 生成），
 * 规范化后合并进 data/db.json（按合同编号去重，可重复执行）。
 * 用法：node tools/import-contracts.js
 * ============================================================ */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const RAW_FILE = path.join(__dirname, 'contracts-raw.json');
const DB_FILE = path.join(ROOT, 'data', 'db.json');

/* ---------------- 工具 ---------------- */
function uid() { return crypto.randomUUID(); }

function parseJsonFile(file) {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

/* YYYYMMDD 或 YYYY-MM-DD -> YYYY-MM-DD；无法解析返回 '' */
function parseDate(v) {
  const s = String(v || '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return '';
}

/* 金额：'/'、'-'、空 -> null（未知）；数字保留两位 */
function parseAmount(v) {
  const s = String(v || '').trim();
  if (!s || s === '/' || s === '-') return null;
  const n = Number(s.replace(/,/g, ''));
  return isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function parseCopies(v) {
  const n = parseInt(String(v || ''), 10);
  return isFinite(n) && n > 0 ? n : 0;
}

/* 台账约定：甲方/乙方写「上海力醒」即「上海力醒科技有限公司」 */
function normParty(v) {
  const s = String(v || '').trim();
  return s === '上海力醒' ? '上海力醒科技有限公司' : s;
}

function normText(v) {
  const s = String(v || '').trim();
  return s === '/' ? '' : s;
}

/* 终止日期：'/'- -> ''；'自动续期' 等非日期文本原样保留 */
function normEndDate(v) {
  const s = normText(v);
  return parseDate(s) || s;
}

/* ---------------- 主流程 ---------------- */
const raw = parseJsonFile(RAW_FILE);
if (!Array.isArray(raw) || !raw.length) {
  console.error('contracts-raw.json 为空或格式不正确，请先运行 export-excel-contracts.ps1');
  process.exit(1);
}

const db = parseJsonFile(DB_FILE);
if (!Array.isArray(db.contracts)) db.contracts = [];
if (!db.seq || typeof db.seq !== 'object') db.seq = {};

const existing = new Set(db.contracts.map((c) => c.code));
let inserted = 0, skipped = 0, maxNo = 0;

for (const r of raw) {
  const code = String(r.code || '').trim().toUpperCase();
  if (!/^NWA\d+$/.test(code)) {
    console.warn(`跳过：合同编号格式异常「${r.code}」`);
    skipped++;
    continue;
  }
  const no = parseInt(code.replace('NWA', ''), 10);
  if (no > maxNo) maxNo = no;

  if (existing.has(code)) { skipped++; continue; }

  const signDate = parseDate(r.signDate);
  const contract = {
    id: uid(),
    code,
    name: String(r.name || '').trim(),
    type: String(r.type || '').trim() || '其他',
    partyA: normParty(r.partyA),
    partyB: normParty(r.partyB),
    content: normText(r.content),
    signDate,
    startDate: parseDate(r.startDate),
    endDate: normEndDate(r.endDate),
    amount: parseAmount(r.amount),
    copies: parseCopies(r.copies),
    contact: normText(r.contact),
    phone: normText(r.phone),
    status: String(r.status || '').trim() || '正常履行',
    note: normText(r.note),
    createdAt: signDate ? new Date(signDate + 'T00:00:00').toISOString() : new Date().toISOString()
  };
  db.contracts.push(contract);
  existing.add(code);
  inserted++;
}

/* 更新编号计数：NWA 编号 = 现有最大序号 + 1 */
db.seq.NWA = maxNo;

const tmp = DB_FILE + '.tmp';
fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
fs.renameSync(tmp, DB_FILE);

console.log(`合同台账导入完成：新增 ${inserted} 条，跳过 ${skipped} 条（已存在或格式异常）`);
console.log(`合同总数：${db.contracts.length}，下次新合同编号：NWA${String(maxNo + 1).padStart(3, '0')}`);
