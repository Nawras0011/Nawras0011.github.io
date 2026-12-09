// End-to-end check of the Amlak app in a real browser against the local test
// stack (start it first: `bash stack.sh`). Walks the main jobs a user does and
// fails on the first thing that does not behave, or on any browser error.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

// Playwright is installed globally on the machine; require() finds it through NODE_PATH.
const { chromium } = createRequire(import.meta.url)('playwright');

const URL = 'http://localhost:8787/amlak/';
const SHOTS = process.env.SHOTS || '';
const stamp = Date.now();
const iso = (d) => d.toISOString().slice(0, 10);
const monthsAgo = (n) => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - n); return iso(d); };

const browser = await chromium.launch();
const errors = [];
async function newUser(viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, locale: 'ar-SA', acceptDownloads: true, deviceScaleFactor: Number(process.env.DSF || 1) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  // Refused requests (tested on purpose below) log a generic resource error; real script errors still count.
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(`console: ${m.text()}`); });
  await page.goto(URL);
  return page;
}
let step = '';
const say = (s) => { step = s; console.log(`· ${s}`); };
const expect = (cond, msg) => { if (!cond) throw new Error(`${step}: ${msg}`); };
const fill = async (page, values) => {
  for (const [name, v] of Object.entries(values)) {
    const el = page.locator(`dialog [name="${name}"]`);
    if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(typeof v === 'object' ? v : { label: v });
    else await el.fill(String(v));
  }
};
const submit = async (page) => { await page.locator('dialog button[type=submit]').click(); };
const closed = (page) => page.locator('dialog').first().waitFor({ state: 'detached' });
const signUp = async (page, email) => {
  await page.getByRole('button', { name: 'حساب جديد' }).click();
  await page.fill('[name=email]', email);
  await page.fill('[name=password]', 'password123');
  await page.locator('form button[type=submit]').click();
};
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };

