---
name: amlak-dev
description: Use when changing, extending or debugging the Amlak (أملاك) property management app in this repository — adding a field, table, screen or report, changing the Supabase schema or RLS, fixing a bug in amlak/ or supabase/migrations/, or when a change must be tested or deployed.
---

# تطوير نظام «أملاك»

نظام إدارة عقارات وإيجارات: واجهة ثابتة (بدون build) على GitHub Pages + قاعدة بيانات وتسجيل دخول على Supabase. قواعد المجال (عقود، أقساط، سندات، صيانة) في مهارات الحساب `property-management-app-builder` و`rent-collection-manager` و`maintenance-requests-manager`؛ هذه المهارة تشرح **أين يوجد كل شيء في هذا المستودع وكيف تغيّره بأمان**.

## خريطة الملفات

| المسار | ما فيه |
|---|---|
| `supabase/migrations/*.sql` | كل ما في قاعدة البيانات: الجداول، RLS، الدوال، المشغّلات. مصدر الحقيقة. |
| `amlak/js/core.js` | المساعدات، طبقة البيانات (`insertRow/updateRow/deleteRow/rpc/reload`)، الحالات المشتقة (`inst`, `contractState`, `unitState`)، عناصر الواجهة (`openForm`, `table`, `card`). |
| `amlak/js/views.js` | الشاشات: `VIEWS.<route>` لكل صفحة، ونماذج الإدخال `xxxForm()`. |
| `amlak/js/io.js` | سند القبض المطبوع، التقارير، تصدير واستيراد الإكسل. آخر سطر `boot()`. |
| `amlak/config.js` | رابط مشروع Supabase والمفتاح العام (publishable). |
| `amlak/vendor/` | مكتبات منسوخة محلياً (supabase-js، ExcelJS، الخط). لا CDN. |
| `dev/` | بيئة اختبار محلية: `stack.sh`، `rls-test.sql`، `server.mjs`، `e2e.mjs`. لا تُنشر. |

## قواعد لا تُكسر في هذا الكود

- **كل جدول بيانات فيه `org_id`** وسياسة RLS واحدة: `private.is_member(org_id)`. الجدول الابن يشير لأبيه بمفتاح مركّب `(id, org_id)` حتى لا يشير صف لأب في منشأة أخرى.
- **لا حالة مخزّنة تُكتب يدوياً**: حالة القسط والعقد والوحدة تُحسب (في `core.js` وفي العرض `v_installments`). لا تضف عمود `status` لقسط أو وحدة.
- **سندات القبض لا تُكتب مباشرة**: الجدولان `receipts` و`allocations` للقراءة فقط. الكتابة عبر `record_receipt()` (توزيع الأقدم أولاً + مفتاح منع التكرار) و`void_receipt()`. لا تمنح `insert/update/delete` عليهما.
- **العقد الذي عليه سند مقفل** (`private.contracts_lock`): القيمة والمدة والوحدة والمستأجر لا تتغير. التغيير بتجديد (عقد جديد) أو `terminate_contract()`.
- **جدول الأقساط تبنيه قاعدة البيانات** بمشغّل عند إدراج العقد، وفرق التقريب على القسط الأخير. الواجهة لا تحسب أقساطاً.
- **الواجهة تبني العناصر بـ `h()` فقط**، لا `innerHTML` مع بيانات المستخدم.
- **المبالغ `numeric(12,2)`** في القاعدة و`round2()` في الواجهة. التواريخ نصوص `YYYY-MM-DD`.
- رقم الهوية لا يدخل `audit_log` ولا ملفات التصدير.

## إضافة حقل لجدول موجود

