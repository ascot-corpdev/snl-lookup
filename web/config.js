// Local settings. The GitHub Pages workflow overwrites this file from repository variables,
// so you only edit it to run the site on your own machine. The publishable key (sb_publishable_...) is public by design:
// row-level security in Supabase decides what each login can read.
window.SNL_CONFIG = {
  supabaseUrl: "",
  supabaseAnonKey: "",   // paste the publishable key here
  usernameDomain: "snl-lookup.local",
  orgName: "",           // optional: the company name shown in the tab title, footer and Ask Claude panel
  dealDeskUrl: ""        // optional: your team's deal tracker (an https:// address), linked from the nav for Corp Dev
};
