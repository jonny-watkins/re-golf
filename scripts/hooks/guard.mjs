#!/usr/bin/env node
// Claude Code PreToolUse hook: blocks an agent from
// - writing anything gitleaks recognises as a secret: the new text of every
//   file edit and every shell command (agents write files through the shell
//   too) is scanned before it runs, so a secret never reaches the disk, the
//   shell or Git (without gitleaks installed this scan is skipped, with a
//   notice);
// - editing secrets (.env files, cloud credentials, keys) or the private
//   files the repository ignores (guard.config.mjs: PRIVATE_FOLDERS);
// - printing or overwriting a .env file from the shell;
// - deploying or changing production (guard.config.mjs);
// - pushing directly to a protected branch, which takes changes only through
//   pull requests.
// A person can still do any of these: GitHub's Actions page, or `! <command>`
// typed in the Claude Code prompt, which runs without this hook. The hook is a
// seatbelt against mistakes, not a security boundary: a determined command can
// get round a pattern match.
//
// Exit 2 blocks the tool call; the reason on stderr is shown to the agent.
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {basename, isAbsolute, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {GITLEAKS_MISSING, textSecretProblem} from './gitleaks.mjs';
import {CHANGES_SOMETHING, PRIVATE_FOLDERS, PRODUCTION_TARGETS, PRODUCTION_WORKFLOWS, PROTECTED_BRANCHES} from './guard.config.mjs';

const SECRET_FILE = /^(?:\.env(?:\..+)?|credentials|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?|.+\.(?:pem|key|p12|pfx))$/i;
const NOT_SECRET = /^\.env\.example$|\.pub$/i;

export function editProblem(filePath, {repoRoot, isIgnored, privateFolders = PRIVATE_FOLDERS}) {
  if (!filePath) return null;
  const name = basename(filePath);
  if (SECRET_FILE.test(name) && !NOT_SECRET.test(name)) {
    return `${name} holds secrets. Agents must not edit it; ask the owner to change it.`;
  }
  if (/(?:^|[\\/])\.(?:aws|ssh|gcloud|azure)[\\/]/.test(filePath)) return 'Cloud and SSH configuration and credentials are not edited by agents; ask the owner.';
  const absolute = resolve(repoRoot, filePath);
  const rel = relative(repoRoot, absolute).split(sep).join('/');
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  if (privateFolders.some(folder => rel.startsWith(folder)) && isIgnored(rel)) {
    return `${rel} is a private file that Git ignores. Agents must not write private data into the repository.`;
  }
  return null;
}

const ENV_FILE = /(^|[\s'"=<>|;&(/])(\.env(?:\.[\w.-]+)?)(?=$|[\s'";|&)<>])/g;
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function commandProblem(command, {protectedBranches = PROTECTED_BRANCHES, productionTargets = PRODUCTION_TARGETS, changesSomething = CHANGES_SOMETHING, productionWorkflows = PRODUCTION_WORKFLOWS} = {}) {
  const text = String(command || '');
  const workflowRun = text.match(/\bgh\s+workflow\s+run\b([^;&|]*)/i);
  const dispatch = text.match(/\bgh\s+api\b([^;&|]*dispatches[^;&|]*)/i);
  if ((workflowRun && productionWorkflows.test(workflowRun[1])) || (dispatch && productionWorkflows.test(dispatch[1]))) {
    return 'Production is released only by a person, from GitHub → Actions.';
  }
  if (productionTargets.some(target => target.test(text)) && changesSomething.test(text)) {
    return 'This command would change production. Agents may read production but not deploy to it or change it; ask the owner to run it.';
  }
  for (const branch of protectedBranches) {
    const push = new RegExp(`\\bgit\\b[^;&|]*\\bpush\\b[^;&|]*(?:\\s|:)(?:refs/heads/)?${escapeRegExp(branch)}(?=$|[\\s;&|])`);
    if (push.test(text)) {
      return `Nothing is pushed straight to ${branch}: every change arrives through a pull request. Push a feature/* branch and open one.`;
    }
  }
  for (const match of text.matchAll(ENV_FILE)) {
    if (/^\.env\.example$/i.test(match[2])) continue;
    const before = text.slice(0, match.index + match[1].length);
    // Loading a .env file without showing it is fine, from any folder.
    if (/(?:--env-file(?:-if-exists)?[= ]+['"]?|(?:^|[\s;&|(])(?:source|\.)\s+['"]?)[^\s'";|&]*$/.test(before)) continue;
    return `This command reads or writes ${match[2]} directly, which could print or overwrite secrets. Load it with \`node --env-file=${match[2]}\` instead, or ask the owner.`;
  }
  return null;
}

// The text a tool call would write: a shell command, or a file's new content.
export function textToWrite(tool, args = {}) {
  if (tool === 'Bash') return args.command;
  if (tool === 'Write') return args.content;
  if (tool === 'Edit') return args.new_string;
  if (tool === 'MultiEdit') return (args.edits || []).map(e => e.new_string).join('\n');
  if (tool === 'NotebookEdit') return args.new_source;
  return '';
}

function gitIgnored(repoRoot) {
  return rel => spawnSync('git', ['-C', repoRoot, 'check-ignore', '-q', '--no-index', rel]).status === 0;
}

function block(reason) {
  process.stderr.write(`Blocked by the guard hook: ${reason}\n`);
  process.exit(2);
}

function main() {
  let input;
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { block('could not read the hook input.'); }
  const tool = input.tool_name || '';
  const args = input.tool_input || {};
  const repoRoot = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const problem = tool === 'Bash'
    ? commandProblem(args.command)
    : editProblem(args.file_path || args.notebook_path, {repoRoot, isIgnored: gitIgnored(repoRoot)});
  if (problem) block(problem);
  const secret = textSecretProblem(textToWrite(tool, args), repoRoot);
  // Without gitleaks the call goes ahead (so it can be installed) with a
  // notice; the commit hook still blocks until it is installed.
  if (secret === GITLEAKS_MISSING) {
    process.stdout.write(JSON.stringify({systemMessage: `Not scanned for secrets: ${GITLEAKS_MISSING} Commits are blocked until it is.`}));
    return;
  }
  if (secret) block(secret);
}

export const isDirectRun = (argv1, moduleUrl) => Boolean(argv1) && resolve(argv1) === resolve(fileURLToPath(moduleUrl));
// Claude Code lets a call through when a hook crashes; only exit 2 blocks.
if (isDirectRun(process.argv[1], import.meta.url)) {
  try { main(); } catch (error) { block(`the hook failed (${error.message}).`); }
}
