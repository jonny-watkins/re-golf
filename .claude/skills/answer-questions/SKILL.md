---
name: answer-questions
description: List the open questions for the business in docs/plan/plan.md, ask the user for each answer and who gave it, record the answers in the plan and open a pull request. Use when asked to "answer the business questions", "record the business's answers" or "what questions are open".
---

# Answer the questions for the business

Follow "Answering questions" in `docs/ai/business-questions.md`, the same
steps every AI tool uses. Read that file first.

In short: list the `Open` questions and ask whether the user wants to answer
any or only see them. Ask each in turn, with "Skip" and "Stop here"; if nothing
is answered, change nothing (no branch, no commit, no pull request). Record each answer in their words with who gave it and today's
date, set its Status to `Answered`, and open a pull request into `main`
that changes only the table. Never record a real person's details or a secret.
