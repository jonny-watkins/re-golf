// gitleaks secret scans shared by the agent hooks. Findings are
// redacted, so a secret is never printed. Each scan returns the reason to
// block, or null when the text or changes are clean. Fails closed: when
// gitleaks is missing or fails, the reason says so.
//
// gitleaks is installed once per computer (GITLEAKS_INSTALL); it is an
// open-source tool released on GitHub (github.com/gitleaks/gitleaks).
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

export const GITLEAKS_INSTALL = 'Install gitleaks: `brew install gitleaks` on macOS, `winget install Gitleaks.Gitleaks` on Windows.';

export const GITLEAKS_MISSING = `gitleaks is not installed, so the secret scan cannot run. ${GITLEAKS_INSTALL}`;
const NOT_A_SECRET = 'If it is not a secret (a made-up test value), add a kind of value to .gitleaks.toml or a one-off Fingerprint to .gitleaksignore.';
const OUTPUT = ['--redact', '--no-banner', '--no-color', '--verbose'];

function problemFrom(r, what) {
  if (r.error?.code === 'ENOENT') return GITLEAKS_MISSING;
  if (r.error) return `The secret scan could not run (${r.error.message}).`;
  if (r.status === 1) return `gitleaks found what looks like a secret in ${what} (values redacted):\n${`${r.stdout || ''}${r.stderr || ''}`.trim()}\nRemove it. ${NOT_A_SECRET}`;
  if (r.status !== 0) return `The secret scan failed (exit ${r.status}): ${(r.stderr || '').trim()}`;
  return null;
}

const binaryOf = binary => binary || process.env.AGENT_GITLEAKS || 'gitleaks';

// Text an agent is about to write: a file's new content or a shell command.
export function textSecretProblem(text, root, {run = spawnSync, binary} = {}) {
  if (!String(text || '').trim()) return null;
  const config = join(root, '.gitleaks.toml');
  const args = ['stdin', ...OUTPUT, ...(existsSync(config) ? ['--config', config] : [])];
  return problemFrom(run(binaryOf(binary), args, {input: String(text), encoding: 'utf8', timeout: 30_000}), 'what is about to be written');
}

// Staged changes before a commit (and the unstaged ones too for `commit -a`).
export function secretScanProblem(root, {includeUnstaged = false, run = spawnSync, binary} = {}) {
  for (const extra of [['--staged'], ...(includeUnstaged ? [[]] : [])]) {
    const problem = problemFrom(run(binaryOf(binary), ['git', '--pre-commit', ...extra, ...OUTPUT, root], {cwd: root, encoding: 'utf8', timeout: 120_000}), 'the changes');
    if (problem) return problem;
  }
  return null;
}
