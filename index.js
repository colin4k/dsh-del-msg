/**
 * dsh-del-msg — Host half.
 *
 * Registers the `/del-msg <startSeq>:<endSeq>` session command. Deleting a
 * conversation range means appending one empty `user/message` that carries a
 * `surfaceOp: replace` over the selected surface range: the range leaves the
 * model-visible history while the session log stays append-only.
 *
 * The command never rewrites or truncates the log. It appends exactly one
 * event, and the session surface performs every validation (contiguous seq,
 * protected system head, tool pairing, source attribution). A rejected range
 * leaves the session untouched.
 */

/** Bundle name shown in the plugin list. */
export const name = 'dsh-del-msg'

/** Host services required by this plugin. */
export const inject = ['commands']

const COMMAND_NAME = 'del-msg'

/**
 * Format a command failure.
 * @param message - user-facing reason.
 * @returns a failed command result.
 */
function fail(message) {
  return { kind: 'error', text: `del-msg: ${message}` }
}

/**
 * Read the current model-visible surface node order.
 * @param session - the session the command runs against.
 * @returns ordered surface seqs, or undefined when the session exposes no surface.
 */
function surfaceNodes(session) {
  const nodes = session?.surface?.nodes
  return Array.isArray(nodes) ? nodes : undefined
}

/**
 * Parse `<startSeq>:<endSeq>`.
 * @param raw - command arguments without the leading slash command name.
 * @returns the parsed pair, or undefined when the input is malformed.
 */
function parseRange(raw) {
  const match = /^(\d+)\s*[:\-]\s*(\d+)$/.exec(String(raw ?? '').trim())
  if (match === null) return undefined
  return { start: Number(match[1]), end: Number(match[2]) }
}

/**
 * Describe a surface range for the success message.
 * @param start - first shadowed seq.
 * @param end - last shadowed seq.
 * @param count - number of shadowed surface nodes.
 * @returns human-readable summary.
 */
function describeRange(start, end, count) {
  return `已删除 ${count} 个可见节点（seq ${start}–${end}），模型上下文已同步清除。`
}

/**
 * Execute one `/del-msg` invocation.
 * @param invocation - command invocation supplied by the command runtime.
 * @returns a command result.
 */
function executeDelete(invocation) {
  const session = invocation?.agent?.session
  const nodes = surfaceNodes(session)
  if (nodes === undefined || session === undefined) {
    return fail('当前会话没有可用的 surface，无法删除。')
  }

  const range = parseRange(invocation.rawInput)
  if (range === undefined) {
    return fail('用法：/del-msg <startSeq>:<endSeq>（seq 可在「删除消息」视图中查看）。')
  }

  const { start, end } = range
  const startIdx = nodes.indexOf(start)
  if (startIdx < 0) return fail(`起点 seq ${start} 不在当前可见面中。`)
  const endIdx = nodes.indexOf(end)
  if (endIdx < 0) return fail(`终点 seq ${end} 不在当前可见面中。`)
  if (startIdx > endIdx) return fail('起点必须早于终点。')
  if (startIdx === 0) return fail('不能删除包含系统提示词的首个节点。')

  const shadowed = nodes.slice(startIdx, endIdx + 1)
  if (shadowed.length === 0) return fail('区间为空。')

  try {
    const event = session.append(
      'user/message',
      { role: 'user', content: [], source: { kind: 'user' } },
      {
        surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
        sourceEventSeqs: [...shadowed],
      },
    )
    return {
      kind: 'success',
      text: describeRange(start, end, shadowed.length),
      sourceEventSeq: event.seq,
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return fail(`删除失败：${reason}`)
  }
}

/**
 * Register the session command.
 * @param ctx - plugin context.
 */
export function apply(ctx) {
  ctx.effect(() => ctx.commands.register({
    name: COMMAND_NAME,
    description: '删除一段对话并从模型可见上下文中清除（表面替换，日志保持只追加）',
    input: { hint: '<startSeq>:<endSeq>' },
    handler: invocation => executeDelete(invocation),
  }), 'dsh-del-msg: command')
}
