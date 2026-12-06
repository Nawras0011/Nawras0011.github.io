// Amlak — things that leave or enter the system: printable receipts, reports,
// Excel export and Excel import. Loaded last; starts the app at the bottom.
'use strict';

// ------------------------------------------------------------------ receipt (print)
function showReceipt(r) {
  const c = get('contracts', r.contract_id);
  const t = get('tenants', c.tenant_id);
  const u = get('units', c.unit_id);
  const parts = S.data.allocations.filter((a) => a.receipt_id === r.id)
    .map((a) => ({ ...a, inst: get('installments', a.installment_id) }))
    .sort((a, b) => a.inst.seq - b.inst.seq);
  openDialog((close) => h('div', { class: 'dbody' },
    h('div', { class: 'receipt' },
      h('header', {},
        h('div', {}, h('h2', { style: 'margin:0' }, S.org.name), h('div', { class: 'muted small' }, 'سند قبض')),
        h('div', { style: 'text-align:end' },
          h('div', {}, 'رقم السند: ', h('b', { class: 'num' }, r.receipt_no)),
          h('div', { class: 'small' }, dateEl(r.paid_on)),
          h('div', { class: 'muted small' }, hijri(r.paid_on)))),
      r.voided_at ? h('p', { class: 'formerr' }, `سند ملغى — السبب: ${r.void_reason}`) : null,
      kv([
        ['استلمنا من', t.name],
        ['وذلك عن', `إيجار الوحدة ${u.unit_no} — ${get('properties', u.property_id).name}`],
        ['طريقة الدفع', r.method], ['المرجع', r.reference],
      ]),
      h('div', { class: 'amount' }, money(r.amount), ' ريال سعودي'),
      table([
        { label: 'القسط', cell: (a) => a.inst.seq },
        { label: 'تاريخ الاستحقاق', cell: (a) => dateEl(a.inst.due_date) },
        { label: 'المسدَّد منه', cell: (a) => money(a.amount) },
      ], parts, { empty: '' }),
      r.notes ? h('p', { class: 'small' }, `ملاحظات: ${r.notes}`) : null,
      h('div', { class: 'sign' }, h('span', {}, 'المستلم: ____________'), h('span', {}, 'التوقيع: ____________'))),
    h('div', { class: 'dfoot noprint' },
      h('button', { class: 'btn primary', onclick: () => window.print() }, 'طباعة'),
      h('button', { class: 'btn', onclick: close }, 'إغلاق'))));
}

