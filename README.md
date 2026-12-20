# Norv Store Bot

## التشغيل
1. `npm install`
2. انسخ `norv.example` إلى ملف اسمه `norv` وعبّه
3. فعّل **Message Content Intent** من Developer Portal > Bot (للأوامر بدون سلاش)
4. `npm start`
5. داخل ديسكورد: `/admin emojis` أو `!ايموجيات` يرفع كل الإيموجيات للسيرفر
6. `!اوامر` تعرض كل الأوامر واختصاراتها (البادئة الافتراضية `!` وتغيرها بـ PREFIX في ملف norv)

## إعداد المتجر (داخل ديسكورد)
- `/admin config` رتبة الإدارة، كاتيجوري التذاكر، قناة السجلات، رتبة العميل، طريقة الدفع
- `/admin category-add` ثم `/admin service-add` (أرفق ملف البوت .zip أو .js للخدمات المستضافة)
- `/admin coupon-add` كوبونات الخصم
- `/admin ticket-panel` ترسل لوحة التذاكر

## ملاحظات ملف بوت العميل
البوت يقرأ التوكن وايدي السيرفر من: `process.env.TOKEN` و `process.env.GUILD_ID` (أو `.env` / `config.json` داخل المجلد).
البوت لازم يكون في نفس السيرفر اللي أعطاك ايديه.
