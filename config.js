// إعدادات التطبيق — عبّي عنوان مشروع Supabase ومفتاح anon (من Project Settings → API)
window.CFG = {
  SB_URL: 'https://exwxkjqllvjrvdjefmwd.supabase.co',
  SB_KEY: 'sb_publishable_7rswJVctVCywMEO5qsKQXg_GI1avF6v',

  APPV: '2.0.0',      // رقم النسخة للعرض
  APPVC: 4,           // رقم النسخة الصحيح (نفس versionCode بالـ gradle)

  START_H: 7,         // أول ساعة بجدول الأسبوع
  END_H: 24,          // آخر ساعة (24 = منتصف الليل)
  WEEK_START: 6,      // أول يوم بالأسبوع: 6 = السبت (0 = الأحد)
  POLL_SEC: 20        // كل كم ثانية بيتحدّث التطبيق وهو مفتوح
};
