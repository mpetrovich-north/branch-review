---
description: Apply the code review comments sent from the branch-review UI
---

Work through the review comments the reviewer sends from the branch-review UI.
Use the `branch-review` MCP server. Never edit anything under `.branch-review/`
by hand.

Start with `get_review_status` to see the branch under review and the counts of
open, sent, and resolved comments.

## The loop

1. Call `watch_comments`. It waits until the reviewer sends a comment, then
   returns it. Pass the `nextCursor` from the reply to every later call.
2. For each comment returned:
   - Call `get_comment` with its id to see the diff around the lines it covers.
   - Make the change.
   - Call `resolve_comment` with its id. That takes it out of the queue and
     collapses the thread for the reviewer.
3. If the reply says more are waiting, call `watch_comments` again with the new
   cursor before doing anything else.
4. An empty reply means nothing new arrived before the timeout. It does not mean
   the review is over. Call `watch_comments` again. Stop when the reviewer says
   so.

## Rules

- Do only what a comment asks. Do not fix things nobody commented on.
- Resolve a comment only after the change is made. If you cannot do what it
  asks, say so and leave it unresolved.
- A comment can point at a commit that was rebased away. `get_comment` says so
  when that happens. The comment body still tells you what was wanted.
- A comment the reviewer has not sent is still being written. Leave it alone.
