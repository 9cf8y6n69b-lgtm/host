# Norv Store Bot

متجر تذاكر + اشتراكات + استضافة بوتات للعملاء. **أوامر السلاش فقط** (بدون أوامر بادئة `!`، ولا يحتاج Message Content Intent).

## الأوامر
- `/admin panel` نوع: التذاكر / الاشتراكات ← يرسل اللوحة
- `/admin config` رتبة الإدارة، كاتيجوري التذاكر، قناة السجلات والتقييمات، رتبة العميل، طريقة الدفع، العملة
- `/admin emojis` يرفع الإيموجيات للسيرفر
- `/admin category-add` · `category-remove`
- `/admin service-add` · `service-edit` · `service-remove` (أرفق ملف البوت `.zip` أو `.js` للخدمات المستضافة)
- `/admin coupon-add` · `coupon-remove`
- `/admin list` نوع: الخدمات / الكوبونات
- `/rate` تقييم (للإدارة) · `/subscription` تحكم العميل باشتراكه

## المتغيرات المطلوبة
`DISCORD_TOKEN` · `GUILD_ID` · `ENCRYPTION_KEY` (نص عشوائي طويل لا تغيره بعد التشغيل)
