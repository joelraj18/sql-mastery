/* =========================================================================
   Optional settings.

   Live group progress (everyone in a study group sees everyone's progress,
   on any device) needs a small free database. Create a Supabase project,
   run supabase/schema.sql in its SQL editor, then paste the project URL and
   the "anon public" key below (Project Settings → API). The anon key is
   meant to be public: the database only allows the three functions in
   schema.sql.

   Leave both empty and the Group page still works: people share their
   progress with a link or code instead of live sync.
   ========================================================================= */
window.SQLM_CONFIG = {
  supabaseUrl: "",       // e.g. "https://abcdefghijkl.supabase.co"
  supabaseAnonKey: "",   // e.g. "eyJhbGciOi..."
  defaultGroup: "",      // optional group name new visitors join automatically
};
