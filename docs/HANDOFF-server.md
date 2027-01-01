# Hand-off إلى Claude على السيرفر — أملاك

أنت (Claude على سيرفر المستخدم) تستلم هذا الملف من جلسة Claude Code السحابية. المطلوب: **اختر منه ما يفيدك على السيرفر فقط** ولا تثبّت الباقي. لا تنفّذ شيئاً مدمّراً (حذف، تطبيق هجرات، إعادة ضبط) بدون تأكيد صريح من المستخدم.

## 0) الوضع
- المشروع: «أملاك» لإدارة العقارات (مستودع `Nawras0011/Nawras0011.github.io`). الواجهة على GitHub Pages، والخلفية على هذا السيرفر: Docker Compose في `/opt/amlak` (Postgres 16 + GoTrue + PostgREST + Caddy). متوافقة مع supabase-js لكنها **ليست Supabase سحابياً**.
- الهجرات: `supabase/migrations/*.sql`، تُطبَّق بـ `sudo bash /opt/amlak/install.sh` (يطبّق غير المطبّق فقط، مسجّل في `private.applied_migrations`).
- أوامر جاهزة: `install.sh status | backup | lock | unlock | reset-password <بريد>`. نسخ ليلية في `/opt/amlak/backups` (14 يوماً). الأسرار في `/opt/amlak/.env`: لا تطبعها ولا ترسلها لأحد.
- الفرع الافتراضي `main` = نشر الواجهة. لا دمج إليه بدون طلب المستخدم.

## 1) ما أنصح بأخذه (مرتب بالأولوية)
1. **مهارتا المشروع** (نصّهما الكامل في القسم 3 و4): انسخهما إلى `.claude/skills/amlak-dev/SKILL.md` و`.claude/skills/amlak-reports/SKILL.md`. أو ببساطة اسحب المستودع فهما موجودتان فيه.
2. **مهارات عامة تفيد السيرفر** (تُثبَّت من الإضافات إن كانت متاحة عندك، وإلا تجاهلها):
   - `superpowers:systematic-debugging`, `verification-before-completion`, `test-driven-development`
   - `engineering:debug`, `deploy-checklist`, `incident-response`, `documentation`, `testing-strategy`
   - `security-review`, `code-review`
3. **وكلاء مفيدون:** `Explore` (بحث قراءة فقط)، `Plan` (تخطيط)، `general-purpose`.

## 2) ما لا يلزمك (تجاهله)
التسويق والسوشال والإعلانات (`social-media-skills`, `supermetrics-marketing`, `adwhispr-ads`, `arcads`, `small-business`, `founderos`)، وسائط الفيديو والصوت (`creative-claw`, `remotion`, `ffmpeg-llm`, `heimdall`)، التصميم (`figma`, `design*`, `doom*`, `vectorlab*`)، وVercel وn8n وbase44 وSEO. لا علاقة لها بخادم أملاك.

## 3) مهارة amlak-dev (النص الكامل)
````markdown
---
name: amlak-dev
description: Use when changing, extending or debugging the Amlak (أملاك) property management app in this repository — adding a field, table, screen or report, changing the Supabase schema or RLS, fixing a bug in amlak/ or supabase/migrations/, or when a change must be tested or deployed.
---

# تطوير نظام «أملاك»

نظام إدارة عقارات وإيجارات: واجهة ثابتة (بدون build) على GitHub Pages + قاعدة بيانات وتسجيل دخول بواجهة متوافقة مع Supabase مستضافة على سيرفر المستخدم (`server/`). قواعد المجال (عقود، أقساط، سندات، صيانة) في مهارات الحساب `property-management-app-builder` و`rent-collection-manager` و`maintenance-requests-manager`؛ هذه المهارة تشرح **أين يوجد كل شيء في هذا المستودع وكيف تغيّره بأمان**.

## خريطة الملفات

| المسار | ما فيه |
|---|---|
| `supabase/migrations/*.sql` | كل ما في قاعدة البيانات: الجداول، RLS، الدوال، المشغّلات. مصدر الحقيقة. |
| `amlak/js/core.js` | المساعدات، طبقة البيانات (`insertRow/updateRow/deleteRow/rpc/reload`)، الحالات المشتقة (`inst`, `contractState`, `unitState`)، عناصر الواجهة (`openForm`, `table`, `card`). |
| `amlak/js/views.js` | الشاشات: `VIEWS.<route>` لكل صفحة، ونماذج الإدخال `xxxForm()`. |
| `amlak/js/io.js` | سند القبض المطبوع، التقارير، تصدير واستيراد الإكسل. آخر سطر `boot()`. |
| `amlak/config.js` | رابط الخادم والمفتاح العام (anon). |
| `server/` | الخادم المستضاف ذاتياً: `install.sh`، `docker-compose.yml`، `Caddyfile`، `db/init.sh`. |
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

