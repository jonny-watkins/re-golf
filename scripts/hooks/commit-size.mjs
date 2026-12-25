// A reminder, never a block, when a commit is bigger than AGENTS.md asks
// for: one logical change per commit, under about 400 changed
// lines, so the review is quick and a person can check it.
export const COMMIT_LINES_HINT = 400;

// Changed lines from `git diff --numstat` output; binary files count as 0.
export function changedLines(numstat) {
  return String(numstat || '').split('\n').reduce((total, line) => {
    const [added, deleted] = line.split('\t');
    return total + (Number(added) || 0) + (Number(deleted) || 0);
  }, 0);
}

export function commitSizeReminder(numstat) {
  const lines = changedLines(numstat);
  return lines > COMMIT_LINES_HINT
    ? `Reminder: this commit changes ${lines} lines. AGENTS.md asks for one logical change per commit, under about ${COMMIT_LINES_HINT} lines (code, then data and fixtures, then docs), so reviews stay quick.`
    : null;
}
