// Amlak — shared foundation: helpers, data layer, derived state, UI primitives.
// Loaded first; views.js and io.js build on the globals defined here.
'use strict';

const CFG = window.AMLAK_CONFIG || {};
const sb = CFG.supabaseUrl
  ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey)
  : null;

// ------------------------------------------------------------------ DOM helper
// h('div', {class: 'x', onclick: fn}, child, ...) — builds elements without
// innerHTML, so user-entered text can never be interpreted as markup.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (kid) => {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(kid instanceof Node ? kid : String(kid));
  };
  kids.forEach(add);
  return el;
}

// ------------------------------------------------------------------ dates & money
// Dates travel as 'YYYY-MM-DD' strings everywhere; they compare correctly as text.
const pad = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
const utc = (iso) => new Date(`${iso}T00:00:00Z`);
function addDays(iso, n) {
  const d = utc(iso);
  d.setUTCDate(d.getUTCDate() + n);
  return isoOf(d);
}
function addMonths(iso, n) {
  const d = utc(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return isoOf(d);
}
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);

const hijriFmt = new Intl.DateTimeFormat('ar-SA-u-ca-islamic-umalqura-nu-latn', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});
const hijri = (iso) => (iso ? hijriFmt.format(utc(iso)) : '');
const fmtDate = (iso) => (iso ? iso.replaceAll('-', '/') : '—');
// A date cell: Gregorian shown, Hijri on hover/long-press.
const dateEl = (iso) => h('span', { class: 'num', title: hijri(iso) }, fmtDate(iso));

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const moneyFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const fmtNum = (n) => moneyFmt.format(round2(n || 0));
const money = (n) => h('span', { class: 'num' }, fmtNum(n));
const sum = (list, f) => round2(list.reduce((t, x) => t + Number(f(x) || 0), 0));

// ------------------------------------------------------------------ labels
const CYCLES = { 1: 'شهري', 3: 'ربع سنوي', 6: 'نصف سنوي', 12: 'سنوي' };
const METHODS = ['تحويل بنكي', 'نقد', 'شبكة', 'شيك'];
const PROPERTY_KINDS = ['عمارة', 'مجمع', 'فيلا', 'محلات', 'أرض', 'أخرى'];
const UNIT_KINDS = ['شقة', 'محل', 'مكتب', 'مستودع', 'فيلا', 'غرفة', 'أخرى'];
const USAGES = { residential: 'سكني', commercial: 'تجاري' };
const EXPENSE_CATS = ['صيانة', 'كهرباء', 'مياه', 'نظافة', 'حراسة', 'رسوم حكومية', 'تأمين', 'أخرى'];
const MAINT_CATS = ['سباكة', 'كهرباء', 'تكييف', 'مصاعد', 'دهان', 'نجارة', 'أخرى'];
const MAINT_STATUS = {
  new: ['جديد', 'blue'], assigned: ['مُسنَد', 'blue'], in_progress: ['قيد التنفيذ', 'amber'],
  waiting: ['بانتظار قطع/موافقة', 'amber'], done: ['منجز', 'green'], closed: ['مغلق', 'gray'],
  rejected: ['مرفوض', 'gray'],
};
const MAINT_OPEN = ['new', 'assigned', 'in_progress', 'waiting'];
const PRIORITY = { urgent: ['طارئ', 'red'], normal: ['عادي', 'gray'], deferred: ['مؤجل', 'gray'] };
const CHARGE = { owner: 'المالك', tenant: 'المستأجر', office: 'المكتب' };
const tag = (text, color) => h('span', { class: `tag ${color}` }, text);

// ------------------------------------------------------------------ state
const TABLES = ['owners', 'properties', 'units', 'tenants', 'contracts', 'installments',
  'receipts', 'allocations', 'maintenance', 'expenses'];
const S = { user: null, org: null, role: null, data: {}, ix: {} };
TABLES.forEach((t) => { S.data[t] = []; });

// Supabase returns at most 1000 rows per request, so tables are read in pages.
async function fetchAll(table) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select('*')
      .eq('org_id', S.org.id).order('id').range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
async function reload(tables = TABLES) {
  const lists = await Promise.all(tables.map(fetchAll));
  tables.forEach((t, i) => { S.data[t] = lists[i]; });
  reindex();
}

