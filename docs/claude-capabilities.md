# قدرات Claude في هذه الجلسة — للتسليم لصفحة/جلسة أخرى

> مأخوذ من قوائم الجلسة الحالية (مستودع `nawras0011.github.io`، نموذج `claude-sonnet-5-5`).
> **تنبيه صدق:** أوصاف المهارات في القائمة التي أراها مقصوصة؛ فأعرف الأسماء بدقة، والوصف التفصيلي لمهارات المستودع فقط (مقروءة كاملة). المهارات الأخرى مذكورة باسمها ووظيفتها المفهومة من الاسم. لا يوجد في المستودع مجلد `.claude/agents` (لا وكلاء خاصون بالمشروع).
> الخوادم الفاشلة الاتصال (مسدودة من بروكسي الشبكة) مذكورة في آخر الملف: لا تعتمد عليها.

## الأعداد (عدّ يدوي من قوائم الجلسة، قد يكون فيه خطأ بسيط)

- **الوكلاء: 25**
- **المهارات: ≈597** = 537 مهارة عادية (مشروع + إضافات + مدمجة) + 60 مهارة من خوادم MCP (Firecrawl 21، Supermetrics 17، Figma 18، Vercel 1، Jetpost 1، aitmpl 2)
- الأكبر: social-media-skills 106، supermetrics-marketing 44، small-business 44، Vercel 40، adwhispr-ads 25
- داخل المستودع مهارتان فقط: `amlak-dev` و`amlak-reports`

---

## 1) مهارات المشروع (داخل المستودع) — الأهم للسيرفر

| المهارة | متى تُستخدم | الملف |
|---|---|---|
| `amlak-dev` | أي تعديل في `amlak/` أو `supabase/` أو `server/` أو `dev/`: حقل/جدول/شاشة/RLS، إصلاح، اختبار، نشر | `.claude/skills/amlak-dev/SKILL.md` |
| `amlak-reports` | أسئلة عن **البيانات الحية**: المتأخرون، المحصّل، عقود تنتهي، وحدات شاغرة، صافي المالك، رسائل تذكير | `.claude/skills/amlak-reports/SKILL.md` |

### ملخص `amlak-dev`
- **البنية:** واجهة ثابتة على GitHub Pages (`amlak/`) + خادم مستضاف ذاتياً (Oracle Cloud) بـ Docker Compose: Postgres 16 + GoTrue + PostgREST + Caddy (HTTPS). متوافق مع supabase-js (`/auth/v1`, `/rest/v1`). **ليس مشروع Supabase سحابياً**، فأدوات Supabase MCP لا تصل إليه.
- **ملفات السيرفر:** `server/install.sh`, `server/docker-compose.yml`, `server/Caddyfile`, `server/db/init.sh`. الهجرات: `supabase/migrations/*.sql` (مصدر الحقيقة).
- **قواعد لا تُكسر:**
  - كل جدول بيانات فيه `org_id` وسياسة RLS واحدة `private.is_member(org_id)`؛ الأبناء بمفتاح مركّب `(id, org_id)`.
  - لا حالة مخزّنة يدوياً (حالة القسط/العقد/الوحدة تُحسب؛ العرض `v_installments`).
  - `receipts` و`allocations` للقراءة فقط؛ الكتابة عبر `record_receipt()` و`void_receipt()`.
  - العقد الذي عليه سند مقفل؛ التغيير بتجديد أو `terminate_contract()`.
  - الأقساط تبنيها القاعدة بمشغّل؛ المبالغ `numeric(12,2)`؛ التواريخ `YYYY-MM-DD`.
  - الواجهة تبني العناصر بـ `h()` ولا `innerHTML` مع بيانات المستخدم.
  - لا تعدّل هجرة سبق تطبيقها؛ هجرة جديدة برقم تالٍ.
  - دالة `security definer` تبدأ بفحص `private.is_member(...)`.
  - رقم الهوية لا يدخل `audit_log` ولا التصدير.
- **الاختبار قبل أي دفع (إلزامي):**
  ```bash
  cd dev && npm install && bash stack.sh --check
  bash stack.sh &
  until curl -sf -o /dev/null http://localhost:8787/amlak/; do sleep 1; done
  NODE_PATH=$(npm root -g) node e2e.mjs
  pkill -f 'node server.mjs'
  ```
  لا يُقال «يعمل» قبل ظهور `DATABASE CHECKS PASSED` و`E2E PASSED`.
- **النشر:** الدمج في الفرع الافتراضي = نشر الواجهة (لا دمج بدون طلب صريح). الهجرات تُطبَّق على السيرفر بأن يشغّل المستخدم `sudo bash /opt/amlak/install.sh` (لا وصول لنا للسيرفر).
- **أوامر السيرفر** (يشغّلها المستخدم): `install.sh status | backup | lock | unlock | reset-password <بريد>` وبلا وسيط = تحديث وتطبيق الهجرات الجديدة. النسخ الاحتياطي ليلياً في `/opt/amlak/backups` (14 يوماً). لا خادم بريد (`GOTRUE_MAILER_AUTOCONFIRM=true`).