// ------------------------------------------------------------------ Excel plumbing
// ExcelJS is large, so it is loaded only when the user exports or imports.
let excelLoading;
function loadExcel() {
  excelLoading = excelLoading || new Promise((resolve, reject) => {
    const s = h('script', { src: 'vendor/exceljs.min.js' });
    s.onload = () => resolve(window.ExcelJS);
    s.onerror = () => { excelLoading = null; reject(new Error('تعذر تحميل مكتبة الإكسل.')); };
    document.head.append(s);
  });
  return excelLoading;
}
// sheets: [{name, columns: [labels], rows: [[values]]}]
async function exportXlsx(filename, sheets) {
  const X = await loadExcel();
  const wb = new X.Workbook();
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name, { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
    ws.addRow(sh.columns).font = { bold: true };
    sh.rows.forEach((r) => ws.addRow(r));
    ws.columns.forEach((col, i) => {
      const longest = Math.max(String(sh.columns[i]).length, ...sh.rows.map((r) => String(r[i] ?? '').length));
      col.width = Math.min(Math.max(longest + 3, 12), 45);
    });
  }
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const exportCollections = (rows) => attempt(() => exportXlsx(`التحصيل-${S.ix.today}.xlsx`, [{
  name: 'التحصيل',
  columns: ['المستأجر', 'الجوال', 'العقار', 'الوحدة', 'تاريخ الاستحقاق', 'مبلغ القسط', 'المدفوع', 'المتبقي', 'أيام التأخير'],
  rows: rows.map((x) => [x.tenant.name, x.tenant.phone, x.property.name, x.unit.unit_no, x.due_date, x.amount, x.paid, x.remaining, x.late]),
}]));

// ------------------------------------------------------------------ reports
function reportData() {
  const from = ui.repFrom || `${S.ix.today.slice(0, 4)}-01-01`;
  const to = ui.repTo || S.ix.today;
  const inRange = (d) => d >= from && d <= to;
  const props = S.data.properties.filter((p) => (!ui.repOwner || p.owner_id === ui.repOwner) && (!ui.repProp || p.id === ui.repProp));
  const propIds = new Set(props.map((p) => p.id));
  const propOfContract = (cid) => get('units', get('contracts', cid).unit_id).property_id;

  const receipts = S.data.receipts.filter((r) => !r.voided_at && inRange(r.paid_on) && propIds.has(propOfContract(r.contract_id)));
  const expenses = S.data.expenses.filter((e) => inRange(e.spent_on) && propIds.has(e.property_id));
  const insts = allInstallments().filter((x) => propIds.has(x.property.id));

  const perProperty = props.map((p) => {
    const units = S.ix.unitsOf.get(p.id) || [];
    const collected = sum(receipts.filter((r) => propOfContract(r.contract_id) === p.id), (r) => r.amount);
    const due = sum(insts.filter((x) => x.property.id === p.id && inRange(x.due_date)), (x) => x.amount);
    // Only owner-borne costs reduce what the owner receives.
    const spent = sum(expenses.filter((e) => e.property_id === p.id && e.charge_to === 'owner'), (e) => e.amount);
    const fee = round2(collected * Number(p.owner_id ? get('owners', p.owner_id).fee_pct : 0) / 100);
    return {
      p, units: units.length, rented: units.filter((u) => unitState(u) === 'rented').length,
      due, collected, spent, fee, net: round2(collected - spent - fee),
      arrears: sum(insts.filter((x) => x.property.id === p.id && x.state === 'overdue'), (x) => x.remaining),
    };
  });

  // Arrears aging per tenant: how long each unpaid amount has been overdue.
  const aging = new Map();
  for (const x of insts.filter((i) => i.state === 'overdue')) {
    const row = aging.get(x.tenant.id) || { tenant: x.tenant, b30: 0, b60: 0, b90: 0, b90p: 0, total: 0 };
    const k = x.late <= 30 ? 'b30' : x.late <= 60 ? 'b60' : x.late <= 90 ? 'b90' : 'b90p';
    row[k] = round2(row[k] + x.remaining);
    row.total = round2(row.total + x.remaining);
    aging.set(x.tenant.id, row);
  }
  const vacant = S.data.units.filter((u) => propIds.has(u.property_id) && unitState(u) === 'vacant');
  return { from, to, props, receipts, expenses, perProperty, aging: [...aging.values()].sort((a, b) => b.total - a.total), vacant };
}

VIEWS.reports = () => {
  const R = reportData();
  const set = (k) => (e) => { ui[k] = e.target.value; render(); };
  const tot = (f) => money(sum(R.perProperty, f));
  const doExport = () => attempt(() => exportXlsx(`تقرير-${R.from}-${R.to}.xlsx`, [
    { name: 'ملخص العقارات', columns: ['العقار', 'المالك', 'الوحدات', 'المؤجرة', 'المستحق في الفترة', 'المحصّل', 'مصروفات على المالك', 'أتعاب الإدارة', 'صافي المالك', 'المتأخرات الحالية'],
      rows: R.perProperty.map((x) => [x.p.name, x.p.owner_id ? get('owners', x.p.owner_id).name : '', x.units, x.rented, x.due, x.collected, x.spent, x.fee, x.net, x.arrears]) },
    { name: 'أعمار المتأخرات', columns: ['المستأجر', 'الجوال', '1-30 يوم', '31-60 يوم', '61-90 يوم', 'أكثر من 90', 'الإجمالي'],
      rows: R.aging.map((a) => [a.tenant.name, a.tenant.phone, a.b30, a.b60, a.b90, a.b90p, a.total]) },
    { name: 'سندات القبض', columns: ['رقم السند', 'التاريخ', 'المستأجر', 'العقار', 'الوحدة', 'المبلغ', 'الطريقة', 'المرجع'],
      rows: R.receipts.map((r) => { const c = get('contracts', r.contract_id); const u = get('units', c.unit_id); return [r.receipt_no, r.paid_on, get('tenants', c.tenant_id).name, get('properties', u.property_id).name, u.unit_no, r.amount, r.method, r.reference]; }) },
    { name: 'المصروفات', columns: ['التاريخ', 'العقار', 'الوحدة', 'التصنيف', 'على حساب', 'المورّد', 'المبلغ', 'ملاحظات'],
      rows: R.expenses.map((e) => [e.spent_on, get('properties', e.property_id).name, e.unit_id ? get('units', e.unit_id).unit_no : '', e.category, CHARGE[e.charge_to], e.vendor, e.amount, e.notes]) },
    { name: 'الوحدات الشاغرة', columns: ['العقار', 'الوحدة', 'النوع', 'الإيجار المستهدف'],
      rows: R.vacant.map((u) => [get('properties', u.property_id).name, u.unit_no, u.kind, u.default_rent]) },
  ]), 'تم تنزيل الملف');

  return h('div', {},
    head('التقارير', h('button', { class: 'btn primary', onclick: doExport }, 'تصدير إكسل')),
    h('div', { class: 'filters' },
      h('label', {}, 'من ', h('input', { type: 'date', value: R.from, onchange: set('repFrom'), 'aria-label': 'من تاريخ' })),
      h('label', {}, 'إلى ', h('input', { type: 'date', value: R.to, onchange: set('repTo'), 'aria-label': 'إلى تاريخ' })),
      h('select', { onchange: set('repOwner'), 'aria-label': 'المالك' }, h('option', { value: '' }, 'كل الملّاك'),
        S.data.owners.map((o) => h('option', { value: o.id, selected: o.id === ui.repOwner }, o.name))),
      h('select', { onchange: set('repProp'), 'aria-label': 'العقار' }, h('option', { value: '' }, 'كل العقارات'),
        S.data.properties.map((p) => h('option', { value: p.id, selected: p.id === ui.repProp }, p.name)))),
    h('div', { class: 'grid stats' },
      stat('المحصّل في الفترة', fmtNum(sum(R.perProperty, (x) => x.collected)), 'good', 'ر.س'),
      stat('مصروفات على المالك', fmtNum(sum(R.perProperty, (x) => x.spent)), '', 'ر.س'),
      stat('أتعاب الإدارة', fmtNum(sum(R.perProperty, (x) => x.fee)), '', 'ر.س'),
      stat('صافي الملّاك', fmtNum(sum(R.perProperty, (x) => x.net)), '', 'ر.س'),
      stat('المتأخرات الحالية', fmtNum(sum(R.perProperty, (x) => x.arrears)), 'bad', 'ر.س')),
    h('div', { class: 'grid' },
      card('ملخص العقارات', table([
        { label: 'العقار', cell: (x) => x.p.name },
        { label: 'الإشغال', cell: (x) => `${x.rented} / ${x.units}` },
        { label: 'المستحق في الفترة', cell: (x) => money(x.due) },
        { label: 'المحصّل', cell: (x) => money(x.collected) },
        { label: 'مصروفات', cell: (x) => money(x.spent) },
        { label: 'أتعاب الإدارة', cell: (x) => money(x.fee) },
        { label: 'صافي المالك', cell: (x) => h('b', {}, money(x.net)) },
        { label: 'المتأخرات', cell: (x) => money(x.arrears) },
      ], R.perProperty, {
        empty: 'لا توجد عقارات.',
        foot: ['الإجمالي', '', tot((x) => x.due), tot((x) => x.collected), tot((x) => x.spent), tot((x) => x.fee), tot((x) => x.net), tot((x) => x.arrears)],
      })),
      card('أعمار المتأخرات حسب المستأجر', table([
        { label: 'المستأجر', cell: (a) => a.tenant.name },
        { label: '1–30 يوم', cell: (a) => money(a.b30) },
        { label: '31–60', cell: (a) => money(a.b60) },
        { label: '61–90', cell: (a) => money(a.b90) },
        { label: 'أكثر من 90', cell: (a) => money(a.b90p) },
        { label: 'الإجمالي', cell: (a) => h('b', {}, money(a.total)) },
      ], R.aging, { empty: 'لا توجد متأخرات.' })),
      card(`الوحدات الشاغرة (${R.vacant.length})`, table([
        { label: 'العقار', cell: (u) => get('properties', u.property_id).name },
        { label: 'الوحدة', cell: (u) => u.unit_no },
        { label: 'النوع', cell: (u) => u.kind || '—' },
        { label: 'الإيجار المستهدف', cell: (u) => money(u.default_rent) },
      ], R.vacant, { empty: 'لا توجد وحدات شاغرة.' }))));
};

// ------------------------------------------------------------------ import from Excel
const IMPORT_SHEETS = {
  properties: { name: 'العقارات', cols: ['اسم العقار', 'النوع', 'المدينة', 'الحي', 'المالك'] },
  units: { name: 'الوحدات', cols: ['اسم العقار', 'رقم الوحدة', 'النوع', 'الاستخدام', 'الدور', 'الإيجار السنوي'] },
  tenants: { name: 'المستأجرون', cols: ['الاسم', 'الجوال', 'رقم الهوية'] },
  contracts: { name: 'العقود', cols: ['اسم العقار', 'رقم الوحدة', 'اسم المستأجر', 'تاريخ البداية', 'تاريخ النهاية', 'الإيجار السنوي', 'دورية السداد', 'التأمين', 'رقم عقد إيجار', 'المدفوع حتى الآن'] },
};
const downloadTemplate = () => attempt(() => exportXlsx('قالب-استيراد-أملاك.xlsx', [
  ...Object.values(IMPORT_SHEETS).map((s) => ({ name: s.name, columns: s.cols, rows: [] })),
  { name: 'تعليمات', columns: ['طريقة التعبئة'], rows: [
    ['لا تغيّر أسماء الأوراق ولا عناوين الأعمدة في الصف الأول.'],
    ['اسم العقار ورقم الوحدة يجب أن يُكتبا بنفس الشكل في كل الأوراق.'],
    ['التواريخ بالميلادي: 2026-01-31 أو 31/01/2026.'],
    ['دورية السداد: شهري، ربع سنوي، نصف سنوي، سنوي (أو 1، 3، 6، 12).'],
    ['الاستخدام: سكني أو تجاري.'],
    ['«المدفوع حتى الآن»: ما دفعه المستأجر من هذا العقد قبل نقله للنظام.'],
    ['ما هو مسجل في النظام من قبل (نفس الاسم) يُتجاوز ولا يتكرر.'],
  ] },
]));

function cellValue(v) {
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if (v.result !== undefined) return cellValue(v.result);
    if (v.richText) return v.richText.map((p) => p.text).join('').trim();
    if (v.text !== undefined) return String(v.text).trim();
    return null;
  }
  return typeof v === 'string' ? v.trim() || null : v;
}
function parseDate(v) {
  if (v instanceof Date) return isoOf(v);
  if (typeof v === 'number') return isoOf(new Date(Math.round((v - 25569) * 86400000)));   // Excel serial
  const s = String(v || '').trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  return null;
}
const parseCycle = (v) => {
  const s = String(v ?? '').trim();
  const byLabel = Object.entries(CYCLES).find(([, label]) => label === s);
  const n = byLabel ? Number(byLabel[0]) : Number(s || 12);
  return [1, 3, 6, 12].includes(n) ? n : null;
};
const text = (v) => (v == null ? null : String(v).trim() || null);
const number = (v) => (v == null || v === '' ? null : Number(String(v).replace(/,/g, '')));