try {
  const a = await newUser();
  const emailA = `owner${stamp}@test.local`;

  say('sign up and create the org');
  await signUp(a, emailA);
  await fill(a, { name: 'مكتب الاختبار' });
  await submit(a);
  await a.getByText('ابدأ من هنا').waitFor();

  say('owner, property and units');
  await a.goto(`${URL}#/owners`);
  await a.getByRole('button', { name: '＋ مالك جديد' }).click();
  await fill(a, { name: 'عبدالله المالك', fee_pct: 5 });
  await submit(a); await closed(a);
  await a.goto(`${URL}#/properties`);
  await a.getByRole('button', { name: '＋ عقار جديد' }).click();
  await fill(a, { name: 'عمارة النور', owner_id: 'عبدالله المالك', city: 'القطيف' });
  await submit(a); await closed(a);
  for (const no of ['1', '2']) {
    await a.getByRole('button', { name: '＋ وحدة' }).click();
    await fill(a, { unit_no: no, default_rent: 24000 });
    await submit(a); await closed(a);
  }
  expect(await a.getByText('شاغرة').count() === 2, 'two vacant units expected');

  say('contract with a new tenant builds the schedule');
  await a.getByRole('button', { name: 'تأجير' }).first().click();
  await fill(a, { new_tenant: 'سالم المستأجر', new_phone: '0501234567', start_date: monthsAgo(3), cycle_months: 'شهري' });
  await submit(a);
  await a.getByText('جدول الأقساط').waitFor();
  expect(await a.locator('section:has-text("جدول الأقساط") tbody tr').count() === 12, '12 installments expected');
  expect(await a.locator('section:has-text("جدول الأقساط")').getByText(/متأخر \d+ يوم/).count() === 4, '4 overdue installments expected');

  say('overlapping contract on the same unit is refused by the database');
  const refused = await a.evaluate(async () => {
    const c = S.data.contracts[0];
    const { error } = await sb.from('contracts').insert({ org_id: c.org_id, unit_id: c.unit_id, tenant_id: c.tenant_id, start_date: c.start_date, end_date: c.end_date, annual_rent: 1 });
    return error && errText(error);
  });
  expect(refused === 'على هذه الوحدة عقد ساري في نفس الفترة.', `got: ${refused}`);

  say('receipt is spread oldest-first and can be printed');
  await a.getByRole('button', { name: 'سند قبض' }).first().click();
  await fill(a, { amount: 3000 });           // 2000 + half of the second installment
  await submit(a);
  await a.getByText('رقم السند:').waitFor();
  expect(await a.locator('.receipt tbody tr').count() === 2, 'receipt should cover two installments');
  await shot(a, 'receipt');
  await a.getByRole('button', { name: 'إغلاق' }).click();
  expect(await a.getByText('مدفوع', { exact: true }).count() === 1, 'one paid installment expected');
  expect(await a.getByText(/جزئي/).count() === 1, 'one partial installment expected');

  say('paying more than the contract owes is refused');
  const over = await a.evaluate(async () => {
    const { error } = await sb.rpc('record_receipt', { p_contract: S.data.contracts[0].id, p_amount: 999999 });
    return error && errText(error);
  });
  expect(over === 'المبلغ أكبر من المتبقي على العقد.', `got: ${over}`);

  say('contract terms are frozen once it has receipts');
  await a.getByRole('button', { name: 'تعديل' }).first().click();
  expect(await a.locator('dialog [name=annual_rent]').count() === 0, 'rent must not be editable');
  await a.locator('dialog').getByRole('button', { name: 'إلغاء' }).click();

  say('void the receipt');
  await a.getByRole('button', { name: 'إلغاء السند' }).click();
  await fill(a, { reason: 'شيك مرتجع' });
  await submit(a); await closed(a);
  await a.getByText('ملغى').waitFor();
  expect(await a.getByText('مدفوع', { exact: true }).count() === 0, 'void should return installments to unpaid');

  say('collections list, WhatsApp reminder and dashboard');
  await a.goto(`${URL}#/collections`);
  expect(await a.locator('tbody tr').count() === 4, '4 overdue rows expected');
  const wa = await a.getByRole('link', { name: 'تذكير واتساب' }).first().getAttribute('href');
  expect(wa.startsWith('https://wa.me/966501234567?text='), `bad WhatsApp link ${wa}`);
  await a.getByRole('button', { name: 'سند قبض' }).first().click();
  await submit(a);
  await a.getByRole('button', { name: 'إغلاق' }).click();
  expect(await a.locator('tbody tr').count() === 3, '3 overdue rows after paying one');
  await a.goto(`${URL}#/dashboard`);
  await a.getByText('دفعات متأخرة (3)').waitFor();
  await shot(a, 'dashboard');

  say('maintenance request, finished with a cost that becomes an expense');
  await a.goto(`${URL}#/maintenance`);
  await a.getByRole('button', { name: '＋ طلب صيانة' }).click();
  await fill(a, { title: 'تسريب في المطبخ', priority: 'طارئ' });
  await submit(a); await closed(a);
  await a.getByRole('button', { name: 'تحديث الحالة' }).click();
  await fill(a, { status: 'منجز', cost: 350, assignee: 'أبو خالد' });
  await submit(a); await closed(a);
  await a.goto(`${URL}#/expenses`);
  await a.getByText('أبو خالد').waitFor();
  expect((await a.locator('tfoot').innerText()).includes('350'), 'expense total should be 350');

  say('reports and Excel export');
  await a.goto(`${URL}#/reports`);
  const row = await a.locator('section:has-text("ملخص العقارات") tbody tr').first().innerText();
  // collected 2000, owner expenses 350, fee 5% = 100, owner net 1550
  expect(/2,000/.test(row) && /350/.test(row) && /1,550/.test(row), `summary row wrong: ${row}`);
  const [download] = await Promise.all([a.waitForEvent('download'), a.getByRole('button', { name: 'تصدير إكسل' }).click()]);
  expect((await download.path()) && fs.statSync(await download.path()).size > 3000, 'export file is empty');
  await shot(a, 'reports');

  say('import from Excel');
  await a.goto(`${URL}#/import`);
  const [template] = await Promise.all([a.waitForEvent('download'), a.getByRole('button', { name: 'تنزيل القالب' }).click()]);
  const filled = path.join(path.dirname(await template.path()), 'filled.xlsx');
  const b64 = await a.evaluate(async (tpl) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Uint8Array.from(atob(tpl), (c) => c.charCodeAt(0)).buffer);
    wb.getWorksheet('العقارات').addRow(['برج السلام', 'عمارة', 'الدمام', '', 'شركة السلام']);
    wb.getWorksheet('العقارات').addRow(['عمارة النور']);                                  // exists → skipped
    wb.getWorksheet('الوحدات').addRow(['برج السلام', '101', 'شقة', 'سكني', '1', 30000]);
    wb.getWorksheet('الوحدات').addRow(['برج السلام', 'م1', 'محل', 'تجاري', 'أرضي', 60000]);
    wb.getWorksheet('الوحدات').addRow(['عقار غير موجود', '9']);                           // error row
    wb.getWorksheet('العقود').addRow(['برج السلام', '101', 'منى التاجر', new Date(Date.UTC(2026, 0, 1)), '31/12/2026', 30000, 'ربع سنوي', 2000, '', 7500]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    let s = ''; buf.forEach((x) => { s += String.fromCharCode(x); });
    return btoa(s);
  }, fs.readFileSync(await template.path()).toString('base64'));
  fs.writeFileSync(filled, Buffer.from(b64, 'base64'));
  await a.setInputFiles('input[type=file]', filled);
  await a.getByText('عقود جديدة').waitFor();
  expect((await a.locator('.formerr').innerText()).includes('عقار غير موجود'), 'bad row should be reported');
  await shot(a, 'import');
  await a.getByRole('button', { name: 'استيراد الآن' }).click();
  await a.getByText('تم الاستيراد').first().waitFor();
  const imported = await a.evaluate(() => {
    const c = S.data.contracts.find((x) => get('tenants', x.tenant_id).name === 'منى التاجر');
    const list = S.ix.instOf.get(c.id).map(inst);
    return { props: S.data.properties.length, units: S.data.units.length, n: list.length, paid: list.filter((x) => x.state === 'paid').length, usage: S.data.units.find((u) => u.unit_no === 'م1').usage };
  });
  expect(imported.props === 2 && imported.units === 4, `import counts wrong ${JSON.stringify(imported)}`);
  expect(imported.n === 4 && imported.paid === 1 && imported.usage === 'commercial', `imported contract wrong ${JSON.stringify(imported)}`);

  say('end a contract early');
  await a.goto(`${URL}#/contracts`);
  await a.getByText('سالم المستأجر').click();
  await a.getByRole('button', { name: 'إنهاء' }).click();
  await submit(a); await closed(a);
  await a.getByText('منتهٍ').waitFor();
  expect(await a.locator('section:has-text("جدول الأقساط") tbody tr').count() === 4, 'future installments should be dropped');

  say('keyboard: a table row opens its detail page, focus lands on the heading');
  await a.goto(`${URL}#/contracts`);
  await a.locator('a.rowlink').first().focus();
  await a.keyboard.press('Enter');
  await a.waitForURL(/#\/contract\//);
  await a.waitForFunction(() => document.activeElement.tagName === 'H1', null, { timeout: 5000 })
    .catch(() => expect(false, 'focus should move to the new screen heading'));
  expect((await a.title()).endsWith('— أملاك') && !(await a.title()).startsWith('أملاك'), 'page title should name the screen');
  expect(await a.locator('.nav [aria-current=page]').count() === 1, 'current menu item should be marked');

  say('another account sees nothing, then joins as staff');
  const b = await newUser({ width: 390, height: 800 });
  const emailB = `staff${stamp}@test.local`;
  await signUp(b, emailB);
  await b.getByText('مرحباً بك في أملاك').waitFor();
  const leak = await b.evaluate(async () => {
    const tables = ['orgs', 'properties', 'tenants', 'contracts', 'receipts', 'audit_log'];
    const counts = await Promise.all(tables.map(async (t) => (await sb.from(t).select('*')).data?.length ?? 0));
    return counts.reduce((x, y) => x + y, 0);
  });
  expect(leak === 0, `a stranger can read ${leak} rows`);
  await a.goto(`${URL}#/settings`);
  await a.getByRole('button', { name: '＋ إضافة' }).click();
  await fill(a, { email: emailB });
  await submit(a); await closed(a);
  await a.getByText(emailB).waitFor();
  await b.reload();
  await b.getByText('دفعات متأخرة').waitFor();
  await b.getByRole('button', { name: 'القائمة' }).click();
  await b.getByRole('link', { name: 'العقارات' }).click();
  await b.locator('.pcard h2', { hasText: 'برج السلام' }).waitFor();
  await shot(b, 'mobile-properties');
  await b.goto(`${URL}#/settings`);
  expect(await b.getByRole('button', { name: '＋ إضافة' }).count() === 0, 'staff must not manage users');

  expect(errors.length === 0, `browser errors:\n${errors.join('\n')}`);
  console.log('\nE2E PASSED');
} catch (e) {
  console.error(`\nE2E FAILED — ${e.message}`);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
}
