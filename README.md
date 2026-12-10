# dsh-del-msg

A DeepSeek Harness (DSH) bundle that deletes a contiguous range of conversation
from the **model-visible context**, and gives you a dedicated Conversation View
to pick that range.

DSH sessions are append-only logs. Deleting here never rewrites or truncates
the log: the plugin appends one empty `user/message` that carries a
`surfaceOp: { op: 'replace' }` over the selected range. From that point on the
range is shadowed from the surface the model reads, while the durable log keeps
every original event.

## What you get

- **Delete Messages view** — a Conversation View that replays the session's own
  event window through the same surface rules the Host applies, lists exactly
  the visible nodes, and lets you select a contiguous range (click start, then
  click end). It pre-flights every rule the surface enforces — the protected
  system head and tool-call/tool-result balance — so an illegal range greys out
  the delete button and states the reason instead of failing after the fact.
- **`/del-msg <startSeq>:<endSeq>`** — the session command the view calls. It
  validates the range against the live surface, then appends the shielding
  event.

The command is also usable by hand. The seq numbers are shown in the view.

## Install

The bundle is installed into the running profile, not linked from this folder by
hand:

```text
plugin_manager action=install_bundle target=/absolute/path/to/dsh-del-msg
```

Then treat the bundle folder as durable: the profile references it by path.

## How deletion works

1. The selected range must exist in the current surface and must not include
   surface node 0 (the system prompt). Node 0 is rendered unselectable.
2. The range boundary must not split a tool call from its result. The command
   recomputes the surface cut map and refuses a start that lands inside an open
   call, or an end that leaves one open, naming which side is wrong.
3. The command appends one `user/message` with empty content, plus
   `surfaceOp` and the full `sourceEventSeqs` of the shadowed nodes.
4. The session surface applies the replacement atomically. If the range is not
   contiguous, is unbalanced around a tool call, or would rewrite the system
   head, the append is rejected and the session is left untouched — the two
   pre-flight checks above exist only to surface that reason earlier.
5. Derived history (`session.deriveMessages()`) no longer contains the range.
   The empty prompt projects to nothing on the wire, so providers never see it.

## Scope and limits

- **Not a hard erase.** The log keeps the original events. Forking or replaying
  the session from before the deletion still shows them. Hard erasure would mean
  rewriting persisted session files, which this plugin deliberately does not do.
- **Cache cost.** The replacement invalidates the prompt cache from the first
  shadowed token onward; the next request re-pays that prefix.
- **Windowed replay.** The view folds the event window the client has loaded
  (the most recent contiguous slice). When older history is not loaded, the view
  says so; ranges that fall outside the window cannot be selected there — use
  the command with explicit seqs instead.
- **UI-visible history.** The stock Chat view renders the append-origin
  transcript, so deleted turns remain visible there by design. The dedicated
  view is where you verify what the model actually sees.

## Layout

```text
index.js          Host half: /del-msg command
client.js         Client half: target registration + Delete Messages view
cordis.patch.yml  Bundle patch that inserts this plugin
locale/*.json     Plugin-panel metadata
docs/DESIGN.md    Design notes and validation chain
```

## License

MIT