// Reads the workbook into {properties: [{_row, 'اسم العقار': …}], …}.
async function readWorkbook(file) {
  const X = await loadExcel();
  const wb = new X.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const out = {};
  for (const [key, def] of Object.entries(IMPORT_SHEETS)) {
    out[key] = [];
    const ws = wb.getWorksheet(def.name);
    if (!ws) continue;
    const headers = [];
    ws.getRow(1).eachCell((cell, col) => { headers[col] = text(cellValue(cell.value)); });
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const rec = { _row: n };
      let any = false;
      row.eachCell((cell, col) => {
        if (!headers[col]) return;
        rec[headers[col]] = cellValue(cell.value);
        if (rec[headers[col]] != null) any = true;
      });
      if (any) out[key].push(rec);
    });
  }
  return out;
}

// Turns the sheets into a list of rows to create, skipping what already
// exists and collecting every problem with its sheet and row number.
function planImport(sheets) {
  const plan = { owners: [], properties: [], units: [], tenants: [], contracts: [], skipped: 0, errors: [] };
  const bad = (sheet, row, msg) => plan.errors.push(`ورقة «${IMPORT_SHEETS[sheet].name}» صف ${row}: ${msg}`);
  const haveOwner = new Set(S.data.owners.map((o) => o.name));
  const haveProp = new Set(S.data.properties.map((p) => p.name));
  const haveUnit = new Set(S.data.units.map((u) => `${get('properties', u.property_id).name}|${u.unit_no}`));
  const haveTenant = new Set(S.data.tenants.map((t) => t.name));
  const busyUnit = new Set(S.data.units.filter((u) => unitContract(u.id)).map((u) => `${get('properties', u.property_id).name}|${u.unit_no}`));

  for (const r of sheets.properties) {
    const name = text(r['اسم العقار']);
    if (!name) { bad('properties', r._row, 'اسم العقار فارغ'); continue; }
    if (haveProp.has(name)) { plan.skipped += 1; continue; }
    const owner = text(r['المالك']);
    if (owner && !haveOwner.has(owner)) { haveOwner.add(owner); plan.owners.push({ name: owner }); }
    haveProp.add(name);
    plan.properties.push({ name, kind: text(r['النوع']), city: text(r['المدينة']), district: text(r['الحي']), _owner: owner });
  }
  for (const r of sheets.units) {
    const prop = text(r['اسم العقار']);
    const no = text(r['رقم الوحدة']);
    if (!prop || !no) { bad('units', r._row, 'اسم العقار ورقم الوحدة مطلوبان'); continue; }
    if (!haveProp.has(prop)) { bad('units', r._row, `العقار «${prop}» غير موجود في ورقة العقارات`); continue; }
    if (haveUnit.has(`${prop}|${no}`)) { plan.skipped += 1; continue; }
    const usage = text(r['الاستخدام']) === 'تجاري' ? 'commercial' : 'residential';
    haveUnit.add(`${prop}|${no}`);
    plan.units.push({ _prop: prop, unit_no: no, kind: text(r['النوع']), usage, floor: text(r['الدور']), default_rent: number(r['الإيجار السنوي']) });
  }
  for (const r of sheets.tenants) {
    const name = text(r['الاسم']);
    if (!name) { bad('tenants', r._row, 'اسم المستأجر فارغ'); continue; }
    if (haveTenant.has(name)) { plan.skipped += 1; continue; }
    haveTenant.add(name);
    plan.tenants.push({ name, phone: text(r['الجوال']), id_number: text(r['رقم الهوية']) });
  }
  for (const r of sheets.contracts) {
    const prop = text(r['اسم العقار']);
    const no = text(r['رقم الوحدة']);
    const tenant = text(r['اسم المستأجر']);
    const start = parseDate(r['تاريخ البداية']);
    const end = parseDate(r['تاريخ النهاية']);
    const rent = number(r['الإيجار السنوي']);
    const cycle = parseCycle(r['دورية السداد']);
    const paid = number(r['المدفوع حتى الآن']) || 0;
    if (!prop || !no || !tenant) { bad('contracts', r._row, 'العقار والوحدة والمستأجر مطلوبة'); continue; }
    if (!haveUnit.has(`${prop}|${no}`)) { bad('contracts', r._row, `الوحدة «${no}» في «${prop}» غير موجودة في ورقة الوحدات`); continue; }
    if (!start || !end || end <= start) { bad('contracts', r._row, 'تاريخ البداية أو النهاية غير صحيح'); continue; }
    if (!(rent >= 0) || rent == null) { bad('contracts', r._row, 'الإيجار السنوي غير صحيح'); continue; }
    if (!cycle) { bad('contracts', r._row, 'دورية السداد غير معروفة'); continue; }
    if (Number.isNaN(paid) || paid < 0) { bad('contracts', r._row, '«المدفوع حتى الآن» غير صحيح'); continue; }
    if (busyUnit.has(`${prop}|${no}`)) { plan.skipped += 1; continue; }
    busyUnit.add(`${prop}|${no}`);
    if (!haveTenant.has(tenant)) { haveTenant.add(tenant); plan.tenants.push({ name: tenant }); }
    plan.contracts.push({
      _prop: prop, _unit: no, _tenant: tenant, _paid: paid, _row: r._row,
      start_date: start, end_date: end, annual_rent: rent, cycle_months: cycle,
      deposit: number(r['التأمين']) || 0, ejar_no: text(r['رقم عقد إيجار']),
    });
  }
  return plan;
}

