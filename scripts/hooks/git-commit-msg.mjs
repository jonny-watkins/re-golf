#!/usr/bin/env node
// Git commit-msg hook for every tool and person, run by
// .githooks/commit-msg once `core.hooksPath` is .githooks (turned on by
// scripts/install-git-hooks.mjs). It blocks the commit (exit 1)
// unless gitleaks finds no secret in the message or the staged changes and a
// separate model approves them against docs/ai/commit-review-checklist.md.
// The reviewer is the current tool's CLI (scripts/hooks/reviewers.mjs). If
// the Claude Code hook has just approved the same staged tree, the review is
// not repeated. Fails closed. `git commit --no-verify` skips it; agents must
// not use that.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {reviewStaged} from './commit-review.mjs';
import {commitSizeReminder} from './commit-size.mjs';
import {secretScanProblem, textSecretProblem} from './gitleaks.mjs';
import {pickReviewer, takeApproval} from './reviewers.mjs';

// The message as git will record it: comment lines dropped.
export const messageText = raw => String(raw || '').split(/\r?\n/).filter(line => !line.startsWith('#')).join('\n').trim();

function git(args) {
  const r = spawnSync('git', args, {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

function block(reason) {
  process.stderr.write(`Commit blocked by the commit review hook.\n${reason}\n`);
  process.exit(1);
}

export async function main(messageFile, {env = process.env} = {}) {
  if (!messageFile) block('git did not pass the commit message file.');
  const root = git(['rev-parse', '--show-toplevel']).trim();
  const diff = git(['diff', '--cached', '-M']);
  if (!diff.trim()) return; // An empty commit changes nothing to review.
  const reminder = commitSizeReminder(git(['diff', '--cached', '--numstat']));
  if (reminder) process.stderr.write(`${reminder}\n`);
  const message = messageText(readFileSync(resolve(root, messageFile), 'utf8'));
  const leak = textSecretProblem(message, root) || secretScanProblem(root);
  if (leak) block(leak);
  if (takeApproval(root)) {
    process.stderr.write('Already reviewed and approved by the Claude Code commit hook.\n');
    return;
  }
  const reviewer = pickReviewer({env});
  if (reviewer.problem) block(reviewer.problem);
  process.stderr.write(`Reviewing the staged changes with ${reviewer.name} (this can take a few minutes)...\n`);
  const result = await reviewStaged({root, message, stat: git(['diff', '--cached', '--stat']), diff, reviewer: reviewer.name});
  if (result.problem) block(result.problem);
  process.stderr.write(result.output + '\n');
}

const isDirectRun = Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectRun) {
  main(process.argv[2]).catch(error => block(`The hook failed (${error.message}).`));
}