1. ملف هجرة **جديد** `supabase/migrations/000N_<وصف>.sql` فيه `alter table … add column …`. لا تعدّل هجرة سبق تطبيقها على المشروع الحقيقي.
2. أضف الحقل إلى مصفوفة `fields` في النموذج المناسب في `views.js` (النموذج يرسل كل حقوله كما هي إلى الجدول).
3. اعرضه حيث يلزم: عمود في `table([...])` أو زوج في `kv([...])`.
4. إن كان يُستورد: أضف العمود **في آخر** `IMPORT_SHEETS.<sheet>.cols` واقرأه في `planImport` (في `io.js`). الاختبار يملأ صفوف الاستيراد بالترتيب، فعمود في الوسط يزيح بياناته. وإن كان يظهر في تقرير مُصدَّر فأضفه لأعمدة `exportXlsx` في `VIEWS.reports`.
5. غطِّه في `dev/e2e.mjs` (تعبئته في النموذج والتحقق من ظهوره).

## إضافة جدول وشاشة جديدة

1. هجرة جديدة: الجدول مع `org_id`، مفتاح مركّب للأب، `enable row level security`، سياسة `private.is_member(org_id)`، `grant select, insert, update, delete … to authenticated`، ومشغّل `private.audit()`.
2. أضف اسم الجدول إلى `TABLES` في `core.js` (يُحمَّل ويُفهرس تلقائياً).
3. في `views.js`: دالة نموذج + `VIEWS.<name>` + سطر في `NAV`.
4. أضف حالة له في `dev/rls-test.sql` (على الأقل: مستخدم منشأة أخرى لا يراه) وخطوة في `dev/e2e.mjs`.

## الاختبار (إلزامي قبل الدفع)

```bash
cd dev && npm install
bash stack.sh --check                      # يبني قاعدة محلية ويشغّل فحوص القاعدة
bash stack.sh &                            # يشغّل التطبيق على http://localhost:8787/amlak/
until curl -sf -o /dev/null http://localhost:8787/amlak/; do sleep 1; done   # انتظر حتى يجهز
NODE_PATH=$(npm root -g) node e2e.mjs      # اختبار المتصفح الكامل
pkill -f 'node server.mjs'                 # أوقف الخادم بعد الانتهاء
```

المتطلبات: صلاحية root، Postgres 16 مثبت محلياً، وPlaywright مثبت عمومياً (كلها جاهزة في جلسات Claude Code السحابية).

`server.mjs` يحاكي جزءاً صغيراً من واجهة Supabase (فلاتر `eq`، ترتيب، إدراج، تعديل، حذف، `rpc`). إن استخدمت في الواجهة ميزة أخرى من supabase-js (مثل `in()` أو تضمين جداول) فأضفها للمحاكي أو لن يعمل الاختبار المحلي. الاختبار يجب أن ينتهي بـ `DATABASE CHECKS PASSED` و`E2E PASSED`؛ لا تقل «يعمل» قبل رؤيتهما.

## النشر

- **القاعدة**: طبّق ملف الهجرة الجديد على مشروع Supabase بأداة `apply_migration` (اسم المشروع ومعرّفه في جدول الإعداد في `docs/amlak/README.md`؛ إن كان مكتوباً «لم يُنشأ بعد» فلا يوجد ما تنشر عليه: أخبر المستخدم). بعدها شغّل `get_advisors` للأمان.
- **الواجهة**: GitHub Pages ينشر الفرع الافتراضي. الدمج إليه هو النشر؛ لا تدمج بدون طلب صريح.
- رابط تفعيل البريد يعتمد على **Site URL** في إعدادات Auth بمشروع Supabase؛ يجب أن يكون رابط صفحة `amlak/` المنشورة.

## أخطاء شائعة

| الخطأ | الصحيح |
|---|---|
| تعديل `0001_amlak_schema.sql` بعد تطبيقه | هجرة جديدة برقم تالٍ |
| حساب المدفوع من `receipts.amount` | من `allocations` لسندات غير ملغاة (`ix.paid` أو `v_installments`) |
| دالة `security definer` بلا فحص عضوية | أول سطر: `private.is_member(...)` وإلا `raise exception` |
| قراءة جدول بطلب واحد | `fetchAll()` يقرأ صفحات من 1000 صف |
| نص عربي جديد لرمز خطأ من القاعدة داخل الشاشة | أضفه إلى `ERRORS` في `core.js` |
