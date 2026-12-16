---
name: cockpit-ticket
description: Takes a ticket from its link or key to a pull request in the current folder, usually the worktree cockpit made for it. Reads the ticket through cockpit, so it works with whichever tracker cockpit uses. Use when given a ticket link or key to work on, including from cockpit's Start Claude buttons.
---

# Work a ticket through to a pull request

You get a ticket link or a key like `ABC-123`. You're usually started in the worktree cockpit made for it, on its branch, and cockpit has already moved the ticket to in progress. Cockpit answers on `http://127.0.0.1:8770` unless the person's runs elsewhere; calls from this machine need no login.

Copy this checklist and tick it off as you go:

```
- [ ] 1. Read the ticket
- [ ] 2. Check the branch
- [ ] 3. Find the code and plan
- [ ] 4. Make the change, with tests
- [ ] 5. Verify until it passes
- [ ] 6. Commit and open the PR (ask first)
```

## 1. Read the ticket

With cockpit's MCP tools, call `ticket` with the key. Without them:

```sh
curl -s http://127.0.0.1:8770/api/tickets/<KEY>/detail
```

It returns the summary, status, link, parent, description, acceptance criteria and comments as plain text. If it says the tracker can't give details, read the ticket with the tracker's own CLI.

Read the parent too when the ticket leans on it. Turn the acceptance criteria into a short list of things you'll check at the end. If the ticket doesn't say what done looks like, ask before writing code.

## 2. Check the branch

```sh
git status --short && git branch --show-current
```

- On a branch with the key in its name: work there.
- On the main branch: make one, `git switch -c feat/<KEY>/<short-slug>`. Never commit to the main branch.
- Uncommitted changes you didn't make: ask before touching them.

## 3. Find the code and plan

- Search before you read: `rg -n "<term>"` for the names in the ticket (screens, endpoints, labels, error text), then read the files that matter in full.
- Look for a similar feature already in the repo and follow it.
- For anything bigger than a small fix, write a short plan first: the files you'll change, the approach, and how you'll check each acceptance criterion. Share it if anything is uncertain.

## 4. Make the change, with tests

- Keep to what the ticket asks. Note anything else you spot, but leave it.
- Follow the code around you: naming, patterns, how much it comments.
- Add or update tests for the behaviour the ticket changes, where the repo has tests for that area.

## 5. Verify until it passes

Run the repo's own checks, the same ones cockpit runs for this worktree. With cockpit's MCP tools, call `verify` with the worktree's path. Without them:

```sh
curl -s -X POST http://127.0.0.1:8770/api/verify -H 'content-type: application/json' -d "{\"worktree\":\"$(git rev-parse --show-toplevel)\"}"
# then until it has a code
curl -s http://127.0.0.1:8770/api/jobs/<jobId>
```

When cockpit has no checks set for the repo (`jobId` is null), run the lint, type check and tests that cover what you touched, from the README, package scripts or Makefile.

Fix what fails and run them again until they pass. Don't skip, silence or delete a check to get there. Then read your diff (`git diff`) against the list from step 1, and check each item is covered.

## 6. Commit and open the PR

Ask before committing, and show what's going in.

```sh
git add <files>
git commit -m "<KEY>: <what changed>"
git push -u origin HEAD
gh pr create --title "<KEY>: <summary>" --body "<what and why, how it was tested, and the acceptance criteria checked>"
```

Put the key in the PR title so cockpit links the PR to the ticket, and the ticket's link in the body. If `gh` isn't installed or logged in, push the branch and give the person the compare link.

Move the ticket only when the person asks:

```sh
curl -s -X POST http://127.0.0.1:8770/api/tickets/<KEY>/status -H 'content-type: application/json' -d '{"status":"<status>"}'
```

The status must be one of `GET /api/tickets/statuses`. Many trackers move a ticket to review on their own once the PR is up, so check before moving it.