### ملخص `amlak-reports`
- قراءة فقط، عبر `execute_sql`، ودائماً مقيّدة بـ `org_id`. لا أرقام هوية ولا IBAN في الردود.
- المصدر الرئيسي: العرض `v_installments` (`state`: paid/overdue/upcoming). «متأخر» = `due_date < current_date` وعليه متبقٍ.
- صافي المالك = المحصّل − مصروفات `charge_to='owner'` − أتعاب (`fee_pct` × المحصّل فعلاً).
- رسائل التذكير: رسالة واحدة لكل مستأجر، مهذبة، بلا غرامات، يرسلها المستخدم بنفسه.
- ملاحظة: نص المهارة يفترض أن `execute_sql` يصل للقاعدة، لكن السيرفر مستضاف ذاتياً وأدوات Supabase MCP لا تصل إليه (تعارض يجب حسمه: إما اتصال مباشر بالقاعدة أو تشغيل الاستعلامات من السيرفر).

### مهارات الدومين المرتبطة (مذكورة في CLAUDE.md، تظهر في القائمة)
`property-management-app-builder`, `rent-collection-manager`, `maintenance-requests-manager`, `accounting-app-add-module`, `saudi-accounting-app-builder`, `invoice-template-designer`, `whatsapp-invoice-sender`, `sijil-alistiqdam-dev`, `arabic-contractor-landing`, `moawen-platform-architect`, `moawen-offers-and-rating`, `moawen-payment-musaned`, `embed-map3d`.

---

## 2) مهارات عامة مفيدة للسيرفر والتطوير

| المجموعة | المهارات |
|---|---|
| منهجية العمل (superpowers) | `brainstorming`, `writing-plans`, `executing-plans`, `systematic-debugging`, `test-driven-development`, `verification-before-completion`, `requesting-code-review`, `receiving-code-review`, `subagent-driven-development`, `dispatching-parallel-agents`, `using-git-worktrees`, `finishing-a-development-branch`, `writing-skills`, `using-superpowers`, `diagnosing-superpowers` |
| هندسة (engineering) | `architecture`, `code-review`, `debug`, `deploy-checklist`, `documentation`, `incident-response`, `standup`, `system-design`, `tech-debt`, `testing-strategy` |
| مراجعة وأمان (مدمجة) | `code-review`, `security-review`, `simplify`, `fewer-permission-prompts`, `codex-review:code`, `codex-review:plan`, `karpathy-guidelines` |
| تهيئة وتشغيل | `session-start-hook`, `update-config`, `keybindings-help`, `loop`, `run`, `init`, `workflow-authoring`, `plugin-authoring`, `claude-api` |
| n8n (أتمتة) | `using-n8n-mcp-skills`, `n8n-workflow-builder`, `n8n-workflow-patterns`, `n8n-node-configuration`, `n8n-expression-syntax`, `n8n-validation-expert`, `n8n-error-handling`, `n8n-subworkflows`, `n8n-self-hosting`, `n8n-multi-instance`, `n8n-agents`, `n8n-binary-and-data`, `n8n-code-javascript`, `n8n-code-python`, `n8n-code-tool`, `n8n-mcp-tools-expert` |
| Vercel | `vercel:bootstrap`, `deploy`, `env`, `status`, `env-vars`, `deployments-cicd`, `domains`, `vercel-cli`, `vercel-functions`, `vercel-storage`, `vercel-firewall`, `vercel-sandbox`, `vercel-schedules`, `vercel-ci`, `vercel-services`, `runtime-cache`, `cdn-caching`, `routing-middleware`, `queues`, `workflow`, `auth`, `botid`, `ai-sdk`, `ai-gateway`, `verification` وغيرها |
| Supabase / قواعد | أدوات MCP: `execute_sql`, `apply_migration`, `list_tables`, `get_advisors`, `query_logs`, `deploy_edge_function`… (تعمل على مشاريع Supabase السحابية فقط) |
| Cloudflare | أدوات D1/KV/R2/Workers/Hyperdrive + `search_cloudflare_documentation` |
| واجهة وتصميم | `frontend-design`, `design:*` (accessibility-review, design-critique, design-handoff, design-system, ux-copy…), `design-skills:*`, `vectorlab-ux-skills:*`, `doom-design-system:*`, `mobile-design-system`, `figma:*`, `design-drift:*`, `dataviz` |
| مستندات وملفات | `anthropic-skills:docx`, `pdf`, `pptx`, `xlsx`, `docs`, `skill-creator`, `deep-research`, `google-workspace`, `built-in-browser`, `chrome-browser`, `computer-use` |
| SEO | `searchfit-seo:*` (seo-audit, technical-seo, on-page-seo, schema-markup, keyword-clustering, internal-linking, broken-links, content-brief…) |
| فيديو/صوت/صور | `ffmpeg-llm:*`, `heimdall:*`, `remotion:*`, `creative-claw:*`, `youtube-transcriber`, `watch-video`, `reverse-engineer-anything` |
| تسويق/إعلانات/سوشال | `social-media-skills:*` (≈100 مهارة)، `supermetrics-marketing:*`, `adwhispr-ads:*`, `arcads:*`, `small-business:*`, `founderos:*`, `Firecrawl:*` |
| منصات أخرى | `base44:*`, `apify:*`, `ig-profile`, `ig-reel`, `ig-human`, `restaurant-logo-prompt`, `animated-short-film`, `reachmora-2d-longform`, `humanizer`, `prompt-optimizer`, `find-skills` |

