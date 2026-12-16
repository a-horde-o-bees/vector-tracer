# Working in this repository

## Shared design

How A Horde O Bees builds things in general is in the repository `a-horde-o-bees/shared-design`. Attach it to the
session and read its `README.md` and `repository.md` before working on this repository's design: they say how this
repository's `## Design` section, `DESIGN.md` and `README.md` divide the work, and how this repository reviews its
alignment with shared-design. Nothing in shared-design changes this repository by itself; this repository decides,
with the owner, what it adopts.

## Previews: give the owner the link

Changes are tried on a Workers Builds Preview, never on the live site: work on a branch, never push to `main` (a push
to `main` deploys https://vectortracer.ahordeobees.com). At the end of every set of commits pushed to a branch, give the
owner the branch's preview link, after checking that it is built:

1. Wait for the check run "Workers Builds: vector-tracer" on the pushed head commit to finish with success
   (`gh api repos/a-horde-o-bees/vector-tracer/commits/<sha>/check-runs`). If it fails, say so and give its details link
   instead of a preview link.
2. The link is `https://<slug>-vector-tracer.a-horde-o-bees.workers.dev`, where the slug is the branch name in lower case
   with every other character turned into `-` (`claude/fit-shapes-one-scroller` -> `claude-fit-shapes-one-scroller`).
   Confirm it where you can: the Cloudflare API lists each preview with its `urls`
   (`GET /accounts/{account_id}/workers/workers/vector-tracer/previews`).
3. Put the link at the end of the closing message, with the commit it shows. The session's own network usually cannot
   open workers.dev addresses, so say whether you saw the page or only the build's success.