async function runImport(plan, progress) {
  const bulk = async (table, rows) => (rows.length
    ? ok(await sb.from(table).insert(rows.map((r) => ({ ...r, org_id: S.org.id }))).select()) : []);
  const failed = [];

  progress('الملّاك والعقارات…');
  await bulk('owners', plan.owners);
  await reload(['owners']);
  const ownerId = new Map(S.data.owners.map((o) => [o.name, o.id]));
  await bulk('properties', plan.properties.map(({ _owner, ...p }) => ({ ...p, owner_id: ownerId.get(_owner) ?? null })));
  await reload(['properties']);
  const propId = new Map(S.data.properties.map((p) => [p.name, p.id]));

  progress('الوحدات والمستأجرون…');
  await bulk('units', plan.units.map(({ _prop, ...u }) => ({ ...u, property_id: propId.get(_prop) })));
  await bulk('tenants', plan.tenants);
  await reload(['units', 'tenants']);
  const unitId = new Map(S.data.units.map((u) => [`${get('properties', u.property_id).name}|${u.unit_no}`, u.id]));
  const tenantId = new Map(S.data.tenants.map((t) => [t.name, t.id]));

  // Contracts go one by one so a bad row does not stop the others.
  let n = 0;
  for (const { _prop, _unit, _tenant, _paid, _row, ...c } of plan.contracts) {
    n += 1;
    progress(`العقود… ${n} من ${plan.contracts.length}`);
    try {
      const saved = ok(await sb.from('contracts').insert({
        ...c, org_id: S.org.id, unit_id: unitId.get(`${_prop}|${_unit}`), tenant_id: tenantId.get(_tenant),
      }).select().single());
      if (_paid > 0) {
        await rpc('record_receipt', {
          p_contract: saved.id, p_amount: _paid, p_method: 'رصيد سابق',
          p_paid_on: c.start_date < S.ix.today ? c.start_date : S.ix.today,
          p_notes: 'مدفوع قبل إدخال العقد في النظام', p_key: `opening-${saved.id}`,
        });
      }
    } catch (e) {
      failed.push(`ورقة «العقود» صف ${_row}: ${errText(e)}`);
    }
  }
  await reload();
  return failed;
}

