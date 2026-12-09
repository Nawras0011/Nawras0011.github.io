// Amlak — screens. Each view function returns a DOM node for the current hash route.
'use strict';

const NAV = [
  ['dashboard', 'الرئيسية'], ['properties', 'العقارات'], ['owners', 'الملّاك'], ['tenants', 'المستأجرون'],
  ['contracts', 'العقود'], ['collections', 'التحصيل'], ['expenses', 'المصروفات'],
  ['maintenance', 'الصيانة'], ['reports', 'التقارير'], ['import', 'استيراد من إكسل'], ['settings', 'الإعدادات'],
];
const app = () => document.getElementById('app');
const ui = { collections: 'overdue', contracts: 'current', maintenance: 'open' };   // remembered filters

// ------------------------------------------------------------------ boot & auth
async function boot() {
  if (!sb) {
    app().replaceChildren(h('main', { class: 'auth' }, h('div', { class: 'card' },
      h('h1', {}, 'أملاك'),
      h('p', {}, 'لم يتم ربط النظام بقاعدة البيانات بعد.'),
      h('p', { class: 'muted small' }, 'أضف رابط مشروع Supabase والمفتاح العام في الملف amlak/config.js.'))));
    return;
  }
  sb.auth.onAuthStateChange((event, session) => {
    // Deferred: Supabase forbids calling its API from inside this callback.
    setTimeout(() => {
      if (event === 'PASSWORD_RECOVERY') return askNewPassword();
      if (event === 'SIGNED_OUT') { S.user = null; S.org = null; return authScreen(); }
      if (session && (!S.user || S.user.id !== session.user.id)) { S.user = session.user; return enter(); }
      return null;
    }, 0);
  });
  const { data } = await sb.auth.getSession();
  if (!data.session) authScreen();
}

function authScreen(mode = 'in', message) {
  const err = h('div', { class: 'formerr', role: 'alert' });
  const email = h('input', { type: 'email', required: true, autocomplete: 'email', name: 'email' });
  const pass = h('input', { type: 'password', required: true, minlength: 8, name: 'password', autocomplete: mode === 'in' ? 'current-password' : 'new-password' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, mode === 'in' ? 'دخول' : 'إنشاء الحساب');
  const here = location.origin + location.pathname;

  const submit = async (e) => {
    e.preventDefault();
    btn.disabled = true;
    err.textContent = '';
    try {
      if (mode === 'in') {
        ok(await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value }));
      } else {
        const out = ok(await sb.auth.signUp({ email: email.value.trim(), password: pass.value, options: { emailRedirectTo: here } }));
        if (!out.session) authScreen('in', 'أرسلنا رابط التفعيل إلى بريدك. افتحه ثم سجّل الدخول.');
      }
    } catch (ex) {
      err.textContent = errText(ex);
      btn.disabled = false;
    }
  };
  const forgot = async () => {
    // A self-hosted backend has no mail server, so a reset link cannot be sent.
    if (window.AMLAK_CONFIG.noEmail) { err.textContent = 'اطلب من مدير النظام كلمة مرور مؤقتة لحسابك.'; return; }
    if (!email.value.trim()) { err.textContent = 'اكتب بريدك أولاً.'; return; }
    await attempt(async () => ok(await sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: here })),
      'أرسلنا رابط تغيير كلمة المرور إلى بريدك.');
  };

  app().replaceChildren(h('main', { class: 'auth' }, h('div', { class: 'card' },
    h('h1', {}, 'أملاك'),
    h('div', { class: 'muted' }, 'نظام إدارة العقارات والإيجارات'),
    h('div', { class: 'tabs' },
      h('button', { class: mode === 'in' ? 'on' : '', onclick: () => authScreen('in') }, 'تسجيل الدخول'),
      h('button', { class: mode === 'up' ? 'on' : '', onclick: () => authScreen('up') }, 'حساب جديد')),
    h('form', { onsubmit: submit },
      message ? h('div', { class: 'note' }, message) : null,
      h('label', { class: 'field' }, h('span', {}, 'البريد الإلكتروني'), email),
      h('label', { class: 'field' }, h('span', {}, 'كلمة المرور'), pass,
        mode === 'up' ? h('small', {}, '8 أحرف على الأقل') : null),
      err, btn,
      mode === 'in' ? h('button', { class: 'btn link', type: 'button', onclick: forgot }, 'نسيت كلمة المرور؟') : null))));
}

async function askNewPassword() {
  await openForm({
    title: 'كلمة مرور جديدة',
    fields: [{ name: 'password', label: 'كلمة المرور الجديدة', type: 'password', required: true, wide: true }],
    onSubmit: async (v) => { ok(await sb.auth.updateUser({ password: v.password })); },
  });
}

// After sign-in: find the user's org, or ask for a name and create one.
async function enter() {
  app().replaceChildren(h('p', { class: 'boot' }, 'جارٍ تحميل البيانات…'));
  try {
    let mine = ok(await sb.from('org_members').select('*').eq('user_id', S.user.id).order('created_at'));
    if (!mine.length) {
      const created = await openForm({
        title: 'مرحباً بك في أملاك',
        note: 'اكتب اسم المنشأة أو المكتب الذي تدير عقاراته. إن كنت موظفاً في منشأة قائمة فلا تنشئ واحدة: اطلب من مديرها إضافة بريدك ثم حدّث الصفحة.',
        submit: 'ابدأ',
        fields: [{ name: 'name', label: 'اسم المنشأة', required: true, wide: true }],
        onSubmit: async (v) => { await rpc('create_org', { p_name: v.name }); },
      });
      if (!created) { await sb.auth.signOut(); return; }
      mine = ok(await sb.from('org_members').select('*').eq('user_id', S.user.id).order('created_at'));
    }
    // A user can belong to several orgs; the last one they picked is remembered.
    const pick = mine.find((m) => m.org_id === localStorage.getItem('amlak.org')) || mine[0];
    S.memberships = mine;
    S.role = pick.role;
    S.org = ok(await sb.from('orgs').select('*').eq('id', pick.org_id).single());
    await reload();
    if (!location.hash) location.hash = '#/dashboard';
    render();
  } catch (e) {
    app().replaceChildren(h('main', { class: 'auth' }, h('div', { class: 'card' },
      h('h2', {}, 'تعذر تحميل البيانات'), h('p', {}, errText(e)),
      h('button', { class: 'btn primary', onclick: enter }, 'إعادة المحاولة'),
      ' ', h('button', { class: 'btn', onclick: () => sb.auth.signOut() }, 'تسجيل الخروج'))));
  }
}