// Lookups and derived values, rebuilt after every change (cheap at this scale).
function reindex() {
  const D = S.data;
  const ix = { by: {}, today: todayISO() };
  TABLES.forEach((t) => { ix.by[t] = new Map(D[t].map((r) => [r.id, r])); });

  // Money paid per installment — allocations of voided receipts do not count.
  ix.paid = new Map();
  for (const a of D.allocations) {
    if (ix.by.receipts.get(a.receipt_id)?.voided_at) continue;
    ix.paid.set(a.installment_id, round2((ix.paid.get(a.installment_id) || 0) + Number(a.amount)));
  }
  const group = (list, key) => {
    const m = new Map();
    for (const r of list) {
      if (!m.has(r[key])) m.set(r[key], []);
      m.get(r[key]).push(r);
    }
    return m;
  };
  ix.instOf = group([...D.installments].sort((a, b) => a.seq - b.seq), 'contract_id');
  ix.receiptsOf = group([...D.receipts].sort((a, b) => b.receipt_no - a.receipt_no), 'contract_id');
  ix.unitsOf = group([...D.units].sort((a, b) => a.unit_no.localeCompare(b.unit_no, 'ar', { numeric: true })), 'property_id');
  ix.contractsOfUnit = group(D.contracts, 'unit_id');
  ix.contractsOfTenant = group(D.contracts, 'tenant_id');
  S.ix = ix;
}

const get = (table, id) => S.ix.by[table].get(id);

// Installment with its derived numbers. State is never stored, always computed.
function inst(i) {
  const paid = S.ix.paid.get(i.id) || 0;
  const remaining = round2(i.amount - paid);
  const t = S.ix.today;
  let state = 'upcoming';
  if (remaining <= 0) state = 'paid';
  else if (i.due_date < t) state = 'overdue';
  else if (i.due_date <= addDays(t, 7)) state = 'soon';
  return { ...i, paid, remaining, state, partial: paid > 0 && remaining > 0, late: state === 'overdue' ? daysBetween(i.due_date, t) : 0 };
}
function instTag(x) {
  if (x.state === 'paid') return tag('مدفوع', 'green');
  if (x.state === 'overdue') return tag(`متأخر ${x.late} يوم${x.partial ? ' · جزئي' : ''}`, 'red');
  if (x.partial) return tag('مدفوع جزئياً', 'amber');
  if (x.state === 'soon') return tag('يستحق قريباً', 'amber');
  return tag('غير مستحق', 'gray');
}
// All installments joined with their contract, tenant, unit and property.
function allInstallments() {
  return S.data.installments.map((i) => {
    const c = get('contracts', i.contract_id);
    const u = get('units', c.unit_id);
    return { ...inst(i), contract: c, tenant: get('tenants', c.tenant_id), unit: u, property: get('properties', u.property_id) };
  });
}

// Contract state: 'expired' = still marked active but past its end date.
function contractState(c) {
  const t = S.ix.today;
  if (c.status !== 'active') return c.status;
  if (c.end_date < t) return 'expired';
  if (c.start_date > t) return 'future';
  if (c.end_date <= addDays(t, 60)) return 'ending';
  return 'active';
}
function contractTag(c) {
  const st = contractState(c);
  return {
    active: tag('ساري', 'green'), ending: tag(`ينتهي خلال ${daysBetween(S.ix.today, c.end_date)} يوم`, 'amber'),
    expired: tag('انتهت مدته', 'red'), future: tag('يبدأ لاحقاً', 'blue'),
    ended: tag('منتهٍ', 'gray'), cancelled: tag('مفسوخ', 'gray'),
  }[st];
}
// The contract that currently decides a unit's status (derived, never typed in).
function unitContract(unitId) {
  const list = (S.ix.contractsOfUnit.get(unitId) || []).filter((c) => c.status === 'active');
  return list.find((c) => c.start_date <= S.ix.today) || list[0] || null;
}
function unitState(u) {
  const c = unitContract(u.id);
  if (!c) return 'vacant';
  return c.start_date > S.ix.today ? 'reserved' : 'rented';
}
const UNIT_STATE = { vacant: ['شاغرة', 'amber'], reserved: ['محجوزة', 'blue'], rented: ['مؤجرة', 'green'] };
const unitLabel = (u) => `${get('properties', u.property_id).name} — ${u.unit_no}`;

