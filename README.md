# Deal Radar

موقع بيعرض عروض الألعاب الحالية على Steam و Epic Games و EA، مع صور الألعاب، والألعاب المجانية على إيبك، وملخص بالذكاء الاصطناعي.

## شو في جوا

| الملف | شو بيعمل |
|---|---|
| `index.html` | الصفحة |
| `style.css` | الشكل |
| `app.js` | بيسحب العروض من CheapShark ويعرضها، وبيكتب الملخص |
| `netlify/functions/epic-free.mjs` | بيجيب الألعاب المجانية من إيبك |
| `netlify/functions/ask.mjs` | جزء الـ AI (بيشتغل بس إذا حطيت مفتاح API) |
| `netlify.toml` | إعدادات Netlify |

العروض بتتحدث لحالها كل ما حدا يفتح الموقع، ما في داعي لأي تحديث يدوي.

## كيف ترفعه على النت (مجاناً)

### ١. ارفع الملفات على GitHub
1. اعمل حساب على [github.com](https://github.com) إذا ما عندك.
2. اكبس **New repository**، سمّيه `deal-radar`، واكبس **Create repository**.
3. اكبس **uploading an existing file**، واسحب كل الملفات والمجلدات من المجلد بعد ما تفك الضغط (مع مجلد `netlify`).
4. اكبس **Commit changes**.

### ٢. اربطه مع Netlify
1. اعمل حساب على [netlify.com](https://www.netlify.com) وسجّل دخول بحساب GitHub.
2. اكبس **Add new project** ثم **Import an existing project** ثم **GitHub**.
3. اختار `deal-radar` واكبس **Deploy**. ما تغيّر أي إعداد.
4. بعد دقيقة بيعطيك رابط زي `something.netlify.app`. هاد موقعك. بتقدر تغيّر الاسم من **Site configuration** ثم **Change site name**.

> مهم: لا تستخدم طريقة السحب والإفلات (Netlify Drop)، لأنها ما بتشغّل ملفات الألعاب المجانية والـ AI.

### ٣. (اختياري) شغّل الـ AI
بدون هاي الخطوة الموقع بيشتغل تمام، وبيكتب ملخص تلقائي. إذا بدك الـ AI الحقيقي الي بتسأله أسئلة:

1. روح على [console.anthropic.com](https://console.anthropic.com)، اعمل حساب، واشحن رصيد صغير (الاستخدام لموقع شخصي بيكلف سنتات).
2. من **API Keys** اعمل مفتاح جديد وانسخه.
3. في Netlify: **Site configuration** ثم **Environment variables** ثم **Add a variable**:
   - Key: `ANTHROPIC_API_KEY`
   - Value: المفتاح الي نسخته
4. روح على **Deploys** واكبس **Trigger deploy** ثم **Deploy site**.

المفتاح بيضل مخفي على السيرفر، وما حدا بيشوفه من الموقع.

## تعديلات سريعة
- **عدد العروض لكل متجر:** في `app.js` غيّر `pageSize=40`.
- **أقل نسبة خصم:** في `app.js` غيّر `d.pct >= 10`.
- **موديل الـ AI:** في `netlify/functions/ask.mjs` غيّر `MODEL`.
