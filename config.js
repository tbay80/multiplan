// Настройки подключения к Supabase.
// Где взять: Supabase → Project Settings → API (или Data API).
// Сюда — ТОЛЬКО "Project URL" и "anon public" ключ. Ключ service_role сюда НЕ вставлять.
window.APP_CONFIG = {
  SUPABASE_URL: "https://pleztvwjdnzzxmqewwhs.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_3M1wYFF9P36NRQz4iC-7Og_oJiNeCf9",
  APP_NAME: "МультиПлан",
  DAY_LIMIT_HOURS: 8, // больше этого — день считается перегруженным
};
