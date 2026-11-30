# نقطة بيع سوق — Souq POS

نقطة بيع عربية لمحمصة / محل مكسرات وبهارات وقهوة وتجزئة. تعمل على جوال أو تابلت أندرويد، وبدون إنترنت.
الكود والبيانات ملك للتاجر بالكامل — لا اشتراك ولا خادم خارجي إلزامي.

## ماذا يفعل

| المجال | الميزات |
|---|---|
| البيع | بحث عربي، مفضلة، بيع **بالوزن** (غرام أو «بـ 20 ريال» بالضبط)، باركود بالكاميرا أو قارئ بلوتوث/USB، **ملصقات الميزان** (2 PPPPP WWWWW C)، خصم صنف/فاتورة مع حد للكاشير واعتماد مشرف، تعليق واستدعاء الفاتورة |
| الدفع | نقداً مع حساب الباقي، مدى / فيزا / ماستركارد / Apple Pay من جهاز شبكة مستقل (يُسجَّل رقم الموافقة فقط)، دفع مجزأ |
| الفاتورة | فاتورة ضريبية مبسطة بالعربية، ضريبة 15% شاملة، **رمز QR للمرحلة الأولى** (TLV)، طباعة 80/58 مم، نسخة مكررة، إشعار دائن للمرتجع مرتبط بالفاتورة الأصلية |
| الوردية | مبلغ افتتاح، إيداع/صرف بسبب، عدّ أعمى بالفئات، الفرق (عجز/زيادة) بملاحظة إلزامية، مطابقة تسوية الشبكة، تقرير Z |
| المخزون | أصناف بالحبة أو الكيلو، باركودات متعددة، PLU، استيراد Excel/CSV مع معاينة وأخطاء الأسطر وكشف التكرار (الأصفار البادئة محفوظة)، استلام من مورد بمتوسط التكلفة المرجح، جرد، تالف، سجل حركة لكل صنف، تنبيه حد الطلب |
| التقارير | صافي المبيعات، الضريبة، تكلفة المبيعات، مجمل الربح والهامش، متوسط الفاتورة، حسب الساعة/الصنف/الفئة/الموظف/طريقة الدفع، باركودات غير معروفة، **قيود يومية مزدوجة متوازنة**، تصدير CSV |
| الصلاحيات | كاشير / مشرف / مالك برقم سري، اعتماد الخصم والمرتجع |

## ثلاث طرق للتشغيل

**1) النسخة السحابية (جاهزة الآن)** — صفحة على claude.ai تفتحها من Chrome على الجوال. البيانات في السحابة وتظهر للمالك من أي جهاز. تحتاج إنترنت وتسجيل دخول claude.ai. لا تطبع مباشرة (احفظ نسخة الفاتورة)، والمسح بالتقاط صورة للباركود.

**2) تطبيق أندرويد يعمل بدون إنترنت (الموصى به للكاشير)**
1. أنشئ مستودعاً على GitHub وارفع هذا المجلد إليه (فرع `main`).
2. في إعدادات المستودع ← Pages ← Source اختر **GitHub Actions**.
3. بعد اكتمال البناء (5–8 دقائق) يظهر رابط مثل `https://USER.github.io/REPO/`.
4. افتحه في **Chrome** على الجوال ← القائمة ⋮ ← **تثبيت التطبيق**. يعمل بعدها بدون إنترنت، بالكاميرا والطباعة.

**3) ملف APK** — نفس البناء ينتج `souq-pos-1.0.0-debug.apk` في صفحة Actions ← Artifacts. ثبّته بعد السماح بـ«مصادر غير معروفة». (في نسخة APK: الطباعة المباشرة غير متاحة؛ «حفظ نسخة» يفتح قائمة المشاركة.)

