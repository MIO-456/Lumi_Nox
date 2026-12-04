/* ============================================================
   配置：把 Supabase 项目的两串字符填进来，就能跨网络联机
   没填 → 自动退回"同一浏览器多窗口"的本地测试模式
   Supabase 后台位置：Project Settings → API
   ============================================================ */
window.SO_CONFIG = {
  SUPABASE_URL: "",       // 例：https://xxxxxxxx.supabase.co
  SUPABASE_ANON_KEY: ""   // 例：eyJhbGciOiJIUzI1NiIs...
};
