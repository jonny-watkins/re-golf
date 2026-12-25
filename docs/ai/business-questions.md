# Questions for the business: answering and acting on them

Questions only the business can answer (fees, what may be listed, permissions, what
customers see) are kept in one table: "Questions for the business" in
`docs/plan/plan.md`. Two routines work on it, the same in every
AI tool. In Claude Code they are the skills `/answer-questions` and
`/review-questions`; in Codex, `$answer-questions` and `$review-questions`; in
any other tool, ask it to follow this file.

## The table

| Column | What goes in it |
|---|---|
| No. | `Q1`, `Q2` and so on. Never reuse a number. |
| Priority | `Blocking` (the next release cannot go live without an answer) or `Later`. |
| Question | Plain English, answerable by someone who is not a developer. |
| Why we ask | Where it came from (a test, a task) and what waits on it. |
| Status | `Open` (no answer yet), `Answered` (answer recorded, not acted on yet) or `Done` (acted on). |
| Answer | The answer in the words it was given, not a summary. |
| Answered by, date | The person who gave the answer, and the date, for example `Jo Smith (Owner), 14 March`. |
| Follow-up | For `Done`: where it went, for example "Decisions: Seller fee" or "task 12". |

To add a question, add a row with the next number, its Priority and Status `Open`.

## Answering questions (`answer-questions`)

For whoever relays the business's answers. It changes nothing but the table.

1. List every `Open` question, the `Blocking` ones first: number, priority,
   question and why we ask. When the plan has an "Answer these first" list,
   list and ask the questions in its order, then the rest. Then ask
   whether the user wants to answer some now or only wanted to see them. If
   only to see them, stop there.
2. Ask the user each question in turn. Each one offers "Skip" (it stays
   `Open`) and "Stop here" (no more questions). They may also say it is not
   decided yet, which is the same as Skip.
3. If no question was answered, stop: change nothing, create no branch, make
   no commit and open no pull request. Say so.
4. For each answer, ask who gave it, unless the user says it is their own.
   Use today's date.
5. Only now, start a new branch from an up-to-date `main`:
   `feature/business-answers-<yyyy-mm-dd>`.
6. Read the answer back as you will record it, and change it if the user asks.
   Keep their words: correct spelling only.
7. Never record a real person's details, a password or
   any other secret (see `AGENTS.md`). If an answer contains one, record the
   rest and write "(details kept outside Git)" in their place.
8. Write each answer into its row and set Status to `Answered`. Change no
   other row, and nothing outside the table.
9. Commit, push and open a pull request into `main` titled
   "Business answers: Q1, Q3" (the numbers answered). List the questions and
   answers in the description. Don't merge it: the owner does. If the user
   stops before the commit, delete the branch so nothing is left behind.

## Acting on answers (`review-questions`)

For a developer or agent, before planning work.

1. List every `Answered` question with its answer.
2. For each, propose what follows, in plain English:
   - a line in the plan's Decisions table, when it settles a business rule;
   - a new task row, when it needs work (and which phase);
   - nothing, when it confirms the app as it is.
3. Ask the owner to agree to each proposal before recording it. An answer that
   is unclear, or conflicts with a Decision, goes back as a new `Open`
   question rather than being guessed.
4. Record what was agreed: add the Decision or the task, set the question's
   Status to `Done` and fill in Follow-up.
5. Do this in one pull request into `main` per review, and do not start the
   tasks it creates in the same pull request: each task gets its own.
