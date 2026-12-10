# Delete Messages (dsh-del-msg)

Delete any contiguous range of a conversation from the **model-visible context**, with a dedicated Conversation View for picking the range and checking the result.

## Why

DSH sessions are append-only logs. What a model reads on each request is a *surface* derived from that log. "Deleting" here does not rewrite the log — it **shadows a range off the surface**, so the durable history stays complete while the model stops seeing it.

This plugin is the safe entry point for that operation.

## Two ways to use it

### 1. The view (recommended)

Open the view switcher in a session and pick **Delete Messages**. The view lists every visible node with its `#seq`:

- click one row to set the start, another to set the end; the range in between is highlighted;
- click **Delete selection** and the plugin submits one surface replacement;
- the shadowed range then shows up as a `deleted N nodes` placeholder row.

**Illegal ranges are refused while you pick them:**

| Case | What the view does |
|---|---|
| The session head (system prompt, first row) | Rendered unselectable and greyed; clicking explains why |
| A boundary that splits a tool call from its result | Delete button disabled; a banner names the side and the tool still waiting |

### 2. The command

```text
/del-msg 42                     # delete a single node
/del-msg 42:57                  # delete the range from seq 42 to 57
/del-msg 42:57 keep going elsewhere…   # delete, then append a new visible message
```

The same pre-flight checks run here, with the reason reported in plain language.

## How it works

1. Validate the range: it must be contiguous in the current surface, must not include node 0 (the system prompt), and must not split a tool call from its result.
2. Append **one** empty `user/message` carrying `surfaceOp: { op: 'replace' }` and the full `sourceEventSeqs` of the shadowed nodes.
3. The surface applies the replacement atomically. Any failed validation rejects the whole append and leaves the session untouched.
4. Derived history (`session.deriveMessages()`) no longer contains the range. The empty message projects to nothing on the wire, so providers never see it.

## Limits and cost

- **Not a hard erase.** The original events stay in the log; a session forked from before the deletion still sees them. Hard erasure would mean rewriting persisted files, which this plugin deliberately avoids.
- **Cache cost.** The replacement invalidates the prompt cache from the first shadowed token onward; the next request re-pays that prefix.
- **Windowed replay.** The view folds only the event window the client has loaded, and says so when older history is missing. For ranges outside that window, use the command with explicit seqs.
- **Other views are unaffected.** The stock Chat view renders the append-origin transcript, so deleted turns remain visible there by design. The dedicated view is where you verify what the model actually reads.

## Install

```text
plugin_manager action=install_bundle target=/absolute/path/to/dsh-del-msg
```

Treat the bundle folder as durable: the profile references it by path.

## License

MIT
