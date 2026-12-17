# Auto-apply

Auto-apply lets branch-review change your code for you. You click the sparkle on a comment. An agent reads the comment, edits the code, and the comment resolves.

Two agents can do this work. You choose one in the sidebar, next to **Auto apply comments with**.

| Agent | Who runs the agent | Best for |
| --- | --- | --- |
| Cursor | The branch-review server runs `cursor-agent` | Cursor users who want it hands-off |
| Claude | The branch-review server runs `claude -p` | Claude users who want it hands-off |

## Set up in two steps

Run `npm link` once inside the branch-review checkout so `branch-review` is on your `PATH`. Or use `node /absolute/path/to/branch-review/bin/branch-review.js` in place of `branch-review` below.

1. Check this machine:

   ```bash
   branch-review doctor /path/to/your/repo
   ```

   The report shows what is installed, what is signed in, and which agent to pick.

2. Install and sign in to one agent CLI:

   | Agent | Install | Sign in |
   | --- | --- | --- |
   | Cursor | `curl https://cursor.com/install -fsS \| bash` | `agent login` |
   | Claude | `npm install -g @anthropic-ai/claude-code` | `claude` (follow the prompt) |

Then start the app, open the repo, and pick an agent next to **Auto apply comments with**. If you pick nothing, the app picks the first agent that is ready.

## How the CLI agents work

1. You click the sparkle. The comment gets `dispatched: true`.
2. Every second, the server looks for a dispatched comment that is ready.
3. The server makes an isolated git worktree at `.branch-review/worktrees/auto-apply`. Your own working tree is never touched.
4. The server runs the agent CLI in that worktree. A change request runs in edit mode. A question runs in read-only ask mode.
5. Both modes get the commit SHA, subject, body, and the relevant diff in the prompt (line hunk, whole-file diff, or full commit diff). Ask mode must not rely on shell tools to rediscover that context.
6. For a change request, the server runs `git commit --fixup=<reviewed SHA>` and cherry-picks the commit onto the review branch. The comment resolves.
7. For a question, the agent answer is added as a reply in the comment thread.

The server uses these flags:

| Agent | Edit | Ask |
| --- | --- | --- |
| Cursor | `-p --trust --force <prompt> --output-format text` | `-p --trust --mode ask <prompt> --output-format text` |
| Claude | `-p <prompt> --output-format text --permission-mode acceptEdits` | `-p <prompt> --output-format text` |

If the agent fails, the server takes the comment back (it is no longer sent) and shows the reason on the comment as `applyError`. Typical reasons are "not signed in", a timeout (10 minutes), an agent that made no file changes, or a cherry-pick conflict. Fix the cause and send the comment again.

## Who may rewrite history

Only **Apply comments** may rewrite history. It is gated by a confirmation dialog.

The sparkle and auto-apply only add new commits. If an agent changes history in the sparkle flow, the server discards the change and shows the reason on the comment. If a comment needs a history rewrite (split, combine, reorder), the agent says so, and the comment waits for **Apply comments**.

## The "Apply comments" button

Apply comments adds fixups for code changes. To guide regrouping, leave a commit comment on a `fixup!` or `fix(review):` commit. For example, “Fold this into abc1234” or “Split this commit and fold its pieces into the appropriate parents.” Auto-apply and Apply comments leave these instructions open. Use file or line comments for code edits.

1. **Gather.** The server collects every open comment (commit, file and line) and the commit list.
2. **Plan and apply.** The agent works in a scratch worktree on branch `branch-review/plan`. It uses `git commit --fixup` and records the comment ID and reviewed SHA for each change.
3. **Conflicts.** If two or more comments cannot all be satisfied, nothing is applied. Each conflicting comment gets an agent reply that says why and names the other comments. The error banner lists them too.
4. **Checks and publish.** If no comment conflicts, the server checks that no rebase is left in progress, the tree is clean, and the branch is still built on the base. Then it saves the old tip under `refs/branch-review/backup/<branch>/<time>` and moves the review branch. To undo, run `git branch -f <branch> <backup ref>`. The server never pushes.
5. **Clean up commits.** When only regroup instructions remain, the agent prepares one fixup per owner. Pieces can include separate edits in the same file. The server checks that each owner is an earlier non-fixup commit and that the pieces reproduce the original fixup. It runs `git rebase -i --autosquash` and applies saved commit messages. Fixups without guidance keep their original targets.