## 3) الوكلاء (Agent types) المتاحون

| الوكيل | الاستخدام |
|---|---|
| `general-purpose` / `claude` | بحث متعدد الخطوات ومهام عامة |
| `Explore` | بحث قراءة فقط عبر ملفات كثيرة (مستوى: medium / very thorough) |
| `Plan` | تصميم خطة تنفيذ ومقايضات معمارية |
| `claude-code-guide` | أسئلة عن Claude Code وAgent SDK وAPI |
| `web-fetch` | قراءة صفحات عامة |
| `statusline-setup` | ضبط شريط الحالة |
| `vercel:deployment-expert` / `performance-optimizer` / `ai-architect` | نشر Vercel، أداء، تطبيقات AI |
| `ffmpeg-llm:ffmpeg-expert`, `heimdall:heimdall` | فيديو |
| `searchfit-seo:seo-auditor` / `competitor-analyzer` / `content-strategist` | SEO |
| `doom-design-system:*` (a2ui-builder, accessibility-reviewer, component-builder, theme-builder) | نظام تصميم Doom |
| `founderos:customer-proxy` / `founder-coach` / `skeptical-investor` | محاكاة عميل/مرشد/مستثمر |
| `design-drift:drift-guard` | مراقبة مخالفات التصميم |
| `apify:apify`, `supermetrics-marketing:portfolio-analyst` | كشط ويب، تقارير حسابات إعلانية |

أدوات مدمجة للتنسيق: `Workflow` (لا يُستخدم إلا بطلب صريح لتعدد الوكلاء)، `Agent`، `CronCreate/List/Delete`، `send_later`، `create_session`/`send_message` (جلسات Claude Code Remote)، `subscribe_pr_activity`.

## 4) ما يفيد «السيرفر» تحديداً

- **هذه الجلسة سحابية** (حاوية مؤقتة)، ولا تصل لسيرفر Oracle. أي أمر على السيرفر يشغّله المستخدم نفسه.
- **متوفر هنا:** Node، Postgres 16 محلي، Playwright/Chromium جاهزان لتشغيل `dev/stack.sh` و`e2e.mjs`؛ `gh` (REST فقط)؛ Docker لاختبار `server/install.sh` محلياً (الأمر الكامل في `amlak-dev`).
- **الحدود:** لا دمج للفرع الافتراضي ولا تطبيق هجرات على السيرفر الحقيقي إلا بطلب صريح؛ نطاق GitHub محصور في `nawras0011/nawras0011.github.io`.
- **خدمة موصولة بالبروكسي:** المضيف `ali-brain.tail9ba856.ts.net` (مصادقة يحقنها البروكسي). غرضه غير مؤكّد لي؛ أتحقق بطلب صغير قبل الاعتماد عليه.
- **موصّلات تعمل:** Vercel، Supabase MCP، Cloudflare، Linear، Notion، Slack، Gmail، Google (Calendar/Drive/Docs/Sheets/Slides)، Figma، Canva، Asana، Firecrawl، Apify (أدوات)، Jetpost، Microsoft Learn، Supermetrics.
- **موصّلات فاشلة الاتصال الآن** (بروكسي يرفض المضيف، ليست ناقصة): adwhispr، apify (plugin)، arcads، context7، intercom، atlassian، github (plugin)، pagerduty، وأغلب موصّلات small-business (stripe، shopify، hubspot، quickbooks، paypal…) وغيرها. datadog يحتاج تفويضاً. وجود أسمائها في القائمة لا يعني أنها تعمل.

## 5) كيف تستفيد منها الصفحة الأخرى

1. أعطها هذا الملف + `CLAUDE.md` + مجلد `.claude/skills/` (المهارتان مستقلتان وقابلتان للنسخ لأي مستودع).
2. لأسئلة البيانات الحية: حدد أولاً طريقة الوصول لقاعدة السيرفر (اتصال Postgres مباشر أو أمر على السيرفر)، لأن `execute_sql` الخاص بـ Supabase لا يصل إليه.
3. المهارات العامة أعلاه تتبع حسابات الجلسة/الإضافات؛ الصفحة الثانية لن ترى إلا ما ثُبّت عندها.
