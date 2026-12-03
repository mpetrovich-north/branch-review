# Auto-apply

Auto-apply lets branch-review change your code for you. You click the sparkle on a comment. An agent reads the comment, edits the code, and the comment resolves.

Three agents can do this work. You choose one in the sidebar, under **Apply with**.

| Apply with | Who runs the agent | Best for |
| --- | --- | --- |
| Cursor Agent | The branch-review server runs `cursor-agent` | Cursor users who want it hands-off |
| Claude Code | The branch-review server runs `claude -p` | Claude users who want it hands-off |
| My own agent (MCP) | Your open Cursor or Claude session | People who want to watch the agent work |

## Set up in three steps

Run `npm link` once inside the branch-review checkout so `branch-review` is on your `PATH`. Or use `node /absolute/path/to/branch-review/bin/branch-review.js` in place of `branch-review` below.

1. Check this machine:

   ```bash
   branch-review doctor /path/to/your/repo
   ```

   The report shows what is installed, what is signed in, and which agent to pick.

2. Install and sign in to one agent CLI (skip this step for "My own agent"):

   | Agent | Install | Sign in |
   | --- | --- | --- |
   | Cursor | `curl https://cursor.com/install -fsS \| bash` | `agent login` |
   | Claude | `npm install -g @anthropic-ai/claude-code` | `claude` (follow the prompt) |

3. Wire the repo for your agent:

   ```bash
   branch-review init /path/to/your/repo
   ```

   This writes the MCP config and agent instructions. See [What `init` writes](#what-init-writes).

Then start the app, open the repo, and pick an agent under **Apply with**. If you pick nothing, the app picks the first agent that is ready. If no CLI is ready, it picks "My own agent".

## How the CLI agents work

1. You click the sparkle. The comment gets `dispatched: true`.
2. Every second, the server looks for a dispatched comment that is ready.
3. The server makes an isolated git worktree at `.branch-review/worktrees/auto-apply`. Your own working tree is never touched.
4. The server runs the agent CLI in that worktree. A change request runs in edit mode. A question runs in read-only ask mode.
5. For a change request, the server commits `fix(review): ...` and cherry-picks the commit onto the review branch. The comment resolves.
6. For a question, the agent answer is added as a reply in the comment thread.

The server uses these flags:

| Agent | Edit | Ask |
| --- | --- | --- |
| Cursor | `-p --trust --force <prompt> --output-format text` | `-p --trust --mode ask <prompt> --output-format text` |
| Claude | `-p <prompt> --output-format text --permission-mode acceptEdits` | `-p <prompt> --output-format text` |

If the agent fails, the server takes the comment back (it is no longer sent) and shows the reason on the comment as `applyError`. Typical reasons are "not signed in", a timeout (10 minutes), an agent that made no file changes, or a cherry-pick conflict. Fix the cause and send the comment again.

## The "Auto Apply Changes" checkbox

The checkbox does not turn the feature on. Any comment you send with the sparkle is applied. The checkbox controls one thing only: whether a comment is sent **by itself** a few seconds after you write it.

When the checkbox is on, a new comment shows a countdown. You can pause it, send it now, or take it back. The delay is `autoApplyDelaySeconds` (0 to 300) in `config.json`.

## "My own agent (MCP)"

With this choice, the server does nothing to a sent comment. Your own agent session does the work.

1. Run `branch-review init` once for the repo.
2. Open the repo in Cursor or Claude Code. Approve the `branch-review` MCP server when asked.
3. Start the loop:
   - Claude Code: run the slash command `/apply-branch-review`.
   - Cursor: ask the agent to "apply branch review comments". The rule in `.cursor/rules/branch-review.mdc` tells it to keep polling.
4. Click the sparkle in the UI. The agent picks up the comment, edits your working tree, and resolves it.

Use this choice when you want to see the edits as they happen, or when no agent CLI is available.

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
| Comment is sent and nothing happens | Check **Apply with**. If it says "My own agent", your agent loop must be running. |
| Two agents change the same comment | A CLI choice and your own MCP loop are both active. Pick "My own agent" when you run your own loop, or stop the loop when you pick a CLI. |
| Cherry-pick conflict | The review branch moved. The cherry-pick is aborted and the comment returns with the reason. Send it again. |
| `403` in the browser console | You opened the UI from a non-loopback host. Use `http://localhost:8787`. |