If the agent cannot identify the owners or the checks fail, the instructions stay open. Give the agent specific owner SHAs in a reply and try again. After a split, the thread follows the first owner and the reply lists all owners. Review the intermediate commits to check the grouping.

If Git reports unmerged files, the configured agent can edit only those files in the scratch worktree. The server stages the resolution and continues the rebase. It stops if the conflict remains, the agent changes other files, or the final tree differs from the original. Comments and reviewed marks follow the rewritten commits.

A question gets an agent reply and resolves, with no change to the branch. Review intermediate commits after conflict resolution. The final tree check cannot verify the intent of each intermediate change.

Apply comments needs Cursor Agent or Claude Code. With Claude Code, the server allows file edits and `git` commands only.

## The "Auto apply comments with" checkbox

The checkbox does not turn the feature on. Any comment you send with the sparkle is applied. The checkbox controls one thing only: whether a comment is sent **by itself** a few seconds after you write it.

When the checkbox is off, nothing is sent by itself. A new comment, a reply, an edited reply, or a reopened comment waits until you click the sparkle or **Apply comments**. Turning the checkbox off also cancels every countdown and takes back every comment that waits for the agent. A run that already started is not stopped.

When the checkbox is on, a new comment shows a countdown. You can pause it, send it now, or take it back. The delay is `autoApplyDelaySeconds` (0 to 300) in `config.json`.

## MCP tools

The bundled MCP server is still available for agents that want to read and resolve comments. It is no longer an agent choice. See [MCP.md](MCP.md).

## What `init` writes

`branch-review init [repo]` is safe to run more than once. It never overwrites a file you changed unless you pass `--force`.

| File | Purpose | Shared? |
| --- | --- | --- |
| `.cursor/mcp.json` | MCP server entry for Cursor, pinned to the workspace folder | No, it has a machine path |
| `.cursor/rules/branch-review.mdc` | Tells the Cursor agent to keep polling | Yes |
| `.mcp.json` | MCP server entry for Claude Code | No, it has a machine path |
| `.claude/commands/apply-branch-review.md` | The `/apply-branch-review` slash command | Yes |

`init` adds the two machine-specific files to `.git/info/exclude`, so they are not committed by accident. It exits with code 1 when a file needs your attention, for example when a different `branch-review` entry already exists.

## Custom agent command

To use another agent, set `BRANCH_REVIEW_APPLY_CMD` before you start the server. The server runs it with `/bin/sh -c` inside the worktree.

| Input | How it arrives |
| --- | --- |
| The prompt | On **stdin**, and in `BRANCH_REVIEW_PROMPT` |
| The mode | `BRANCH_REVIEW_MODE` (`edit` or `ask`) |

The prompt is never put in the command line, so comment text cannot inject shell commands. Write the answer for an `ask` run to stdout. Exit with a non-zero code to give the comment back.

```bash
BRANCH_REVIEW_APPLY_CMD='my-agent --prompt-from-stdin' npx branch-review
```

## Security

The server accepts requests from loopback only. A request is refused with `403` when its `Host` is not `localhost`, `127.0.0.1`, or `[::1]`, or when its `Origin` is another website. This stops other machines on your network, and web pages in your browser, from sending comments to your agent. It also means you cannot open the UI from another machine.

An auto-apply agent can run code in the worktree. Send only comments you wrote.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| Run `branch-review doctor` and the agent shows "not found" | The CLI is not on `PATH`. The server also looks in `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin` and `/usr/local/bin`. |
| Comment returns with "not signed in" | Run `agent login` (Cursor) or `claude` (Claude), then send the comment again. |
| Comment returns with "timed out" | The agent ran for more than 10 minutes. Split the comment into smaller ones. |
| Comment says it needs a history rewrite | The sparkle only adds commits. Use **Apply comments** for splits, combines and reorders. |
| Apply comments says comments conflict | Read the reply on each listed comment. Change or remove one of them, then apply again. |
| Apply comments fails with a rebase conflict on a rename | Fixed in current branch-review: a fix that updates later call sites is split by path before fold. Update branch-review and click **Apply comments** again. |
| Cherry-pick conflict | The review branch moved. The cherry-pick is aborted and the comment returns with the reason. Send it again. |
| `403` in the browser console | You opened the UI from a non-loopback host. Use `http://localhost:8787`. |