VIEWS.import = () => {
  const out = h('div', {});
  const pick = h('input', { type: 'file', accept: '.xlsx', 'aria-label': 'ملف الإكسل' });
  const errList = (title, list) => (list.length ? h('div', { class: 'formerr' }, h('b', {}, title),
    h('ul', {}, list.slice(0, 50).map((e) => h('li', {}, e))), list.length > 50 ? `… و${list.length - 50} أخرى` : null) : null);

  pick.addEventListener('change', async () => {
    if (!pick.files[0]) return;
    out.replaceChildren(h('p', { class: 'muted' }, 'جارٍ قراءة الملف…'));
    const plan = await attempt(async () => planImport(await readWorkbook(pick.files[0])));
    if (!plan) { out.replaceChildren(); return; }
    const total = plan.properties.length + plan.units.length + plan.tenants.length + plan.contracts.length;
    const btn = h('button', { class: 'btn primary', disabled: !total }, 'استيراد الآن');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const status = h('p', { class: 'muted' }, '');
      btn.after(status);
      const failed = await attempt(() => runImport(plan, (t) => { status.textContent = t; }));
      if (!failed) { btn.disabled = false; return; }
      toast('تم الاستيراد');
      render();
      if (failed.length) openDialog((close) => h('div', { class: 'dbody' }, h('h2', {}, 'تم الاستيراد مع ملاحظات'),
        errList('عقود لم تُستورد:', failed), h('div', { class: 'dfoot' }, h('button', { class: 'btn', onclick: close }, 'إغلاق'))));
    });
    out.replaceChildren(
      h('div', { class: 'grid stats' },
        stat('عقارات جديدة', plan.properties.length), stat('وحدات جديدة', plan.units.length),
        stat('مستأجرون جدد', plan.tenants.length), stat('عقود جديدة', plan.contracts.length),
        stat('موجود من قبل (يُتجاوز)', plan.skipped)),
      errList('صفوف فيها مشكلة ولن تُستورد:', plan.errors),
      h('p', {}, btn));
  });

  return h('div', {},
    head('استيراد من إكسل'),
    h('div', { class: 'grid' },
      card('1. نزّل القالب',
        h('p', {}, 'القالب فيه أربع أوراق: العقارات، الوحدات، المستأجرون، العقود. انسخ بياناتك من ملفك الحالي إلى الأعمدة المطابقة.'),
        h('button', { class: 'btn', onclick: downloadTemplate }, 'تنزيل القالب')),
      card('2. ارفع الملف بعد تعبئته',
        h('p', { class: 'muted small' }, 'يُعرض ملخص لما سيُضاف قبل الحفظ. جدول الأقساط يُبنى تلقائياً لكل عقد.'),
        pick, out)));
};

boot();