// ------------------------------------------------------------------ shell & router
const VIEWS = {};
function render() {
  if (!S.org) return;
  const [name, id] = location.hash.replace(/^#\//, '').split('/');
  const view = VIEWS[name] || VIEWS.dashboard;
  const overdue = S.data.installments.filter((i) => inst(i).state === 'overdue').length;
  const openMaint = S.data.maintenance.filter((m) => MAINT_OPEN.includes(m.status)).length;
  const counts = { collections: overdue, maintenance: openMaint };
  const active = { property: 'properties', contract: 'contracts', tenant: 'tenants' }[name] || name || 'dashboard';

  const setMenu = (open) => { shell.classList.toggle('menu', open); menuBtn.setAttribute('aria-expanded', String(open)); };
  const menuBtn = h('button', { class: 'btn sm', 'aria-label': 'القائمة', 'aria-expanded': 'false', 'aria-controls': 'side',
    onclick: () => setMenu(!shell.classList.contains('menu')) }, '☰');
  const main = h('main', { class: 'main', id: 'main', tabindex: '-1' }, view(id));
  const shell = h('div', { class: 'shell' },
    h('header', { class: 'topbar noprint' }, menuBtn, h('span', {}, S.org.name)),
    h('aside', { class: 'side noprint', id: 'side', onclick: () => setMenu(false) },
      // Skips the menu (on a phone the menu is closed, so there is nothing to skip).
      // Not an in-page #link: the hash is the route.
      h('a', { class: 'skip', href: '#', onclick: (e) => { e.preventDefault(); main.focus(); } }, 'تخطَّ إلى المحتوى'),
      h('div', { class: 'brand' }, h('b', {}, 'أملاك'), h('span', {}, S.org.name)),
      h('nav', { class: 'nav', 'aria-label': 'القائمة الرئيسية' }, NAV.map(([key, label]) => h('a', {
        href: `#/${key}`, class: key === active ? 'on' : '', 'aria-current': key === active ? 'page' : null,
      }, label, counts[key] ? h('span', { class: 'count' }, counts[key]) : null))),
      h('div', { class: 'side-foot' }, S.user.email)),
    main);
  shell.addEventListener('click', (e) => { if (e.target === shell) setMenu(false); });
  shell.addEventListener('keydown', (e) => { if (e.key === 'Escape' && shell.classList.contains('menu')) { setMenu(false); menuBtn.focus(); } });
  app().replaceChildren(shell);
  const h1 = main.querySelector('h1');
  document.title = h1 ? `${h1.textContent} — أملاك` : 'أملاك — إدارة العقارات';
  markScrollers();
}
// A new screen: say so. Focus goes to its heading, which a screen reader then reads.
window.addEventListener('hashchange', () => {
  render(); window.scrollTo(0, 0);
  const h1 = document.querySelector('main h1');
  if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); }
});

const head = (title, actions, crumb) => h('div', { class: 'head' },
  h('div', {}, crumb ? h('div', { class: 'crumb' }, crumb) : null, h('h1', {}, title)),
  h('div', { class: 'actions' }, actions));
const addBtn = (label, fn) => h('button', { class: 'btn primary', onclick: fn }, `＋ ${label}`);
const chips = (key, options) => h('div', { class: 'chips' }, options.map(([v, label]) => h('button', {
  class: `chip${ui[key] === v ? ' on' : ''}`, onclick: () => { ui[key] = v; render(); },
}, label)));

// ------------------------------------------------------------------ dashboard
VIEWS.dashboard = () => {
  const t = S.ix.today;
  const month = t.slice(0, 7);
  const all = allInstallments();
  const overdue = all.filter((x) => x.state === 'overdue').sort((a, b) => a.due_date.localeCompare(b.due_date));
  const week = all.filter((x) => x.state === 'soon').sort((a, b) => a.due_date.localeCompare(b.due_date));
  const dueMonth = all.filter((x) => x.due_date.startsWith(month));
  const collected = sum(S.data.receipts.filter((r) => !r.voided_at && r.paid_on.startsWith(month)), (r) => r.amount);
  const rented = S.data.units.filter((u) => unitState(u) === 'rented').length;
  const units = S.data.units.length;
  const ending = S.data.contracts.filter((c) => ['ending', 'expired'].includes(contractState(c)))
    .sort((a, b) => a.end_date.localeCompare(b.end_date));
  const maint = S.data.maintenance.filter((m) => MAINT_OPEN.includes(m.status));

  const instRow = (x) => [
    { label: 'المستأجر', cell: (r) => r.tenant.name },
    { label: 'الوحدة', cell: (r) => unitLabel(r.unit) },
    { label: 'الاستحقاق', cell: (r) => dateEl(r.due_date) },
    { label: 'المتبقي', cell: (r) => money(r.remaining) },
    x ? { label: '', cls: 'act', cell: (r) => h('button', { class: 'btn sm primary', onclick: () => receiptForm(r.contract, r) }, 'سند قبض') } : null,
  ].filter(Boolean);

  if (!S.data.properties.length) {
    return h('div', {}, head('الرئيسية'),
      card('ابدأ من هنا',
        h('p', {}, 'لا توجد عقارات بعد. أضف أول عقار، أو استورد بياناتك الحالية من ملف إكسل.'),
        h('div', { class: 'filters' },
          addBtn('عقار جديد', () => propertyForm()),
          h('a', { class: 'btn', href: '#/import' }, 'استيراد من إكسل'))));
  }

  return h('div', {},
    head('الرئيسية', [
      addBtn('عقد جديد', () => contractForm()),
      h('button', { class: 'btn', onclick: () => go('#/collections') }, 'سند قبض'),
      h('button', { class: 'btn', onclick: () => maintenanceForm() }, 'طلب صيانة'),
    ]),
    h('div', { class: 'grid stats' },
      stat('العقارات', S.data.properties.length),
      stat('نسبة الإشغال', units ? `${Math.round((rented / units) * 100)}%` : '—', '', units ? `${rented} من ${units}` : ''),
      stat('محصّل هذا الشهر', fmtNum(collected), 'good', 'ر.س'),
      stat('مستحق هذا الشهر', fmtNum(sum(dueMonth, (x) => x.remaining)), '', 'ر.س متبقٍ'),
      stat('المتأخرات', fmtNum(sum(overdue, (x) => x.remaining)), overdue.length ? 'bad' : '', 'ر.س')),
    h('div', { class: 'grid two' },
      card(h('span', {}, `دفعات متأخرة (${overdue.length})`),
        table(instRow(true), overdue.slice(0, 8), { empty: 'لا توجد متأخرات.', rowHref: (r) => `#/contract/${r.contract_id}` })),
      card(h('span', {}, `تستحق خلال 7 أيام (${week.length})`),
        table(instRow(true), week.slice(0, 8), { empty: 'لا توجد دفعات قريبة.', rowHref: (r) => `#/contract/${r.contract_id}` })),
      card(h('span', {}, `عقود تنتهي قريباً أو انتهت مدتها (${ending.length})`),
        table([
          { label: 'المستأجر', cell: (c) => get('tenants', c.tenant_id).name },
          { label: 'الوحدة', cell: (c) => unitLabel(get('units', c.unit_id)) },
          { label: 'النهاية', cell: (c) => dateEl(c.end_date) },
          { label: '', cell: contractTag },
        ], ending.slice(0, 8), { empty: 'لا توجد عقود قاربت على الانتهاء.', rowHref: (c) => `#/contract/${c.id}` })),
      card(h('span', {}, `صيانة مفتوحة (${maint.length})`),
        table([
          { label: '#', cell: (m) => h('span', { class: 'num' }, m.request_no) },
          { label: 'الطلب', cell: (m) => m.title },
          { label: 'العقار', cell: (m) => get('properties', m.property_id).name },
          { label: '', cell: (m) => tag(...MAINT_STATUS[m.status]) },
        ], maint.slice(0, 8), { empty: 'لا توجد طلبات مفتوحة.', rowHref: () => '#/maintenance' }))));
};