- **الخادم**: مستضاف ذاتياً على سيرفر المستخدم (Oracle Cloud) من مجلد `server/`: Postgres + GoTrue + PostgREST + Caddy بـDocker Compose، متوافق مع supabase-js (المسارات `/auth/v1` و`/rest/v1`). ليس مشروع Supabase سحابي؛ أدوات Supabase MCP لا تصل إليه.
- **القاعدة**: الهجرة الجديدة تُطبَّق بإعادة تشغيل المثبّت على السيرفر (`sudo bash /opt/amlak/install.sh`)؛ ينزّل الفرع الافتراضي ويطبّق الملفات غير المطبّقة فقط (مسجّلة في `private.applied_migrations`). أي أن الهجرة يجب أن تكون مدموجة في الفرع الافتراضي أولاً، والمستخدم هو من يشغّل الأمر (لا وصول لنا للسيرفر).
- **الواجهة**: GitHub Pages ينشر الفرع الافتراضي. الدمج إليه هو النشر؛ لا تدمج بدون طلب صريح.
- لا خادم بريد: `GOTRUE_MAILER_AUTOCONFIRM=true`، ولا رسائل استعادة كلمة المرور (البديل `install.sh reset-password`). CORS في `server/Caddyfile` مقصور على أصل صفحة GitHub Pages.
- تعديل `server/` يُختبر محلياً بـDocker: `AMLAK_SKIP_SYSTEM=1 AMLAK_SRC=$PWD AMLAK_DIR=<مجلد مؤقت> AMLAK_PUBLIC_URL=http://localhost:8090 AMLAK_SITE_ADDRESS=:80 AMLAK_HTTP_PORT=8090 AMLAK_HTTPS_PORT=8443 AMLAK_APP_URL=http://localhost:8787 bash server/install.sh`، ثم `API_URL=… API_KEY=… node dev/server.mjs` و`e2e.mjs` ضد الخادم الحقيقي.

## أخطاء شائعة

| الخطأ | الصحيح |
|---|---|
| تعديل `0001_amlak_schema.sql` بعد تطبيقه | هجرة جديدة برقم تالٍ |
| حساب المدفوع من `receipts.amount` | من `allocations` لسندات غير ملغاة (`ix.paid` أو `v_installments`) |
| دالة `security definer` بلا فحص عضوية | أول سطر: `private.is_member(...)` وإلا `raise exception` |
| قراءة جدول بطلب واحد | `fetchAll()` يقرأ صفحات من 1000 صف |
| نص عربي جديد لرمز خطأ من القاعدة داخل الشاشة | أضفه إلى `ERRORS` في `core.js` |

````

## 4) مهارة amlak-reports (النص الكامل)
````markdown
---
name: amlak-reports
description: Use when the user asks about live Amlak (أملاك) data rather than code — who is late on rent, how much was collected, which contracts end soon, vacant units, an owner's net for a period, or wants reminder messages drafted for late tenants.
---

# تقارير وأسئلة من بيانات «أملاك» الحية

الأسئلة عن الوضع الفعلي تُجاب من قاعدة البيانات مباشرة بأداة Supabase `execute_sql` (معرّف المشروع في `docs/amlak/README.md`)، لا من الذاكرة ولا من الكود.

## قبل أي استعلام

- **قراءة فقط**. لا `insert/update/delete` من هنا: السندات تُسجَّل من الواجهة أو عبر `record_receipt()` بطلب صريح من المستخدم لكل سند.
- `execute_sql` يتجاوز RLS، فكل استعلام **يجب أن يُقيَّد بـ `org_id`**. إن كان في القاعدة أكثر من منشأة فاسأل أيها المقصود (`select id, name from orgs`).
- لا تعرض أرقام الهوية (`id_number`) ولا IBAN في الردود أو الملفات. أرقام الجوال تظهر فقط حين يطلب المستخدم التواصل مع مستأجر.
- اذكر تاريخ اليوم الذي حُسب عليه التقرير؛ «متأخر» معناه `due_date < current_date` وما زال عليه متبقٍ.

## المصدر: العرض `v_installments`

