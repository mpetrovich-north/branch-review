# branch-review

Local GitHub-style UI to review commits on a branch one at a time and leave comments on a commit, a file, a diff line, or a contiguous line range. Comments are stored as JSON under `.branch-review/` in the target repository.

Comments can be applied by an agent. Pick **Cursor** or **Claude** and the server runs that CLI for you. See [Set up an agent](#set-up-an-agent) and [docs/AUTO_APPLY.md](docs/AUTO_APPLY.md).

<img width="1624" height="1061" alt="Screenshot 2026-09-18 at 12 40 47" src="https://github.com/user-attachments/assets/72bcc9a5-011e-4a52-83a9-6f155a88a0ec" />

## Quick start

```bash
cd branch-review
npm install
npm run build
npm start
```

Open http://localhost:8787 and pick a **Repo** in the sidebar.

By default the app scans the **current directory** for git repos (the directory
itself, and its immediate child folders). Pass a path to scan somewhere else:

```bash
npx branch-review /path/to/projects
# or a single repo
npx branch-review /path/to/your/repo
```

You can also choose **Other...** in the Repo list. That choice is
remembered for later visits unless you start with a path argument.

Dev (Vite UI on :5173, API on :8787):

```bash
npm run dev
```

## Flow

1. Choose **Repo**, **review branch**, and **base branch** in the UI. Branch choices are saved to that repo’s `.branch-review/config.json`. The app does not check out the review branch.
2. Review commits on the review branch that are not on the base branch.
3. Comment on a commit, a file, a diff line, or a contiguous range of lines (click and drag).
4. Comments are written to `.branch-review/comments/<branch-slug>.json` for the **review** branch.
5. Send comments to an agent with the sparkle, one at a time or a whole commit or branch at once. See [Handing comments to an agent](#handing-comments-to-an-agent).
6. Resolve a comment in the UI when it is done (keeps it on disk, collapsed). Hard-delete only for mistakes. Agents mark comments resolved after apply.

In the file sidebar, click a file to go to the top of its diff. Click the comment count on a file to go to its first open comment instead.

## Set up an agent

You can review without any agent. To have an agent apply comments, do this once per machine and repo:

```bash
npm link   # once, inside this checkout, so `branch-review` is on your PATH
branch-review doctor /path/to/your/repo   # what is installed, signed in, and recommended
```

Without `npm link`, run `node /absolute/path/to/branch-review/bin/branch-review.js doctor` instead.

Then choose the agent next to **Auto apply comments with** in the sidebar:

| Agent | Who runs the agent | Needs |
| --- | --- | --- |
| Cursor | The server runs `cursor-agent` in an isolated worktree | Cursor CLI, signed in (`agent login`) |
| Claude | The server runs `claude -p` in an isolated worktree | Claude Code CLI, signed in (`claude`) |

If you choose nothing, the app uses the first agent that is ready. The full guide, the flags, the checkbox, a custom command hook, and troubleshooting are in [docs/AUTO_APPLY.md](docs/AUTO_APPLY.md).

## Handing comments to an agent

Send comments with the sparkle, at whichever scope suits you:

| Where | Sends |
| --- | --- |
| On a comment | That one comment |
| Commit header | Every unsent comment on that commit |
| Sidebar, under the branch | Every unsent comment on the review branch |

The bulk actions show a count and disappear once there is nothing left to send.

The server applies each sent comment. A fix is committed with `git commit --fixup=<reviewed SHA>` and cherry-picked onto the review branch. A question gets an agent reply in the thread. The sparkle and auto-apply only add commits.

**Apply comments** adds fixups for code changes. To guide cleanup, leave a **commit comment on the fixup**, such as “Split this commit and fold its pieces into the appropriate parents” or “Fold this into `abc1234`.” Use a file or line comment for code edits. Auto-apply leaves regroup instructions open.

**Clean up commits** runs `git rebase -i --autosquash` in a scratch worktree and applies saved commit messages. It also handles older `fix(review):` commits. Cleanup calls the agent only for regroup instructions or Git conflicts. The server checks that the final tree matches the original and saves the old tip under `refs/branch-review/backup/` before it moves the review branch.

The server only accepts requests from `localhost`. You cannot open the UI from another machine.

## On-disk layout

```text
.branch-review/
  .gitignore                 # ignores review data; no root .gitignore change
  config.json
  layers.json                # optional, rules for the Layer view
  comments/<branch-slug>.json
```

Writes land through a temp file and a rename, guarded by a short-lived
`<branch-slug>.json.lock`, because the web app and the MCP server both write
here. Both are transient and covered by the directory's `.gitignore`.

Branch slug: `/` in the branch name becomes `--` (e.g. `feat/foo` → `feat--foo`).

See [docs/SCHEMA.md](docs/SCHEMA.md).

## Layer view

The file sidebar can group files by layer. Without a config it shows Infrastructure, Docs, then one section per top-level directory. To define your own layers, add `.branch-review/layers.json` in the reviewed repo:

```json
{
  "layers": [
    { "name": "Infrastructure", "match": ["**/*.tf", "**/terraform/**"] },
    { "name": "Backend", "match": ["services/*/lambdas/**"] }
  ]
}
```

Layers are ordered and the first matching glob wins. Globs support `**`, `*`, `?` and `{a,b}`. Generated files always go to a `Generated` section at the end, and files no layer matches go to `Other`. Test files keep their layer and get a `Tests` tag. A missing or invalid file falls back to the default layers (invalid files log a console warning). See [docs/layers.north.example.json](docs/layers.north.example.json) for a full North preset.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | API on `:8787` + Vite UI on `:5173` |
| `npm run build` | Build the UI into `dist/` |
| `npm start` | Serve API + built UI |
| `npm run mcp` | MCP server on stdio for the current directory |
| `branch-review doctor [repo]` | Check node, git, agent CLIs, sign-in, and repo wiring |
| `branch-review init [repo]` | Write the Cursor and Claude MCP config and agent instructions |
| `npm test` | Unit tests plus an end-to-end pass over stdio |

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | API/UI port (default `8787`) |
| `BRANCH_REVIEW_CWD` | Caller cwd used when no path argument is given (set by the `branch-review` bin) |
| `BRANCH_REVIEW_REPO` | Repo the MCP server acts on (set by the `branch-review-mcp` bin) |
| `BRANCH_REVIEW_APPLY_CMD` | Run this shell command instead of the Cursor or Claude CLI. The prompt arrives on stdin. See [docs/AUTO_APPLY.md](docs/AUTO_APPLY.md#custom-agent-command) |

## Requirements

- Node 22+
- `git` on `PATH`
- For hands-off apply: the Cursor Agent CLI or Claude Code CLI, signed in
