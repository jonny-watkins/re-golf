// The commit reviewer for whichever AI tool is in use: Claude Code,
// Codex or Copilot, each on its top model, with no tools and an empty working
// directory, so the reviewer sees only the prompt and cannot trigger a commit
// hook itself.
import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

export const REVIEWERS = ['claude', 'codex', 'copilot'];
// Codex's default model is its recommended one; set AGENT_REVIEW_MODEL to choose.
export const TOP_MODEL = {claude: 'claude-opus-5-5', copilot: 'claude-opus-5.5', codex: null};

// AGENT_REVIEWER if set; otherwise the tool running the commit, where it marks
// its shell (Codex and Copilot document no reliable marker, so these are best
// effort); otherwise the first of the three that is installed.
export function pickReviewer({env = process.env, installed = name => isInstalled(name)} = {}) {
  const chosen = String(env.AGENT_REVIEWER || '').trim().toLowerCase();
  if (chosen) return REVIEWERS.includes(chosen) ? {name: chosen} : {problem: `AGENT_REVIEWER must be one of ${REVIEWERS.join(', ')}, not "${env.AGENT_REVIEWER}".`};
  const running = env.CLAUDECODE ? 'claude'
    : env.CODEX_THREAD_ID || env.CODEX_SANDBOX_NETWORK_DISABLED ? 'codex'
      : env.COPILOT_CLI || env.GITHUB_COPILOT_CLI_MODE || /copilot/i.test(env.AI_AGENT || '') ? 'copilot' : null;
  if (running && installed(running)) return {name: running};
  const first = REVIEWERS.find(installed);
  return first ? {name: first}
    : {problem: 'No AI reviewer is installed: install Claude Code (`claude`), Codex (`codex`) or GitHub Copilot CLI (`copilot`), and sign in.'};
}

function isInstalled(name) {
  return spawnSync(name, ['--version'], {encoding: 'utf8', timeout: 30_000}).status === 0;
}

// The command line for one reviewer; the prompt goes on stdin.
export function reviewerArgs(name, model) {
  if (name === 'claude') return ['-p', '--model', model, '--tools', '', '--setting-sources', 'user', '--no-session-persistence'];
  if (name === 'copilot') return ['-s', ...(model ? ['--model', model] : []), '--available-tools', '--no-custom-instructions', '--no-auto-update', '--no-color'];
  return ['exec', ...(model ? ['--model', model] : []), '--sandbox', 'read-only', '--skip-git-repo-check', '--color', 'never', '-'];
}

// Runs the review and returns {output} or {problem}. A Copilot plan may not
// offer the top model; the review then uses Copilot's default and says so.
export async function runReviewer(name, prompt, {env = process.env, run = spawnSync, spawnImpl = spawn, stallMs, deadlineMs} = {}) {
  const work = mkdtempSync(join(tmpdir(), 'commit-review-'));
  try {
    const model = env.AGENT_REVIEW_MODEL || TOP_MODEL[name];
    if (name === 'claude') return await streamClaudeReview(prompt, {model, cwd: work, spawnImpl, stallMs, deadlineMs});
    const call = chosen => run(name, reviewerArgs(name, chosen), {input: prompt, encoding: 'utf8', cwd: work, maxBuffer: 16 * 1024 * 1024,
      timeout: 540_000});
    let r = call(model);
    let note = '';
    if (name === 'copilot' && !env.AGENT_REVIEW_MODEL && /model .* is not available/i.test(`${r.stdout || ''}${r.stderr || ''}`)) {
      note = `(${model} is not on this Copilot plan, so Copilot's default model reviewed.)\n`;
      r = call(null);
    }
    if (r.error || r.status !== 0) return {problem: `The ${name} reviewer could not run (${r.error?.message || (r.stderr || '').trim() || `exit ${r.status}`}).`};
    return {output: note + String(r.stdout || '').trim()};
  } finally { rmSync(work, {recursive: true, force: true}); }
}