صف لكل قسط: `due_date, amount, paid, remaining, state ('paid'|'overdue'|'upcoming'), contract_status, tenant_name, tenant_phone, unit_no, property_name, property_id, owner_id, org_id`. المدفوع محسوب من السندات غير الملغاة.

```sql
-- المتأخرون مرتبين بالأكثر تأخراً
select tenant_name, tenant_phone, property_name, unit_no,
       count(*) as late_installments, sum(remaining) as owed,
       current_date - min(due_date) as oldest_days
from v_installments
where org_id = :org and state = 'overdue'
group by 1, 2, 3, 4 order by oldest_days desc;

-- أعمار المتأخرات
select tenant_name,
  sum(remaining) filter (where current_date - due_date <= 30)              as d1_30,
  sum(remaining) filter (where current_date - due_date between 31 and 60)  as d31_60,
  sum(remaining) filter (where current_date - due_date between 61 and 90)  as d61_90,
  sum(remaining) filter (where current_date - due_date > 90)               as d90_plus
from v_installments where org_id = :org and state = 'overdue' group by 1;

-- المحصّل في فترة لكل عقار (السندات الملغاة لا تُحسب)
select p.name, sum(r.amount) as collected
from receipts r
join contracts c on c.id = r.contract_id
join units u on u.id = c.unit_id
join properties p on p.id = u.property_id
where r.org_id = :org and r.voided_at is null and r.paid_on between :from and :to
group by 1;

-- عقود تنتهي خلال 60 يوماً أو انتهت مدتها وما زالت سارية
select t.name, p.name as property, u.unit_no, c.end_date, c.end_date - current_date as days_left
from contracts c
join tenants t on t.id = c.tenant_id
join units u on u.id = c.unit_id
join properties p on p.id = u.property_id
where c.org_id = :org and c.status = 'active' and c.end_date <= current_date + 60
order by c.end_date;

-- الوحدات الشاغرة (لا عقد ساري عليها)
select p.name, u.unit_no, u.kind, u.default_rent
from units u join properties p on p.id = u.property_id
where u.org_id = :org
  and not exists (select 1 from contracts c where c.unit_id = u.id and c.status = 'active');
```

## صافي المالك لفترة

المحصّل من عقاراته − مصروفات `charge_to = 'owner'` − أتعاب الإدارة (`owners.fee_pct` × **المحصّل فعلاً**). مصروفات «على المستأجر» أو «على المكتب» لا تُخصم من المالك. النظام لا يسجّل بعد تحويلات للملاك ولا ضريبة على الأتعاب: قل ذلك صراحة في أي كشف، ولا تسمِّه «كشف حساب نهائي».

## رسائل التذكير

اكتب رسالة لكل مستأجر متأخر من أرقامه الفعلية، وقدّمها للمستخدم ليرسلها هو (النظام لا يرسل تلقائياً):

> السلام عليكم {اسم_المستأجر}، نذكّركم بدفعة إيجار الوحدة {رقم_الوحدة} ({العقار}) المستحقة بتاريخ {تاريخ_الاستحقاق} بمبلغ {المتبقي} ريال. شاكرين تعاونكم.

- رسالة واحدة لكل مستأجر تجمع أقساطه المتأخرة، لا رسالة لكل قسط.
- النبرة مهذبة وثابتة؛ لا تهديد ولا غرامات (غرامة التأخير غير مفعّلة في النظام).
- لا تذكّر بقسط `remaining = 0`.

## شكل الرد

ابدأ بالرقم الذي سُئل عنه (مثلاً: «المتأخرات اليوم 12,500 ريال على 4 مستأجرين»)، ثم جدول التفاصيل، ثم ما يستحق انتباهاً (أقدم متأخر، عقد انتهت مدته). الأرقام كما هي من القاعدة بلا تقريب.

````

## 5) تنبيهات مهمة
- `amlak-reports` تفترض `execute_sql` من Supabase MCP، وهو **لا يصل** لهذا السيرفر. من هنا استخدم الاتصال المحلي بالقاعدة، مثلاً: `docker compose -f /opt/amlak/docker-compose.yml exec db psql -U postgres -d postgres` (قراءة فقط، ومقيّد بـ `org_id`).
- البيانات حساسة: لا تعرض `id_number` ولا IBAN، وأرقام الجوال فقط عند طلب التواصل مع مستأجر.
- أعداد القدرات في الجلسة السحابية: 25 وكيلاً و≈597 مهارة؛ التفصيل في `docs/claude-capabilities.md` (PR رقم 2).
