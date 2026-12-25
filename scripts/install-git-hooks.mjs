// Turns on the repository's git hooks (.githooks/) for this clone:
// run once per clone (AGENTS.md); the Claude Code commit hook also runs it.
// Leaves a different hooks folder alone and says
// so. Does nothing outside a git clone.
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Returns what it did, for the caller to report.
export function installGitHooks(dir = process.cwd()) {
  const git = args => spawnSync('git', ['-C', dir, ...args], {encoding: 'utf8'});
  const inside = git(['rev-parse', '--is-inside-work-tree']);
  if (inside.status !== 0 || inside.stdout.trim() !== 'true') return 'not a git clone';
  const current = git(['config', '--get', 'core.hooksPath']).stdout.trim();
  if (current === '.githooks') return 'already on';
  if (current) return `core.hooksPath is ${current}, so the repository's commit hook (.githooks) is not on. Run \`git config core.hooksPath .githooks\` to turn it on.`;
  git(['config', 'core.hooksPath', '.githooks']);
  return 'Turned on the repository commit hook (.githooks): every commit is scanned for secrets and reviewed.';
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) console.log(installGitHooks());
