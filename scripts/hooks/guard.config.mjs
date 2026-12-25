// Settings for the guard hook (scripts/hooks/guard.mjs). Fill these in for
// this repository; the hook's logic does not need to change.

// Branches that take changes only through pull requests. A direct push to one
// of these is blocked.
export const PROTECTED_BRANCHES = ['main'];

// Folders (ending in /) or files, relative to the repository root, whose
// Git-ignored contents are private and must not be written by an agent: for
// example exports of customer data or payment reports.
// private-reports/ holds the yearly HMRC seller report (scripts/platform-report.ts).
export const PRIVATE_FOLDERS = ['private-reports/'];

// A command that matches one of PRODUCTION_TARGETS and also CHANGES_SOMETHING
// is blocked: agents may read production but not deploy to it or change it.
// Add what names production on your host: a project name, an account ID, a
// database URL's host, `--prod`. The generic `--prod` and
// `--environment production` flags are covered already; `--production` is also
// what this app's db: commands take (scripts/db.mjs). There is no live site
// yet (GO_LIVE.md): when the live Render service and Supabase project exist,
// add their names here.
export const PRODUCTION_TARGETS = [
  /--prod(?:uction)?\b/i,
  /--environment[= ]+['"]?prod(?:uction)?\b/i,
];

// Words that mean a command changes something rather than reads it.
export const CHANGES_SOMETHING = /\bdeploy\b|\bmigrate\b|\bdb\s+push\b|\bdb:(?:push|baseline)\b|\b(?:create|update|delete|drop|truncate|insert)\b|\bs3\s+(?:cp|sync|rm|mv)\b|--write\b/i;

// GitHub workflows that release to production. Starting one is left to a
// person. Matched against the workflow's file name or title.
export const PRODUCTION_WORKFLOWS = /deploy-production|production/i;