// ------------------------------------------------------------------ writes
const ERRORS = {
  '23P01': 'على هذه الوحدة عقد ساري في نفس الفترة.',
  23505: 'هذه القيمة مسجلة من قبل (اسم أو رقم مكرر).',
  23503: 'لا يمكن الحذف لوجود سجلات مرتبطة به (عقود أو سندات).',
  23514: 'قيمة غير مقبولة. راجع الحقول.',
  42501: 'لا تملك صلاحية هذا الإجراء.',
  HAS_PAYMENTS: 'لا يمكن إعادة بناء الجدول لوجود سندات قبض على العقد.',
  CONTRACT_LOCKED: 'العقد عليه سندات قبض فلا تُعدَّل قيمته أو مدته. استخدم التجديد أو الإنهاء.',
  OVERPAYMENT: 'المبلغ أكبر من المتبقي على العقد.',
  BAD_AMOUNT: 'المبلغ غير صحيح.',
  REASON_REQUIRED: 'اكتب سبب الإلغاء.',
  USER_NOT_FOUND: 'لا يوجد حساب بهذا البريد. اطلب منه إنشاء حساب أولاً.',
  NOT_OWNER: 'هذا الإجراء لمدير المنشأة فقط.',
  NOT_ALLOWED: 'لا تملك صلاحية هذا الإجراء.',
  invalid_credentials: 'البريد أو كلمة المرور غير صحيحة.',
  user_already_exists: 'هذا البريد مسجل من قبل. استخدم تسجيل الدخول.',
  weak_password: 'كلمة المرور ضعيفة. استخدم 8 أحرف على الأقل.',
  email_not_confirmed: 'فعّل حسابك من الرابط المرسل إلى بريدك أولاً.',
};
function errText(e) {
  if (!e) return 'حدث خطأ.';
  const msg = String(e.message || e);
  return ERRORS[e.code] || ERRORS[msg] || (/fetch|network/i.test(msg) ? 'تعذر الاتصال بالخادم. تحقق من الإنترنت.' : msg);
}
const ok = ({ data, error }) => { if (error) throw error; return data; };

async function insertRow(table, row) {
  const saved = ok(await sb.from(table).insert({ ...row, org_id: S.org.id }).select().single());
  S.data[table].push(saved);
  reindex();
  return saved;
}
async function updateRow(table, id, patch) {
  const saved = ok(await sb.from(table).update(patch).eq('id', id).select().single());
  S.data[table] = S.data[table].map((r) => (r.id === id ? saved : r));
  reindex();
  return saved;
}
async function deleteRow(table, id) {
  ok(await sb.from(table).delete().eq('id', id));
  S.data[table] = S.data[table].filter((r) => r.id !== id);
  reindex();
}
const rpc = async (fn, args) => ok(await sb.rpc(fn, args));

// ------------------------------------------------------------------ UI primitives
function toast(text, isError) {
  const el = h('div', { class: `toast${isError ? ' err' : ''}`, role: 'status' }, text);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), isError ? 6000 : 2800);
}

function openDialog(build) {
  const dlg = h('dialog');
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.append(build(close));
  // Name the dialog after its heading so a screen reader announces what opened.
  const title = dlg.querySelector('h2');
  if (title) { title.id = title.id || `dlg${Date.now()}`; dlg.setAttribute('aria-labelledby', title.id); }
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  return close;
}

// Form dialog. fields: [{name, label, type, options, required, wide, hint, step, min, max, placeholder}]
// type: text | number | date | tel | email | textarea | select.
// onInput(name, api) lets a form react to a change (api.get / api.set).
// onSubmit(values) may throw; the message is shown inside the dialog.
function openForm({ title, fields, values = {}, submit = 'حفظ', onSubmit, onInput, note }) {
  return new Promise((resolve) => {
    openDialog((close) => {
      const inputs = {};
      const err = h('div', { class: 'formerr', role: 'alert' });
      const api = {
        get: (n) => inputs[n].value,
        set: (n, v) => { inputs[n].value = v ?? ''; },
      };
      const rows = fields.filter(Boolean).map((f) => {
        const common = { name: f.name, required: f.required, placeholder: f.placeholder, autocomplete: f.autocomplete || 'off' };
        let input;
        if (f.type === 'select') {
          input = h('select', common,
            f.required && f.options.length > 1 ? h('option', { value: '' }, '— اختر —') : (f.required ? null : h('option', { value: '' }, '—')),
            f.options.map((o) => (typeof o === 'object'
              ? h('option', { value: o.value }, o.label) : h('option', { value: o }, o))));
        } else if (f.type === 'textarea') {
          input = h('textarea', common);
        } else {
          input = h('input', { ...common, type: f.type || 'text', step: f.step || (f.type === 'number' ? 'any' : null), min: f.min, max: f.max, inputmode: f.type === 'number' ? 'decimal' : null });
        }
        input.value = values[f.name] ?? '';
        if (onInput) input.addEventListener('input', () => onInput(f.name, api));
        inputs[f.name] = input;
        return h('label', { class: `field${f.wide || f.type === 'textarea' ? ' wide' : ''}` },
          h('span', { class: f.required ? 'req' : '' }, f.label), input, f.hint ? h('small', {}, f.hint) : null);
      });
      const btn = h('button', { class: 'btn primary', type: 'submit' }, submit);
      const form = h('form', {
        onsubmit: async (e) => {
          e.preventDefault();
          const out = {};
          for (const f of fields.filter(Boolean)) {
            const raw = inputs[f.name].value.trim();
            out[f.name] = raw === '' ? null : (f.type === 'number' ? Number(raw) : raw);
          }
          btn.disabled = true;
          err.textContent = '';
          try {
            const result = await onSubmit(out);
            close();
            resolve(result ?? true);
          } catch (ex) {
            err.textContent = errText(ex);
            btn.disabled = false;
          }
        },
      },
      h('h2', {}, title),
      note ? h('p', { class: 'note' }, note) : null,
      h('div', { class: 'fields' }, rows),
      err,
      h('div', { class: 'dfoot' }, btn,
        h('button', { class: 'btn', type: 'button', onclick: () => { close(); resolve(false); } }, 'إلغاء')));
      return form;
    });
  });
}