## الطابعة والقارئ
- طابعة حرارية 80 مم بلوتوث: ثبّت إضافة الطباعة الخاصة بالطابعة أو تطبيق **RawBT** كخدمة طباعة أندرويد، ثم الإعدادات ← اختبار الطابعة. إذا ظهرت الحروف العربية مقطعة فاستخدم خدمة طباعة تطبع كصورة.
- قارئ باركود بلوتوث/USB بوضع «لوحة مفاتيح»: امسح مباشرة في شاشة البيع.
- ميزان بملصقات: اضبط البادئة وعدد خانات PLU في الإعدادات، واكتب رقم PLU في كل صنف موزون.

## يومياً
- افتح الوردية بمبلغ الدرج، وأغلقها بالعدّ.
- **النسخة الاحتياطية**: الإعدادات ← تنزيل نسخة احتياطية، وأرسلها إلى بريدك أو Drive (نسخة أندرويد تحفظ على الجهاز فقط).

## ⚠️ الفوترة الإلكترونية — المرحلة الثانية
البرنامج ينفّذ **المرحلة الأولى** (إصدار الفاتورة المبسطة مع QR). **لا** ينفّذ المرحلة الثانية (الربط مع منصة «فاتورة»: XML بصيغة UBL، الختم التشفيري، شهادة CSID، الإبلاغ خلال 24 ساعة).
أعلنت الهيئة الموجة 25: كل منشأة تجاوزت إيراداتها الخاضعة للضريبة 187,500 ريال في 2022 أو 2023 أو 2024 أو 2025 يلزمها الربط بحلول **1 فبراير 2027**. إن كانت منشأتك ضمنها فاستخدم حلاً معتمداً للمرحلة الثانية قبل موعدك، أو أضف وحدة الربط (تحتاج بيانات دخول بوابة فاتورة ورمز OTP من حسابك).

---

## Developer notes (English)

- Stack: TypeScript, React 18, Vite. Money in integer halalas; quantities in milli-units (1 kg = 1000 g). VAT-inclusive pricing, order discounts allocated by largest remainder, VAT computed per tax category then spread to lines (`src/core/money.ts`).
- Business logic: `src/core/store.ts` (sales, refunds, shifts, stock, purchases). Stock is derived from the movement ledger + sales + restocked refunds, so concurrent devices never overwrite each other's stock.
- Storage adapters: `idbRepo.ts` (on-device IndexedDB, one transaction per business action), `cloudRepo.ts` (claude.ai artifact document DB; append-only records packed into per-device/per-day buckets; queued writes with retry), `MemoryRepo` (tests).
- Invoice numbers are per device (`A1-000001`). Give each device a distinct code in Settings.
- Reports + double-entry journal: `src/core/reports.ts`.
- Commands: `npm test` · `npx tsc -p .` · `npm run build` (PWA → `dist/`) · `npm run build:cloud` (single file → `dist-cloud/index.html`) · `npx cap sync android && cd android && ./gradlew assembleDebug` (needs Android SDK + JDK 17).
- CI: `.github/workflows/android.yml` runs tests, builds the APK with SHA-256, uploads it, and deploys the PWA to GitHub Pages.

### Verification status (v1.0.0, 2026-11-30)
| Item | Status |
|---|---|
| Money/VAT rules, Phase 1 QR TLV, PDF acceptance test "one shift" (net 90.00, VAT 13.50, COGS 54.00, GP 36.00, drawer 228.50, −0.50 variance, balanced journal) | **Tested** (vitest) |
| Two devices selling the last unit, dropped uploads + retry, owner device sees both | **Tested** against an in-memory DB double |
| Demo setup, weighted + barcode + by-amount sale, cash payment, receipt, reports, persistence after reload, phone 412px + tablet 1280px | **Tested** in headless Chromium |
| APK build | **Awaiting CI** — Android SDK not reachable from the build host |
| Thermal printer, Bluetooth scanner, camera scanning on a real phone | **Awaiting hardware** |
| ZATCA Phase 2 | **Not implemented** — needs merchant FATOORA credentials |
