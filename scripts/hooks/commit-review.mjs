#!/usr/bin/env node
// Claude Code PreToolUse hook: before a `git commit`, gitleaks scans the staged
// changes for secrets, then a separate model reviews them and the
// commit command against docs/ai/commit-review-checklist.md. Exit 2 blocks the
// commit; the reason on stderr is shown to the agent. Fails closed: if the
// scan or the review cannot run, the commit is blocked.
//
// Reads the hook input JSON on stdin. Set AGENT_REVIEW_MODEL to change the model
// and AGENT_GITLEAKS to use a gitleaks binary that is not on the PATH.
import {spawnSync} from 'node:child_process';
import {readFileSync, existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {secretScanProblem} from './gitleaks.mjs';
import {recordApproval, runReviewer} from './reviewers.mjs';
import {installGitHooks} from '../install-git-hooks.mjs';

export {secretScanProblem};

const MAX_DIFF_CHARS = 200_000;

// True when the shell command runs `git ... commit` (including `git -C dir commit`).
export function isGitCommit(command) {
  return /(^|[;&|(]\s*|\s)git(\s+-[Cc]\s+\S+|\s+--?[\w-]+(=\S+)?)*\s+commit(\s|$)/.test(String(command || ''));
}

// Work out the repository the commit runs in: `git -C <dir>`, a leading
// `cd <dir> &&`, or the hook's working directory.
export function repoDirFor(command, cwd) {
  const text = String(command || '');
  const unquote = s => s.replace(/^(['"])(.*)\1$/, '$2');
  const dashC = text.match(/\bgit\s+(?:-c\s+\S+\s+)*-C\s+("[^"]+"|'[^']+'|\S+)[^;&|]*\scommit\b/);
  if (dashC) return resolve(cwd, unquote(dashC[1]));
  const cd = text.match(/^\s*cd\s+("[^"]+"|'[^']+'|\S+)\s*&&/);
  if (cd) return resolve(cwd, unquote(cd[1]));
  return cwd;
}

function git(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

// The git hook passes the commit message; the Claude Code hook passes the
// commit command, which includes the message.
export function buildPrompt({checklist, command, message, stat, diff, truncated}) {
  const what = message === undefined ? ['the commit command (which includes the commit message)', 'Commit command', command] : ['the commit message', 'Commit message', message];
  return [
    'You are an independent commit reviewer. You did not write this change; do not assume the author was right.',
    `Judge the staged changes and ${what[0]} against the checklist only.`,
    'Block if anything in the checklist is violated. Do not block for style or preference.',
    'You have no tools: you cannot run commands, read files or look anything up. Judge only from the text below, and say what you could not check rather than trying to check it. Do not write tool calls or commands.',
    'Keep your reply under 400 words.',
    'End your reply with exactly one line: `VERDICT: APPROVE` or `VERDICT: BLOCK`. Before it, if blocking, list each problem with file and what would fix it.',
    '', '## Checklist', checklist,
    '', `## ${what[1]}`, '```', what[2], '```',
    '', '## Staged files', '```', stat, '```',
    '', `## Staged diff${truncated ? ' (truncated; judge what is shown and say so)' : ''}`, '```diff', diff, '```',
  ].join('\n');
}

export function parseVerdict(output) {
  const lines = String(output || '').trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    const m = line.match(/VERDICT:\s*(APPROVE|BLOCK)\b/i);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

function block(reason) {
  process.stderr.write(`Commit blocked by the commit review hook.\n${reason}\n`);
  process.exit(2);
}

async function main() {
  let input;
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { block('Could not read the hook input.'); }
  const command = input?.tool_input?.command || '';
  if (!isGitCommit(command)) process.exit(0);

  const cwd = input.cwd || process.cwd();
  const dir = repoDirFor(command, cwd);
  if (!existsSync(dir)) block(`Could not find the repository directory ${dir}.`);

  let root, stat, diff, all;
  try {
    root = git(dir, ['rev-parse', '--show-toplevel']).trim();
    all = /\scommit\b[^;&|]*\s(-a|--all|-[a-zA-Z]*a[a-zA-Z]*)(\s|$)/.test(command);
    stat = git(root, ['diff', '--cached', '--stat']) + (all ? git(root, ['diff', '--stat']) : '');
    diff = git(root, ['diff', '--cached', '-M']) + (all ? git(root, ['diff', '-M']) : '');
  } catch (e) { block(e.message); }
  if (!diff.trim()) process.exit(0); // Nothing staged: git itself will refuse.

  const leak = secretScanProblem(root, {includeUnstaged: all});
  if (leak) block(leak);

  installGitHooks(root); // So commits made outside Claude Code's hooks are reviewed too.
  const result = await reviewStaged({root, command, stat, diff, reviewer: 'claude'});
  if (result.problem) block(result.problem);
  // The git commit-msg hook that follows need not review the same tree again;
  // with `commit -a` the tree changes once git stages the files, so it does.
  if (!all) recordApproval(root);
  process.stderr.write(result.output + '\n');
}

// Reviews staged changes against the checklist; {output} on approval, else {problem}.
export async function reviewStaged({root, command, message, stat, diff, reviewer, runReviewerImpl = runReviewer}) {
  const checklistPath = join(root, 'docs/ai/commit-review-checklist.md');
  if (!existsSync(checklistPath)) return {problem: 'docs/ai/commit-review-checklist.md is missing.'};
  const truncated = diff.length > MAX_DIFF_CHARS;
  const prompt = buildPrompt({
    checklist: readFileSync(checklistPath, 'utf8'), command, message, stat,
    diff: truncated ? diff.slice(0, MAX_DIFF_CHARS) : diff, truncated,
  });
  const r = await runReviewerImpl(reviewer, prompt);
  if (r.problem) return r;
  const verdict = parseVerdict(r.output);
  if (verdict === 'APPROVE') return {output: r.output};
  return {problem: verdict === 'BLOCK' ? r.output : `The reviewer gave no verdict:\n${r.output}`};
}

// fileURLToPath, not URL.pathname: on Windows the pathname is /D:/..., so the
// comparison would fail and the hook would silently allow every commit.
export const isDirectRun = (argv1, moduleUrl) => Boolean(argv1) && resolve(argv1) === resolve(fileURLToPath(moduleUrl));
// Claude Code lets a commit through when a hook crashes; only exit 2 blocks.
if (isDirectRun(process.argv[1], import.meta.url)) main().catch(error => block(`The hook failed (${error.message}).`));