// ------------------------------------------------------------------ owners
function ownerForm(o) {
  return openForm({
    title: o ? 'تعديل مالك' : 'مالك جديد',
    values: o || { kind: 'person', fee_pct: 0 },
    fields: [
      { name: 'name', label: 'اسم المالك', required: true },
      { name: 'kind', label: 'النوع', type: 'select', required: true, options: [{ value: 'person', label: 'فرد' }, { value: 'company', label: 'منشأة' }] },
      { name: 'phone', label: 'الجوال', type: 'tel' },
      { name: 'id_number', label: 'الهوية / السجل التجاري' },
      { name: 'iban', label: 'IBAN', placeholder: 'SA…' },
      { name: 'fee_pct', label: 'أتعاب الإدارة %', type: 'number', min: 0, max: 100, hint: 'نسبة من المحصّل. تُستخدم في كشف المالك.' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      const row = { ...v, fee_pct: v.fee_pct ?? 0 };
      const saved = o ? await updateRow('owners', o.id, row) : await insertRow('owners', row);
      render();
      return saved;
    },
  });
}
VIEWS.owners = () => h('div', {},
  head('الملّاك', addBtn('مالك جديد', () => ownerForm())),
  card(null, table([
    { label: 'المالك', cell: (o) => o.name },
    { label: 'الجوال', cell: (o) => h('span', { class: 'num' }, o.phone || '—') },
    { label: 'العقارات', cell: (o) => S.data.properties.filter((p) => p.owner_id === o.id).length },
    { label: 'أتعاب الإدارة', cell: (o) => h('span', { class: 'num' }, `${o.fee_pct}%`) },
    { label: '', cls: 'act', cell: (o) => [
      h('button', { class: 'btn sm', onclick: () => ownerForm(o) }, 'تعديل'),
      h('button', { class: 'btn sm danger', onclick: () => removeRow('owners', o.id, `حذف المالك «${o.name}»؟`) }, 'حذف'),
    ] },
  ], S.data.owners, { empty: 'لا يوجد ملّاك. أضف المالك ثم اربط به عقاراته.' })));

// ------------------------------------------------------------------ properties & units
function propertyForm(p) {
  return openForm({
    title: p ? 'تعديل عقار' : 'عقار جديد',
    values: p || { kind: 'عمارة' },
    fields: [
      { name: 'name', label: 'اسم العقار', required: true, placeholder: 'مثال: عمارة النور' },
      { name: 'kind', label: 'النوع', type: 'select', options: PROPERTY_KINDS },
      { name: 'owner_id', label: 'المالك', type: 'select', options: S.data.owners.map((o) => ({ value: o.id, label: o.name })), hint: S.data.owners.length ? null : 'أضف الملّاك من صفحة «الملّاك».' },
      { name: 'city', label: 'المدينة' },
      { name: 'district', label: 'الحي' },
      { name: 'deed_no', label: 'رقم الصك' },
      { name: 'address', label: 'العنوان', wide: true },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      const saved = p ? await updateRow('properties', p.id, v) : await insertRow('properties', v);
      if (!p) go(`#/property/${saved.id}`);
      render();
    },
  });
}
VIEWS.properties = () => h('div', {},
  head('العقارات', addBtn('عقار جديد', () => propertyForm())),
  S.data.properties.length ? h('div', { class: 'grid pcards' }, S.data.properties.map((p) => {
    const units = S.ix.unitsOf.get(p.id) || [];
    const rented = units.filter((u) => unitState(u) === 'rented').length;
    return h('a', { class: 'card pcard', href: `#/property/${p.id}` },
      h('h2', {}, p.name),
      h('div', { class: 'muted small' }, [p.kind, p.city, p.district].filter(Boolean).join(' · ') || '—'),
      h('div', { class: 'bar' }, h('i', { style: `width:${units.length ? (rented / units.length) * 100 : 0}%` })),
      h('div', { class: 'small' }, units.length ? `${rented} مؤجرة من ${units.length} وحدة` : 'لا توجد وحدات بعد'));
  })) : card(null, h('div', { class: 'empty' }, 'لا توجد عقارات. أضف أول عقار.')));

function unitForm(propertyId, u) {
  return openForm({
    title: u ? 'تعديل وحدة' : 'وحدة جديدة',
    values: u || { kind: 'شقة', usage: 'residential' },
    fields: [
      { name: 'unit_no', label: 'رقم الوحدة', required: true },
      { name: 'kind', label: 'النوع', type: 'select', options: UNIT_KINDS },
      { name: 'usage', label: 'الاستخدام', type: 'select', required: true, options: Object.entries(USAGES).map(([value, label]) => ({ value, label })) },
      { name: 'floor', label: 'الدور' },
      { name: 'rooms', label: 'عدد الغرف', type: 'number', min: 0, step: 1 },
      { name: 'area', label: 'المساحة م²', type: 'number', min: 0 },
      { name: 'default_rent', label: 'الإيجار السنوي المستهدف', type: 'number', min: 0 },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      if (u) await updateRow('units', u.id, v);
      else await insertRow('units', { ...v, property_id: propertyId });
      render();
    },
  });
}
VIEWS.property = (id) => {
  const p = get('properties', id);
  if (!p) return h('div', {}, head('العقار غير موجود'));
  const units = S.ix.unitsOf.get(id) || [];
  const owner = p.owner_id ? get('owners', p.owner_id) : null;
  return h('div', {},
    head(p.name, [
      addBtn('وحدة', () => unitForm(id)),
      h('button', { class: 'btn', onclick: () => propertyForm(p) }, 'تعديل'),
      h('button', { class: 'btn danger', onclick: async () => { if (await removeRow('properties', id, `حذف العقار «${p.name}» وكل وحداته؟`)) go('#/properties'); } }, 'حذف'),
    ], h('a', { href: '#/properties' }, 'العقارات')),
    h('div', { class: 'grid', style: 'margin-bottom:14px' }, card(null, kv([
      ['النوع', p.kind], ['المالك', owner?.name], ['المدينة', p.city], ['الحي', p.district],
      ['رقم الصك', p.deed_no], ['العنوان', p.address], p.notes ? ['ملاحظات', p.notes] : null,
    ]))),
    card(`الوحدات (${units.length})`, table([
      { label: 'الوحدة', cell: (u) => h('b', {}, u.unit_no) },
      { label: 'النوع', cell: (u) => [u.kind, USAGES[u.usage]].filter(Boolean).join(' · ') },
      { label: 'الحالة', cell: (u) => tag(...UNIT_STATE[unitState(u)]) },
      { label: 'المستأجر', cell: (u) => { const c = unitContract(u.id); return c ? get('tenants', c.tenant_id).name : '—'; } },
      { label: 'الإيجار السنوي', cell: (u) => { const c = unitContract(u.id); return money(c ? c.annual_rent : u.default_rent); } },
      { label: '', cls: 'act', cell: (u) => [
        unitContract(u.id)
          ? h('button', { class: 'btn sm', onclick: () => go(`#/contract/${unitContract(u.id).id}`) }, 'العقد')
          : h('button', { class: 'btn sm primary', onclick: () => contractForm({ unit_id: u.id }) }, 'تأجير'),
        h('button', { class: 'btn sm', onclick: () => unitForm(id, u) }, 'تعديل'),
        h('button', { class: 'btn sm danger', onclick: () => removeRow('units', u.id, `حذف الوحدة ${u.unit_no}؟`) }, 'حذف'),
      ] },
    ], units, { empty: 'لا توجد وحدات. أضف وحدات هذا العقار.' })));
};

// ------------------------------------------------------------------ tenants
function tenantForm(t) {
  return openForm({
    title: t ? 'تعديل مستأجر' : 'مستأجر جديد',
    values: t || {},
    fields: [
      { name: 'name', label: 'الاسم', required: true },
      { name: 'phone', label: 'الجوال', type: 'tel', placeholder: '05xxxxxxxx' },
      { name: 'id_number', label: 'الهوية / الإقامة / السجل' },
      { name: 'email', label: 'البريد الإلكتروني', type: 'email' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      const saved = t ? await updateRow('tenants', t.id, v) : await insertRow('tenants', v);
      render();
      return saved;
    },
  });
}
function tenantBalance(tenantId) {
  const cs = S.ix.contractsOfTenant.get(tenantId) || [];
  return sum(cs.flatMap((c) => S.ix.instOf.get(c.id) || []).map(inst).filter((x) => x.state === 'overdue'), (x) => x.remaining);
}
VIEWS.tenants = () => {
  const q = (ui.tenantQ || '').trim();
  const rows = S.data.tenants.filter((t) => !q || `${t.name} ${t.phone || ''}`.includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  return h('div', {},
    head('المستأجرون', addBtn('مستأجر جديد', () => tenantForm())),
    h('div', { class: 'filters' }, h('input', {
      type: 'search', placeholder: 'بحث بالاسم أو الجوال', value: ui.tenantQ || '', id: 'tenantQ',
      oninput: (e) => { ui.tenantQ = e.target.value; render(); const el = document.getElementById('tenantQ'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); },
    })),
    card(null, table([
      { label: 'الاسم', cell: (t) => t.name },
      { label: 'الجوال', cell: (t) => h('span', { class: 'num' }, t.phone || '—') },
      { label: 'عقود سارية', cell: (t) => (S.ix.contractsOfTenant.get(t.id) || []).filter((c) => c.status === 'active').length },
      { label: 'متأخرات', cell: (t) => { const b = tenantBalance(t.id); return b ? h('b', { style: 'color:var(--red)' }, money(b)) : '—'; } },
      { label: '', cls: 'act', cell: (t) => [
        h('button', { class: 'btn sm', onclick: () => tenantForm(t) }, 'تعديل'),
        h('button', { class: 'btn sm danger', onclick: () => removeRow('tenants', t.id, `حذف المستأجر «${t.name}»؟`) }, 'حذف'),
      ] },
    ], rows, { empty: 'لا يوجد مستأجرون.' })));
};

// ------------------------------------------------------------------ contracts
// preset: {unit_id, tenant_id, start_date, annual_rent …}; renewOf: the contract being renewed.
function contractForm(preset = {}, renewOf = null) {
  const free = S.data.units.filter((u) => unitState(u) === 'vacant' || u.id === preset.unit_id);
  if (!S.data.units.length) { toast('أضف عقاراً ووحدة أولاً.', true); return null; }
  if (!free.length) { toast('لا توجد وحدات شاغرة.', true); return null; }
  const start = preset.start_date || S.ix.today;
  const unit0 = preset.unit_id ? get('units', preset.unit_id) : null;
  let endTouched = false;
  return openForm({
    title: renewOf ? 'تجديد عقد' : 'عقد جديد',
    note: renewOf ? 'يُنشأ عقد جديد يبدأ بعد نهاية العقد الحالي، ويبقى القديم في السجل.' : null,
    values: {
      cycle_months: 12, deposit: 0, start_date: start, end_date: addDays(addMonths(start, 12), -1),
      annual_rent: unit0?.default_rent ?? '', ...preset,
    },
    fields: [
      { name: 'unit_id', label: 'الوحدة', type: 'select', required: true, wide: true, options: free.map((u) => ({ value: u.id, label: unitLabel(u) })) },
      { name: 'tenant_id', label: 'المستأجر', type: 'select', options: S.data.tenants.map((t) => ({ value: t.id, label: t.name })), hint: 'أو اكتب مستأجراً جديداً في الحقلين التاليين' },
      !renewOf && { name: 'new_tenant', label: 'مستأجر جديد: الاسم' },
      !renewOf && { name: 'new_phone', label: 'مستأجر جديد: الجوال', type: 'tel' },
      { name: 'start_date', label: 'بداية العقد', type: 'date', required: true },
      { name: 'end_date', label: 'نهاية العقد', type: 'date', required: true },
      { name: 'annual_rent', label: 'الإيجار السنوي (ر.س)', type: 'number', required: true, min: 0 },
      { name: 'cycle_months', label: 'دورية السداد', type: 'select', required: true, options: Object.entries(CYCLES).map(([value, label]) => ({ value, label })) },
      { name: 'deposit', label: 'التأمين', type: 'number', min: 0 },
      { name: 'ejar_no', label: 'رقم عقد «إيجار»' },
      !renewOf && { name: 'paid_before', label: 'مدفوع مسبقاً من هذا العقد', type: 'number', min: 0, hint: 'لعقد قائم تنقله من الإكسل: يُسجَّل سنداً واحداً على أقدم الأقساط.' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onInput: (name, f) => {
      if (name === 'end_date') endTouched = true;
      if (name === 'start_date' && !endTouched && f.get('start_date')) f.set('end_date', addDays(addMonths(f.get('start_date'), 12), -1));
      if (name === 'unit_id') { const u = get('units', f.get('unit_id')); if (u?.default_rent && !f.get('annual_rent')) f.set('annual_rent', u.default_rent); }
    },
    onSubmit: async (v) => {
      const { new_tenant: newName, new_phone: newPhone, paid_before: paidBefore, ...row } = v;
      if (!row.tenant_id && !newName) throw new Error('اختر المستأجر أو اكتب اسم مستأجر جديد.');
      if (row.end_date <= row.start_date) throw new Error('نهاية العقد يجب أن تكون بعد بدايته.');
      if (!row.tenant_id) row.tenant_id = (await insertRow('tenants', { name: newName, phone: newPhone })).id;
      row.cycle_months = Number(row.cycle_months);
      row.deposit = row.deposit ?? 0;
      const saved = await insertRow('contracts', row);
      if (renewOf) await updateRow('contracts', renewOf.id, { status: 'ended' });
      if (paidBefore) {
        await rpc('record_receipt', {
          p_contract: saved.id, p_amount: paidBefore, p_method: 'رصيد سابق',
          p_paid_on: row.start_date < S.ix.today ? row.start_date : S.ix.today,
          p_notes: 'مدفوع قبل إدخال العقد في النظام', p_key: `opening-${saved.id}`,
        });
      }
      await reload(['installments', 'receipts', 'allocations']);   // the schedule is built by the database
      go(`#/contract/${saved.id}`);
      render();
    },
  });
}

VIEWS.contracts = () => {
  const rows = S.data.contracts.filter((c) => {
    const st = contractState(c);
    if (ui.contracts === 'current') return c.status === 'active';
    if (ui.contracts === 'ending') return st === 'ending' || st === 'expired';
    if (ui.contracts === 'past') return c.status !== 'active';
    return true;
  }).sort((a, b) => a.end_date.localeCompare(b.end_date));
  return h('div', {},
    head('العقود', addBtn('عقد جديد', () => contractForm())),
    h('div', { class: 'filters' }, chips('contracts', [['current', 'السارية'], ['ending', 'تنتهي قريباً'], ['past', 'المنتهية'], ['all', 'الكل']])),
    card(null, table([
      { label: 'المستأجر', cell: (c) => get('tenants', c.tenant_id).name },
      { label: 'الوحدة', cell: (c) => unitLabel(get('units', c.unit_id)) },
      { label: 'من', cell: (c) => dateEl(c.start_date) },
      { label: 'إلى', cell: (c) => dateEl(c.end_date) },
      { label: 'الإيجار السنوي', cell: (c) => money(c.annual_rent) },
      { label: 'السداد', cell: (c) => CYCLES[c.cycle_months] },
      { label: 'الحالة', cell: contractTag },
    ], rows, { empty: 'لا توجد عقود في هذا التصنيف.', rowHref: (c) => `#/contract/${c.id}` })));
};

function editContract(c) {
  const locked = (S.ix.receiptsOf.get(c.id) || []).length > 0;
  return openForm({
    title: 'تعديل العقد',
    note: locked ? 'على العقد سندات قبض، فقيمته ومدته ثابتة. لتغييرها استخدم «تجديد» أو «إنهاء».' : 'تغيير القيمة أو المدة أو الدورية يعيد بناء جدول الأقساط.',
    values: c,
    fields: [
      !locked && { name: 'start_date', label: 'بداية العقد', type: 'date', required: true },
      !locked && { name: 'end_date', label: 'نهاية العقد', type: 'date', required: true },
      !locked && { name: 'annual_rent', label: 'الإيجار السنوي (ر.س)', type: 'number', required: true, min: 0 },
      !locked && { name: 'cycle_months', label: 'دورية السداد', type: 'select', required: true, options: Object.entries(CYCLES).map(([value, label]) => ({ value, label })) },
      { name: 'deposit', label: 'التأمين', type: 'number', min: 0 },
      { name: 'ejar_no', label: 'رقم عقد «إيجار»' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      const row = { ...v, deposit: v.deposit ?? 0 };
      if (!locked) row.cycle_months = Number(row.cycle_months);
      await updateRow('contracts', c.id, row);
      const changed = !locked && ['start_date', 'end_date', 'annual_rent', 'cycle_months'].some((k) => String(row[k]) !== String(c[k]));
      if (changed) {
        await rpc('regenerate_installments', { p_contract: c.id });
        await reload(['installments']);
      }
      render();
    },
  });
}
function terminateForm(c) {
  return openForm({
    title: 'إنهاء العقد',
    note: 'تُلغى الأقساط التي تستحق بعد تاريخ الإنهاء، وتبقى الأقساط السابقة غير المدفوعة مستحقة على المستأجر.',
    submit: 'إنهاء العقد',
    values: { date: S.ix.today, status: 'ended' },
    fields: [
      { name: 'date', label: 'تاريخ الإنهاء / الإخلاء', type: 'date', required: true },
      { name: 'status', label: 'النوع', type: 'select', required: true, options: [{ value: 'ended', label: 'انتهاء / إخلاء' }, { value: 'cancelled', label: 'فسخ' }] },
    ],
    onSubmit: async (v) => {
      await rpc('terminate_contract', { p_contract: c.id, p_date: v.date, p_status: v.status });
      await reload(['contracts', 'installments']);
      render();
    },
  });
}
function installmentForm(c, i) {
  return openForm({
    title: i ? `تعديل القسط ${i.seq}` : 'قسط إضافي',
    values: i || { due_date: S.ix.today },
    fields: [
      { name: 'due_date', label: 'تاريخ الاستحقاق', type: 'date', required: true },
      { name: 'amount', label: 'المبلغ (ر.س)', type: 'number', required: true, min: 0 },
    ],
    onSubmit: async (v) => {
      if (i) await updateRow('installments', i.id, v);
      else await insertRow('installments', { ...v, contract_id: c.id, seq: Math.max(0, ...(S.ix.instOf.get(c.id) || []).map((x) => x.seq)) + 1 });
      render();
    },
  });
}

VIEWS.contract = (id) => {
  const c = get('contracts', id);
  if (!c) return h('div', {}, head('العقد غير موجود'));
  const t = get('tenants', c.tenant_id);
  const u = get('units', c.unit_id);
  const list = (S.ix.instOf.get(id) || []).map(inst);
  const receipts = S.ix.receiptsOf.get(id) || [];
  const total = sum(list, (x) => x.amount);
  const paid = sum(list, (x) => x.paid);
  const active = c.status === 'active';
  return h('div', {},
    head(`عقد ${t.name}`, [
      active ? h('button', { class: 'btn primary', onclick: () => receiptForm(c) }, 'سند قبض') : null,
      active ? h('button', { class: 'btn', onclick: () => contractForm({ unit_id: c.unit_id, tenant_id: c.tenant_id, start_date: addDays(c.end_date, 1), end_date: addDays(addMonths(addDays(c.end_date, 1), 12), -1), annual_rent: c.annual_rent, cycle_months: c.cycle_months, deposit: c.deposit }, c) }, 'تجديد') : null,
      h('button', { class: 'btn', onclick: () => editContract(c) }, 'تعديل'),
      active ? h('button', { class: 'btn danger', onclick: () => terminateForm(c) }, 'إنهاء') : null,
      receipts.length ? null : h('button', { class: 'btn danger', onclick: async () => { if (await removeRow('contracts', id, 'حذف هذا العقد وجدول أقساطه؟')) { await reload(['installments']); go('#/contracts'); } } }, 'حذف'),
    ], h('a', { href: '#/contracts' }, 'العقود')),
    h('div', { class: 'grid', style: 'margin-bottom:14px' }, card(null, kv([
      ['الحالة', contractTag(c)],
      ['الوحدة', h('a', { href: `#/property/${u.property_id}` }, unitLabel(u))],
      ['المستأجر', t.name], ['الجوال', h('span', { class: 'num' }, t.phone || '—')],
      ['البداية', h('span', {}, dateEl(c.start_date), h('div', { class: 'muted small' }, hijri(c.start_date)))],
      ['النهاية', h('span', {}, dateEl(c.end_date), h('div', { class: 'muted small' }, hijri(c.end_date)))],
      ['الإيجار السنوي', money(c.annual_rent)], ['السداد', CYCLES[c.cycle_months]],
      ['التأمين', money(c.deposit)], ['رقم «إيجار»', c.ejar_no],
      ['إجمالي الأقساط', money(total)], ['المدفوع', money(paid)], ['المتبقي', money(total - paid)],
      c.notes ? ['ملاحظات', c.notes] : null,
    ]))),
    h('div', { class: 'grid two' },
      card(h('span', {}, 'جدول الأقساط', ' ', h('button', { class: 'btn sm', onclick: () => installmentForm(c) }, '＋ قسط')),
        table([
          { label: '#', cell: (x) => x.seq },
          { label: 'الاستحقاق', cell: (x) => dateEl(x.due_date) },
          { label: 'المبلغ', cell: (x) => money(x.amount) },
          { label: 'المدفوع', cell: (x) => money(x.paid) },
          { label: 'الحالة', cell: instTag },
          { label: '', cls: 'act', cell: (x) => [
            x.remaining > 0 ? h('button', { class: 'btn sm primary', onclick: () => receiptForm(c, x) }, 'قبض') : null,
            x.paid === 0 ? h('button', { class: 'btn sm', onclick: () => installmentForm(c, x) }, 'تعديل') : null,
            x.paid === 0 ? h('button', { class: 'btn sm danger', onclick: () => removeRow('installments', x.id, `حذف القسط ${x.seq}؟`) }, 'حذف') : null,
          ] },
        ], list, { empty: 'لا توجد أقساط.' })),
      card('سندات القبض', table([
        { label: 'السند', cell: (r) => h('span', { class: 'num' }, r.receipt_no) },
        { label: 'التاريخ', cell: (r) => dateEl(r.paid_on) },
        { label: 'المبلغ', cell: (r) => money(r.amount) },
        { label: 'الطريقة', cell: (r) => (r.voided_at ? tag('ملغى', 'red') : r.method || '—') },
        { label: '', cls: 'act', cell: (r) => [
          h('button', { class: 'btn sm', onclick: () => showReceipt(r) }, 'عرض'),
          r.voided_at ? null : h('button', { class: 'btn sm danger', onclick: () => voidForm(r) }, 'إلغاء السند'),
        ] },
      ], receipts, { empty: 'لا توجد سندات.' }))));
};

// ------------------------------------------------------------------ receipts
// One receipt per payment; the database spreads it over the oldest unpaid
// installments (starting with `first` when the user clicked a specific one).
function receiptForm(c, first) {
  const owed = sum((S.ix.instOf.get(c.id) || []).map(inst), (x) => x.remaining);
  if (owed <= 0) { toast('لا يوجد متبقٍ على هذا العقد.'); return null; }
  const key = crypto.randomUUID();   // same key on a retry → the database returns the same receipt
  return openForm({
    title: `سند قبض — ${get('tenants', c.tenant_id).name}`,
    note: `${unitLabel(get('units', c.unit_id))} · المتبقي على العقد ${fmtNum(owed)} ر.س. يُوزَّع المبلغ على الأقساط الأقدم أولاً.`,
    submit: 'حفظ السند',
    values: { amount: first ? first.remaining : '', paid_on: S.ix.today, method: METHODS[0] },
    fields: [
      { name: 'amount', label: 'المبلغ المستلم (ر.س)', type: 'number', required: true, min: 0.01, max: owed },
      { name: 'paid_on', label: 'تاريخ الاستلام', type: 'date', required: true, max: S.ix.today },
      { name: 'method', label: 'طريقة الدفع', type: 'select', required: true, options: METHODS },
      { name: 'reference', label: 'رقم المرجع / الشيك' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      const r = await rpc('record_receipt', {
        p_contract: c.id, p_amount: v.amount, p_paid_on: v.paid_on, p_method: v.method,
        p_reference: v.reference, p_notes: v.notes, p_key: key, p_installment: first?.id ?? null,
      });
      await reload(['receipts', 'allocations']);
      render();
      showReceipt(get('receipts', r.id));
    },
  });
}
function voidForm(r) {
  return openForm({
    title: `إلغاء السند رقم ${r.receipt_no}`,
    note: 'السند لا يُحذف: يبقى في السجل ملغى مع السبب، وتعود أقساطه غير مدفوعة.',
    submit: 'إلغاء السند',
    fields: [{ name: 'reason', label: 'سبب الإلغاء', required: true, wide: true, placeholder: 'مثال: شيك مرتجع، إدخال خاطئ' }],
    onSubmit: async (v) => {
      await rpc('void_receipt', { p_receipt: r.id, p_reason: v.reason });
      await reload(['receipts']);
      render();
    },
  });
}

VIEWS.collections = () => {
  const month = S.ix.today.slice(0, 7);
  const prop = ui.collProp || '';
  const rows = allInstallments().filter((x) => {
    if (prop && x.property.id !== prop) return false;
    if (ui.collections === 'overdue') return x.state === 'overdue';
    if (ui.collections === 'month') return x.due_date.startsWith(month) && x.state !== 'paid';
    if (ui.collections === 'upcoming') return x.state === 'soon' || x.state === 'upcoming';
    if (ui.collections === 'paid') return x.state === 'paid';
    return true;
  }).sort((a, b) => (ui.collections === 'paid' ? b.due_date.localeCompare(a.due_date) : a.due_date.localeCompare(b.due_date)));
  const remind = (x) => {
    const phone = waPhone(x.tenant.phone);
    if (!phone) return null;
    const text = `السلام عليكم ${x.tenant.name}، نذكّركم بدفعة إيجار الوحدة ${x.unit.unit_no} (${x.property.name}) المستحقة بتاريخ ${fmtDate(x.due_date)} بمبلغ ${fmtNum(x.remaining)} ريال. شاكرين تعاونكم.`;
    return h('a', { class: 'btn sm', target: '_blank', rel: 'noopener', href: `https://wa.me/${phone}?text=${encodeURIComponent(text)}` }, 'تذكير واتساب');
  };
  return h('div', {},
    head('التحصيل', h('button', { class: 'btn', onclick: () => exportCollections(rows) }, 'تصدير إكسل')),
    h('div', { class: 'filters' },
      chips('collections', [['overdue', 'المتأخرة'], ['month', 'هذا الشهر'], ['upcoming', 'القادمة'], ['paid', 'المدفوعة'], ['all', 'الكل']]),
      h('select', { 'aria-label': 'العقار', onchange: (e) => { ui.collProp = e.target.value; render(); } },
        h('option', { value: '' }, 'كل العقارات'),
        S.data.properties.map((p) => h('option', { value: p.id, selected: p.id === prop }, p.name)))),
    card(null, table([
      { label: 'المستأجر', cell: (x) => x.tenant.name },
      { label: 'الوحدة', cell: (x) => unitLabel(x.unit) },
      { label: 'الاستحقاق', cell: (x) => dateEl(x.due_date) },
      { label: 'القسط', cell: (x) => money(x.amount) },
      { label: 'المتبقي', cell: (x) => h('b', {}, money(x.remaining)) },
      { label: 'الحالة', cell: instTag },
      { label: '', cls: 'act', cell: (x) => (x.remaining > 0 ? [remind(x), h('button', { class: 'btn sm primary', onclick: () => receiptForm(x.contract, x) }, 'سند قبض')] : null) },
    ], rows, {
      empty: ui.collections === 'overdue' ? 'لا توجد دفعات متأخرة.' : 'لا توجد دفعات في هذا التصنيف.',
      rowHref: (x) => `#/contract/${x.contract_id}`,
      foot: ['الإجمالي', '', '', money(sum(rows, (x) => x.amount)), money(sum(rows, (x) => x.remaining)), '', ''],
    })));
};

// ------------------------------------------------------------------ expenses
function expenseForm(e, preset = {}) {
  if (!S.data.properties.length) { toast('أضف عقاراً أولاً.', true); return null; }
  return openForm({
    title: e ? 'تعديل مصروف' : 'مصروف جديد',
    values: e || { spent_on: S.ix.today, category: EXPENSE_CATS[0], charge_to: 'owner', property_id: S.data.properties.length === 1 ? S.data.properties[0].id : '', ...preset },
    fields: [
      { name: 'property_id', label: 'العقار', type: 'select', required: true, options: S.data.properties.map((p) => ({ value: p.id, label: p.name })) },
      { name: 'unit_id', label: 'الوحدة (اختياري)', type: 'select', options: S.data.units.map((u) => ({ value: u.id, label: unitLabel(u) })) },
      { name: 'spent_on', label: 'التاريخ', type: 'date', required: true },
      { name: 'amount', label: 'المبلغ (ر.س)', type: 'number', required: true, min: 0.01 },
      { name: 'category', label: 'التصنيف', type: 'select', options: EXPENSE_CATS },
      { name: 'charge_to', label: 'على حساب', type: 'select', required: true, options: Object.entries(CHARGE).map(([value, label]) => ({ value, label })) },
      { name: 'vendor', label: 'المورّد / الجهة' },
      { name: 'notes', label: 'ملاحظات', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      if (v.unit_id && get('units', v.unit_id).property_id !== v.property_id) throw new Error('الوحدة المختارة ليست من هذا العقار.');
      if (e) await updateRow('expenses', e.id, v);
      else await insertRow('expenses', v);
      render();
    },
  });
}
VIEWS.expenses = () => {
  const prop = ui.expProp || '';
  const rows = S.data.expenses.filter((e) => !prop || e.property_id === prop)
    .sort((a, b) => b.spent_on.localeCompare(a.spent_on));
  return h('div', {},
    head('المصروفات', addBtn('مصروف جديد', () => expenseForm())),
    h('div', { class: 'filters' }, h('select', { 'aria-label': 'العقار', onchange: (e) => { ui.expProp = e.target.value; render(); } },
      h('option', { value: '' }, 'كل العقارات'),
      S.data.properties.map((p) => h('option', { value: p.id, selected: p.id === prop }, p.name)))),
    card(null, table([
      { label: 'التاريخ', cell: (e) => dateEl(e.spent_on) },
      { label: 'العقار', cell: (e) => get('properties', e.property_id).name + (e.unit_id ? ` — ${get('units', e.unit_id).unit_no}` : '') },
      { label: 'التصنيف', cell: (e) => e.category || '—' },
      { label: 'على حساب', cell: (e) => CHARGE[e.charge_to] },
      { label: 'المورّد', cell: (e) => e.vendor || '—' },
      { label: 'المبلغ', cell: (e) => money(e.amount) },
      { label: '', cls: 'act', cell: (e) => [
        h('button', { class: 'btn sm', onclick: () => expenseForm(e) }, 'تعديل'),
        h('button', { class: 'btn sm danger', onclick: () => removeRow('expenses', e.id, 'حذف هذا المصروف؟') }, 'حذف'),
      ] },
    ], rows, { empty: 'لا توجد مصروفات.', foot: ['الإجمالي', '', '', '', '', money(sum(rows, (e) => e.amount)), ''] })));
};

// ------------------------------------------------------------------ maintenance
function maintenanceForm(m) {
  if (!S.data.properties.length) { toast('أضف عقاراً أولاً.', true); return null; }
  return openForm({
    title: m ? `طلب صيانة رقم ${m.request_no}` : 'طلب صيانة جديد',
    values: m || { priority: 'normal', category: MAINT_CATS[0], reported_on: S.ix.today, property_id: S.data.properties.length === 1 ? S.data.properties[0].id : '' },
    fields: [
      { name: 'property_id', label: 'العقار', type: 'select', required: true, options: S.data.properties.map((p) => ({ value: p.id, label: p.name })) },
      { name: 'unit_id', label: 'الوحدة (فارغ = مرفق مشترك)', type: 'select', options: S.data.units.map((u) => ({ value: u.id, label: unitLabel(u) })) },
      { name: 'title', label: 'وصف مختصر', required: true, wide: true },
      { name: 'category', label: 'التصنيف', type: 'select', options: MAINT_CATS },
      { name: 'priority', label: 'الأولوية', type: 'select', required: true, options: Object.entries(PRIORITY).map(([value, [label]]) => ({ value, label })) },
      { name: 'assignee', label: 'الفني / المقاول' },
      { name: 'reported_on', label: 'تاريخ البلاغ', type: 'date', required: true },
      { name: 'details', label: 'التفاصيل', type: 'textarea' },
    ],
    onSubmit: async (v) => {
      if (v.unit_id && get('units', v.unit_id).property_id !== v.property_id) throw new Error('الوحدة المختارة ليست من هذا العقار.');
      if (m) await updateRow('maintenance', m.id, v);
      else await insertRow('maintenance', { ...v, status: v.assignee ? 'assigned' : 'new', request_no: 0 });
      render();
    },
  });
}
// Moving a request forward. Finishing it requires saying who bears the cost;
// a cost entered here becomes an expense linked to the request.
function maintenanceStatus(m) {
  return openForm({
    title: `تحديث الطلب رقم ${m.request_no}`,
    values: { status: m.status, charge_to: m.charge_to || 'owner', assignee: m.assignee, reject_reason: m.reject_reason },
    fields: [
      { name: 'status', label: 'الحالة', type: 'select', required: true, wide: true, options: Object.entries(MAINT_STATUS).map(([value, [label]]) => ({ value, label })) },
      { name: 'assignee', label: 'الفني / المقاول' },
      { name: 'charge_to', label: 'التكلفة على', type: 'select', required: true, options: Object.entries(CHARGE).map(([value, label]) => ({ value, label })) },
      { name: 'cost', label: 'التكلفة (ر.س)', type: 'number', min: 0, hint: 'تُسجَّل مصروفاً مرتبطاً بالطلب عند الإنجاز.' },
      { name: 'reject_reason', label: 'سبب الرفض (عند الرفض)' },
    ],
    onSubmit: async (v) => {
      const finished = ['done', 'closed'].includes(v.status);
      if (v.status === 'rejected' && !v.reject_reason) throw new Error('اكتب سبب الرفض.');
      await updateRow('maintenance', m.id, {
        status: v.status, assignee: v.assignee, charge_to: v.charge_to, reject_reason: v.reject_reason,
        closed_on: finished || v.status === 'rejected' ? (m.closed_on || S.ix.today) : null,
      });
      if (finished && v.cost > 0) {
        await insertRow('expenses', {
          property_id: m.property_id, unit_id: m.unit_id, maintenance_id: m.id, spent_on: S.ix.today,
          category: 'صيانة', amount: v.cost, charge_to: v.charge_to, vendor: v.assignee,
          notes: `طلب صيانة رقم ${m.request_no}: ${m.title}`,
        });
      }
      render();
    },
  });
}
VIEWS.maintenance = () => {
  const order = { urgent: 0, normal: 1, deferred: 2 };
  const rows = S.data.maintenance.filter((m) => {
    if (ui.maintenance === 'open') return MAINT_OPEN.includes(m.status);
    if (ui.maintenance === 'done') return !MAINT_OPEN.includes(m.status);
    return true;
  }).sort((a, b) => order[a.priority] - order[b.priority] || b.request_no - a.request_no);
  const costOf = (m) => sum(S.data.expenses.filter((e) => e.maintenance_id === m.id), (e) => e.amount);
  return h('div', {},
    head('الصيانة', addBtn('طلب صيانة', () => maintenanceForm())),
    h('div', { class: 'filters' }, chips('maintenance', [['open', 'المفتوحة'], ['done', 'المنتهية'], ['all', 'الكل']])),
    card(null, table([
      { label: '#', cell: (m) => h('span', { class: 'num' }, m.request_no) },
      { label: 'الطلب', cell: (m) => [m.title, m.priority === 'urgent' ? [' ', tag('طارئ', 'red')] : null] },
      { label: 'العقار', cell: (m) => get('properties', m.property_id).name + (m.unit_id ? ` — ${get('units', m.unit_id).unit_no}` : '') },
      { label: 'التصنيف', cell: (m) => m.category || '—' },
      { label: 'المسند إليه', cell: (m) => m.assignee || '—' },
      { label: 'البلاغ', cell: (m) => dateEl(m.reported_on) },
      { label: 'التكلفة', cell: (m) => (costOf(m) ? money(costOf(m)) : '—') },
      { label: 'الحالة', cell: (m) => tag(...MAINT_STATUS[m.status]) },
      { label: '', cls: 'act', cell: (m) => [
        h('button', { class: 'btn sm primary', onclick: () => maintenanceStatus(m) }, 'تحديث الحالة'),
        h('button', { class: 'btn sm', onclick: () => maintenanceForm(m) }, 'تعديل'),
        h('button', { class: 'btn sm danger', onclick: () => removeRow('maintenance', m.id, `حذف طلب الصيانة رقم ${m.request_no}؟`) }, 'حذف'),
      ] },
    ], rows, { empty: 'لا توجد طلبات صيانة في هذا التصنيف.' })));
};

// ------------------------------------------------------------------ settings
async function switchOrg() {
  const orgs = await attempt(async () => ok(await sb.from('orgs').select('*')));
  if (!orgs) return;
  await openForm({
    title: 'التبديل إلى منشأة أخرى', submit: 'انتقال', values: { org: S.org.id },
    fields: [{ name: 'org', label: 'المنشأة', type: 'select', required: true, wide: true, options: orgs.map((o) => ({ value: o.id, label: o.name })) }],
    onSubmit: async (v) => { localStorage.setItem('amlak.org', v.org); location.hash = '#/dashboard'; await enter(); },
  });
}
VIEWS.settings = () => {
  const box = h('div', { class: 'empty' }, 'جارٍ التحميل…');
  const isOwner = S.role === 'owner';
  const load = async () => {
    const members = await attempt(async () => ok(await sb.from('org_members').select('*').eq('org_id', S.org.id).order('created_at')));
    if (!members) return;
    box.replaceWith(table([
      { label: 'البريد', cell: (m) => h('span', { class: 'num' }, m.email) },
      { label: 'الصلاحية', cell: (m) => (m.role === 'owner' ? tag('مدير', 'green') : tag('موظف', 'gray')) },
      { label: '', cls: 'act', cell: (m) => (isOwner && m.role !== 'owner' ? h('button', {
        class: 'btn sm danger',
        onclick: async () => {
          if (!(await confirmBox(`إزالة ${m.email} من المنشأة؟`, 'نعم، أزله'))) return;
          await attempt(async () => ok(await sb.from('org_members').delete().eq('org_id', S.org.id).eq('user_id', m.user_id)), 'تمت الإزالة');
          render();
        },
      }, 'إزالة') : null) },
    ], members));
  };
  load();
  return h('div', {},
    head('الإعدادات', h('button', { class: 'btn', onclick: () => sb.auth.signOut() }, 'تسجيل الخروج')),
    h('div', { class: 'grid two' },
      card('المنشأة', kv([['الاسم', S.org.name], ['حسابك', S.user.email], ['صلاحيتك', isOwner ? 'مدير' : 'موظف']]),
        isOwner ? h('p', {}, h('button', {
          class: 'btn',
          onclick: () => openForm({
            title: 'اسم المنشأة', values: S.org,
            fields: [{ name: 'name', label: 'الاسم', required: true, wide: true }],
            onSubmit: async (v) => { S.org = ok(await sb.from('orgs').update({ name: v.name }).eq('id', S.org.id).select().single()); render(); },
          }),
        }, 'تغيير الاسم')) : null,
        S.memberships.length > 1 ? h('p', {}, h('button', { class: 'btn', onclick: switchOrg }, 'التبديل إلى منشأة أخرى')) : null),
      card(h('span', {}, 'المستخدمون', ' ', isOwner ? h('button', {
        class: 'btn sm primary',
        onclick: () => openForm({
          title: 'إضافة مستخدم',
          note: 'يجب أن ينشئ الشخص حساباً في النظام أولاً بنفس البريد، ثم تضيفه هنا ليشاركك نفس البيانات.',
          submit: 'إضافة',
          fields: [{ name: 'email', label: 'البريد الإلكتروني', type: 'email', required: true, wide: true }],
          onSubmit: async (v) => { await rpc('add_member', { p_org: S.org.id, p_email: v.email }); render(); },
        }),
      }, '＋ إضافة') : null), box)));
};

