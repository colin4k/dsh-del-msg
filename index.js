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
 * Translate a raw surface-validation failure into a message a person can act on.
 * @param reason - raw error message from the session surface.
 * @returns a user-facing reason.
 */
function translateSurfaceError(reason) {
  if (/protected leading system message/i.test(reason)) {
    return '不能删除包含系统提示词的首个节点。'
  }
  if (/tool-pairing balance|tool-call|tool-result/i.test(reason)) {
    return '所选范围切断了工具调用的配对：tool-call 与 tool-result 必须一起保留或一起删除。'
  }
  if (/sourceEventSeqs|source attribution/i.test(reason)) {
    return '所选范围的来源事件记录不完整，请重新选择后重试。'
  }
  if (/contiguous/i.test(reason)) {
    return '所选范围必须是当前可见面中连续的一段。'
  }
  return reason
}

/**
 * Read one log event by seq through whichever accessor the session exposes.
 * @param session - the target session.
 * @param seq - event sequence number.
 * @returns the event, or undefined.
 */
function eventOf(session, seq) {
  if (typeof session?.eventAt === 'function') return session.eventAt(seq)
  if (typeof session?.log?.get === 'function') return session.log.get(seq)
  return undefined
}

/**
 * Recompute the tool-pairing balance of every cut in the visible surface.
 *
 * Mirrors the counter used by `@deepseek-ai/dsh-compaction`: an assistant
 * message opens one slot per `tool-call` block and a `tool/result` closes one,
 * so a cut is balanced when no call is still waiting for its result.
 *
 * @param session - the target session.
 * @param nodes - current surface seqs, in order.
 * @returns `cuts[i]` is the balance of the cut immediately before `nodes[i]`.
 */
function surfaceCuts(session, nodes) {
  const cuts = [true]
  let inflight = 0
  for (const seq of nodes) {
    const event = eventOf(session, seq)
    let delta = 0
    if (event && event.type === 'assistant/message') {
      const content = event.data && event.data.message && event.data.message.content
      if (Array.isArray(content)) {
        delta = content.filter(block => block && block.type === 'tool-call').length
      }
    } else if (event && event.type === 'tool/result') {
      delta = -1
    }
    inflight += delta
    cuts.push(inflight === 0)
  }
  return cuts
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

  // Refuse a range whose boundary splits a tool call from its result before the
  // surface rejects it, so the caller gets the reason without guessing.
  const cuts = surfaceCuts(session, nodes)
  if (cuts[startIdx] === false) {
    return fail(`起点 seq ${start} 落在一组未完成的工具调用中间，请改从该工具调用之前开始选。`)
  }
  if (cuts[endIdx + 1] === false) {
    return fail(`终点 seq ${end} 落在一组未完成的工具调用中间，请一直选到工具结果之后。`)
  }

  try {
    const event = session.append(
      'user/message',
      { role: 'user', content: [] },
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
    return fail(`删除失败：${translateSurfaceError(reason)}`)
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
