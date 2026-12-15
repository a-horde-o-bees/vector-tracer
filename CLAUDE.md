# Working in this repository

## Shared architecture: a-horde-o-bees/shared-decisions

Decisions shared by every A Horde O Bees app (hosting, domains, release, Android, privacy, licensing) are recorded
once in the repository `a-horde-o-bees/shared-decisions`. Attach it to the session and read its `README.md` and the file for
the area before making an architectural choice here.

- If this app is about to differ from a decision there, raise it with the owner rather than diverging quietly.
- When work here changes a shared decision or turns up a consideration the other apps should know, update the shared-decisions
  repository in the same piece of work: edit the decision, update its **Apps** line, add anything unsettled to
  `open-questions.md`, and name in the commit message every app that now needs a change.
