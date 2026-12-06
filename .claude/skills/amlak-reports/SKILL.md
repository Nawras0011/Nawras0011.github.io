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