function confirmBox(text, yes = 'نعم، احذف', danger = true) {
  return new Promise((resolve) => {
    openDialog((close) => h('div', { class: 'dbody' },
      h('h2', {}, 'تأكيد'),
      h('p', {}, text),
      h('div', { class: 'dfoot' },
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => { close(); resolve(true); } }, yes),
        h('button', { class: 'btn', onclick: () => { close(); resolve(false); } }, 'تراجع'))));
  });
}
// Runs an action and reports a failure as a toast instead of an unhandled rejection.
async function attempt(fn, done) {
  try {
    const out = await fn();
    if (done) toast(done);
    return out;
  } catch (e) {
    toast(errText(e), true);
    return undefined;
  }
}
async function removeRow(table, id, question) {
  if (!(await confirmBox(question))) return false;
  const out = await attempt(async () => { await deleteRow(table, id); return true; }, 'تم الحذف');
  if (out) render();
  return out;
}

// cols: [{label, cell: (row) => node|string, cls}]
// rowHref(row) → hash of the row's detail page: the first cell becomes a real link
// (keyboard and screen reader reach it) and a click anywhere on the row follows it.
function table(cols, rows, { empty = 'لا توجد بيانات.', rowHref, foot, label = 'جدول بيانات' } = {}) {
  if (!rows.length) return h('div', { class: 'empty' }, empty);
  return h('div', { class: 'tablewrap', 'aria-label': label }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map((c) => h('th', {},
      c.label || h('span', { class: 'sr' }, c.sr || (c.cls === 'act' ? 'إجراءات' : 'الحالة')))))),
    h('tbody', {}, rows.map((r) => h('tr', {
      class: rowHref ? 'click' : null,
      onclick: rowHref ? (e) => { if (!e.target.closest('button, a')) go(rowHref(r)); } : null,
    }, cols.map((c, i) => h('td', { class: c.cls },
      rowHref && i === 0 ? h('a', { class: 'rowlink', href: rowHref(r) }, c.cell(r)) : c.cell(r)))))),
    foot ? h('tfoot', {}, h('tr', {}, foot.map((f) => h('td', {}, f)))) : null));
}
// A table wider than its box scrolls sideways: make that box reachable by keyboard.
function markScrollers() {
  for (const w of document.querySelectorAll('.tablewrap')) {
    const scrolls = w.scrollWidth > w.clientWidth + 1;
    if (scrolls) {
      w.tabIndex = 0; w.setAttribute('role', 'group');
      // Named after its card's heading where there is one, so two tables on a screen differ.
      const title = w.closest('section')?.querySelector('h2');
      if (title) { title.id = title.id || `t${Math.random().toString(36).slice(2, 8)}`; w.setAttribute('aria-labelledby', title.id); }
    }
    else { w.removeAttribute('tabindex'); w.removeAttribute('role'); w.removeAttribute('aria-labelledby'); }
  }
}
window.addEventListener('resize', markScrollers);
const card = (title, ...body) => h('section', { class: 'card' }, title ? h('h2', {}, title) : null, body);
const stat = (k, v, cls, sub) => h('div', { class: `stat ${cls || ''}` },
  h('div', { class: 'k' }, k), h('div', { class: 'v' }, v, sub ? h('small', {}, ` ${sub}`) : null));
const kv = (pairs) => h('div', { class: 'kv' }, pairs.filter(Boolean).map(([k, v]) => h('div', {}, h('span', {}, k), h('b', {}, v || '—'))));
const go = (hash) => { location.hash = hash; };

// Saudi mobile → international digits for wa.me links.
function waPhone(phone) {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.startsWith('00')) p = p.slice(2);
  if (p.startsWith('05') && p.length === 10) p = `966${p.slice(1)}`;
  else if (p.startsWith('5') && p.length === 9) p = `966${p}`;
  return p.length >= 11 ? p : '';
}
