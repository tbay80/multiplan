// Настройки подключения к Supabase.
// Где взять: Supabase → Project Settings → API (или Data API).
// Сюда — ТОЛЬКО "Project URL" и "anon public" ключ. Ключ service_role сюда НЕ вставлять.
window.APP_CONFIG = {
  SUPABASE_URL: "PASTE_PROJECT_URL_HERE",
  SUPABASE_ANON_KEY: "PASTE_ANON_KEY_HERE",
  APP_NAME: "МультиПлан",
  DAY_LIMIT_HOURS: 8, // больше этого — день считается перегруженным
};