// A reviewer with no tools can still try to use them: one once wrote
// tool calls as text and repeated them until the hook's time limit (20,000
// characters in 90 seconds, no verdict). Tool-call markup in the answer, or an
// answer longer than any review needs, stops the attempt like a stall.
const TOOL_CALL_TEXT = /<(?:invoke|function_calls|parameter name=)|<\/?antml:/i;
export const MAX_REVIEW_CHARS = 30_000;
// Claude reviews stream their progress: thinking-token counts while the model
// thinks, and the answer in small pieces (--include-partial-messages), so a
// healthy review is never silent for long. The Anthropic API sometimes stops
// answering partway through a request: the process then sits idle until killed
// (seen once: the same review took 27 seconds once and stalled for over
// five minutes the next time). So an attempt that reports nothing for stallMs
// is stopped and a fresh one started, up to `attempts`, all before deadlineMs,
// which stays inside the hook's own 10-minute limit.
export const STALL_MS = 90_000;
export const DEADLINE_MS = 540_000;
export async function streamClaudeReview(prompt, {model, cwd, spawnImpl = spawn, stallMs = STALL_MS, deadlineMs = DEADLINE_MS, attempts = 3} = {}) {
  const started = Date.now();
  const stalls = [];
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const remaining = deadlineMs - (Date.now() - started);
    if (remaining <= 0) break;
    const r = await claudeAttempt(prompt, {model, cwd, spawnImpl, stallMs, limitMs: remaining});
    if (r.output !== undefined) return {output: (stalls.length ? `(Review attempt ${attempt}: ${stalls.length} earlier attempt${stalls.length > 1 ? 's' : ''} did not finish and ${stalls.length > 1 ? 'were' : 'was'} restarted: ${stalls.join('; ')}.)\n` : '') + r.output};
    if (!r.stalled) return {problem: `The claude reviewer could not run (${r.problem}).`};
    stalls.push(r.stalled);
  }
  return {problem: `The claude reviewer did not finish (${stalls.join('; ')}). Try the commit again.`};
}

function claudeAttempt(prompt, {model, cwd, spawnImpl, stallMs, limitMs}) {
  return new Promise(resolve => {
    const child = spawnImpl('claude', [...reviewerArgs('claude', model), '--output-format', 'stream-json', '--verbose', '--include-partial-messages'], {cwd, stdio: ['pipe', 'pipe', 'pipe']});
    let buffer = '', answer = '', stderr = '', result = null, settled = false, stallTimer, limitTimer;
    const finish = value => {
      if (settled) return;
      settled = true; clearTimeout(stallTimer); clearTimeout(limitTimer);
      resolve(value);
    };
    const stop = reason => { try { child.kill(); } catch { /* already gone */ } finish({stalled: reason}); };
    const armStall = () => { clearTimeout(stallTimer); stallTimer = setTimeout(() => stop(`no progress for ${Math.round(stallMs / 1000)} s, the API stopped answering`), stallMs); };
    limitTimer = setTimeout(() => stop('the time limit was reached'), limitMs);
    armStall();
    child.stdout.on('data', chunk => {
      armStall();
      buffer += chunk;
      for (let i; (i = buffer.indexOf('\n')) >= 0;) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; /* not an event line */ }
        if (event.type === 'result') result = event;
        const delta = event.type === 'stream_event' ? event.event?.delta : null;
        if (delta?.type === 'text_delta') {
          answer += delta.text || '';
          if (TOOL_CALL_TEXT.test(answer)) return stop('it wrote tool calls, though it has no tools');
          if (answer.length > MAX_REVIEW_CHARS) return stop(`it wrote over ${MAX_REVIEW_CHARS.toLocaleString('en-GB')} characters without a verdict`);
        }
      }
    });
    child.stderr.on('data', chunk => { armStall(); stderr += chunk; });
    child.on('error', error => finish({problem: error.message}));
    child.on('close', code => {
      if (result && !result.is_error && typeof result.result === 'string') finish({output: result.result.trim()});
      else finish({problem: result?.is_error ? `the API answered with an error: ${String(result.result || result.subtype).slice(0, 300)}` : stderr.trim() || `exit ${code} without a result`});
    });
    child.stdin.on('error', () => { /* the child ended before reading the prompt */ });
    child.stdin.end(prompt);
  });
}

// After the Claude Code hook approves, it records the staged tree so the git
// hook that follows does not review the same changes again. Used once.
const recordPath = (root, run) => resolve(root, run('git', ['-C', root, 'rev-parse', '--git-path', 'reviewed-tree'], {encoding: 'utf8'}).stdout.trim());
const stagedTree = (root, run) => run('git', ['-C', root, 'write-tree'], {encoding: 'utf8'}).stdout.trim();

export function recordApproval(root, {run = spawnSync} = {}) {
  writeFileSync(recordPath(root, run), stagedTree(root, run));
}

export function takeApproval(root, {run = spawnSync} = {}) {
  const path = recordPath(root, run);
  let recorded = '';
  try { recorded = readFileSync(path, 'utf8').trim(); } catch { return false; }
  rmSync(path, {force: true});
  return Boolean(recorded) && recorded === stagedTree(root, run);
}
