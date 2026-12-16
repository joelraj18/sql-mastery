/* =========================================================================
   Optional settings.

   Live group progress (everyone in a study group sees everyone's progress,
   on any device) needs a small free database. Create a Supabase project,
   run supabase/schema.sql in its SQL editor, then paste the project URL and
   the publishable key (sb_publishable_…, or the legacy "anon" key eyJ…)
   below. Both are meant to be public: the database only allows the three
   functions in schema.sql. Never put the secret / service_role key here.

   Leave both empty and the Group page still works: people share their
   progress with a link or code instead of live sync.
   ========================================================================= */
window.SQLM_CONFIG = {
  supabaseUrl: "https://pacvdtkdocgmhwlsbood.supabase.co",
  supabaseAnonKey: "sb_publishable_OBzAIFbpQ7ZvMP4AfFgJ3w_0udKZpv3",   // publishable key: safe to be public
  defaultGroup: "sql-squad",   // group new visitors join automatically (they can change it on the Group page)
};
