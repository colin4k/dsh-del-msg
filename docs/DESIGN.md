# Design notes

## Problem

A DSH session is an append-only log. Removing a range of conversation has two
different meanings, and they are not the same operation:

| Layer | Meaning | Native support |
|---|---|---|
| Model-visible history | the range stops being sent to the provider | yes, via surface replacement |
| Durable log | the events disappear from the session file | no, and this plugin does not attempt it |
| Stock Chat rendering | the range disappears from the transcript | no, chat renders append-origin events |

This bundle targets the first layer, exposes it through its own Conversation
View, and documents the other two.

## Surface mechanics

Message-producing events (`system/message`, `developer/message`,
`user/message`, `assistant/message`, `tool/result`) must carry `surfaceOp`:

- `'append'` — becomes a new tail node.
- `{ op: 'replace', startSeq, endSeq }` — shadows the current surface range and
  the replacing event itself takes the range's place.

The fold is `state.nodes.splice(startIdx, endIdx - startIdx + 1, replacementSeq)`.

A replacement event must also carry `sourceEventSeqs`, which has to include
every shadowed surface node; otherwise the surface rejects the append.

### Why an empty `user/message`

`deriveEventMessage` returns `event.data` for `user/message` without an emptiness
check, so the shield node still occupies a surface position. The provider
serializer skips empty user/assistant messages, so nothing reaches the wire.
An empty `assistant/message` would also work (`content.length === 0` projects to
null), but it would occupy an assistant turn slot; an empty user prompt is the
smaller claim.

### Rules the Host enforces for us

The command does not re-implement the surface. It appends and lets the session
validate:

- `startSeq` / `endSeq` must be present in the current surface, and ordered.
- `startSeq` and `endSeq` must reference earlier events.
- `sourceEventSeqs` must be a duplicate-free array of earlier seqs that covers
  every shadowed node.
- Surface node 0 may only be rewritten by a `system/message` over exactly that
  node — the head guard.
- `tool/result` replacement may change only `content`, and only one node.

A rejected append throws before the event lands, so a failed deletion is a
no-op.

## Client view

The Client half registers a view target (`del-msg`) and a
`conversation.view` slot entry. The target registration makes the view
selectable; its builder is inert because the view does not consume assembler
output.

Instead the view subscribes to the session's binding event source and replays
the window itself:

```text
for each durable entry in the window, oldest first:
  remember the event by seq
  ignore non-surface types
  surfaceOp === 'append'      -> push seq
  surfaceOp.op === 'replace'  -> splice the range, push the replacement seq,
                                 record a tombstone with the removed count
```

This is the same transition the Host applies, over the window the client has
loaded. `hasMore` means the window does not start at seq 0; the view says so and
does not pretend the fold is global. If a range endpoint is missing (not loaded),
the view degrades to append instead of mis-splicing.

Selection is intentionally simple: click a start row, click an end row; the
range is inclusive and contiguous in surface order. Rows that are tombstones
cannot be selected.

Deletion asks the Host through the Client-callable command entry
(`ctx.remote.commands.execute(sessionId, '/del-msg a:b', [])`), which keeps the
operation auditable in the session log as a normal command invocation.

## Known trade-offs

- **Fork visibility.** A fork cut from an ancestor before the deletion replays
  the original events. The deletion is not a secret; it is a surface fact of one
  session lineage.
- **Cache invalidation.** Anything the replacement shadows sits in the prompt
  prefix, so the next request re-pays that prefix.
- **Windowed fidelity.** The client only folds the loaded window. A very early
  replacement whose range has scrolled out of the window will make the fold
  treat a later `replace` as unresolvable; the view keeps that node visible
  rather than guessing.
- **Multiple deletions.** Each deletion adds one empty node. Deleting across a
  previous tombstone is allowed as long as the range is contiguous on the
  surface; the tombstones simply collapse into the new one.
