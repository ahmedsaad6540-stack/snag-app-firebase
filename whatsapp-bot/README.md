# 🤖 WhatsApp Operations Bot (`snag-whatsapp-ops-bot`)

خدمة Node.js تعمل 24/7 لربط **جروبات الواتساب التشغيلية** (صيانة، تشغيل، أمن، نظافة، سيفتي...) بتطبيق **`snag-app-firebase`** مباشرة عبر Firestore.

## ⚠️ تنبيه مهم قبل التشغيل
- استخدم **رقم/شريحة واتساب مخصصة للنظام فقط** (وليس رقمك الشخصي أو رقم الشركة الرئيسي) لأن الربط يتم عبر جسر واتساب ويب (Baileys / QR Code) وليس Meta Cloud API الرسمي.
- ابدأ بوضع **التجربة (Pilot Mode)** على **جروب أو اتنين (1–2)** للتأكد من دقة التحليل والتذكيرات قبل التوسع إلى 15 جروب.

## 1) التثبيت السريع (محلياً على جهازك للتجربة)

```powershell
cd "d:\Ahmed Rabie\snag-app-firebase\whatsapp-bot"
npm install
Copy-Item .env.example .env
```

## 2) إعداد المفاتيح في `.env`

1. **مفتاح Firebase Admin (`serviceAccountKey.json`):**
   - افتح Firebase Console → `snag-app-firebase` → Project Settings → **Service accounts**
   - اضغط **Generate new private key**
   - احفظ الملف باسم `serviceAccountKey.json` داخل مجلد `whatsapp-bot/` (لا ترفعه على GitHub أبداً!).
2. **مفتاح الذكاء الاصطناعي (OpenAI GPT مُفضّل، أو Gemini كبديل):**
   - **OpenAI GPT (الأساسي):** ضع `OPENAI_API_KEY=...` (ويمكن تعديل `OPENAI_MODEL=gpt-4o-mini` أو `OPENAI_BASE_URL` لو كنت تستخدم مزوّد متوافق مع OpenAI API) — يدعم النصوص المصرية + الصور (Vision) + الفويس نوت (Whisper) + الملخص التنفيذي.
   - **Gemini AI (بديل):** ضعه في `GEMINI_API_KEY=...`.
   - بدون أي مفتاح سيعمل البوت بالمحلل العربي المبني على القواعد (Rules Fallback).

## 3) التشغيل وربط الرقم المخصص (QR)

```powershell
npm start
```

- افتح تطبيق **`snag-app-firebase`** ← تبويب **💬 متابعة واتساب والشيفتات** ← **الإعدادات والربط**
- سيظهر رمز **QR Code** مباشرة داخل التطبيق!
- افتح واتساب على الهاتف المخصص ← الأجهزة المرتبطة ← اربط الجهاز وامسح الكود.
- بعد الاتصال ستظهر كل الجروبات الموجودة في الرقم المخصص داخل قائمة الجروبات؛ فعّل الجروب الأول والثاني (Pilot) وحدد قسم كل جروب.

## 4) التشغيل الدائم 24/7 على السحابة (Railway / Render / VPS)

- ارفع مجلد `whatsapp-bot` باستخدام `Dockerfile` الجاهز.
- أضف المتغيرات:
  - `FIREBASE_SERVICE_ACCOUNT_JSON` (محتوى ملف JSON في سطر واحد)
  - `FIREBASE_PROJECT_ID=snag-app-firebase`
  - `GEMINI_API_KEY=...`
  - `TZ=Africa/Cairo`
  - `PILOT_MAX_GROUPS=2`
- **مهم جداً:** اربط **Persistent Volume** على المسار `/app/auth_info` حتى لا تضطر لإعادة مسح QR بعد كل Restart.
