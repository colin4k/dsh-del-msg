/**
 * dsh-del-msg — Client half.
 *
 * Adds a dedicated "Delete Messages" Conversation View. The view replays the
 * session's own event window through the same surface rules the Host applies
 * (append / replace), so what it lists is exactly the model-visible history.
 * Selecting a contiguous range submits `/del-msg <startSeq>:<endSeq>` through
 * the Client-callable command entry; the Host half appends the shielding event.
 */

window.__ModuleLoader__.load({
  id: 'dsh-del-msg',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useState } = React
    const h = React.createElement

    const TARGET = 'del-msg'
    const VIEW_LABEL = '删除消息'
    const EMPTY_SNAPSHOT = { nodes: [] }

    /** Plugin context, captured when the plugin applies. */
    let pluginCtx

    /** Event types that participate in the surface. */
    const SURFACE_TYPES = new Set([
      'system/message',
      'developer/message',
      'user/message',
      'assistant/message',
      'tool/result',
    ])

    const ROLE_LABEL = {
      'system/message': '系统',
      'developer/message': '开发',
      'user/message': '用户',
      'assistant/message': '助手',
      'tool/result': '工具',
    }

    /**
     * Flatten one message payload into a single preview line.
     * @param event - durable session event.
     * @returns short text preview.
     */
    function previewOf(event) {
      const data = event.data || {}
      const message = event.type === 'user/message' ? data : (data.message || data)
      const content = message && message.content
      if (typeof content === 'string') return content
      if (!Array.isArray(content)) return ''
      const parts = []
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        if (block.type === 'text' || block.type === 'reasoning') {
          if (typeof block.text === 'string' && block.text.length > 0) parts.push(block.text)
        } else if (block.type === 'tool-call') {
          parts.push('[' + (block.name || 'tool') + ']')
        } else if (block.type === 'image') {
          parts.push('[图片]')
        }
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 500)
    }

    /**
     * Replay the client event window through the canonical surface rules, then
     * derive the tool-pairing cut map the host uses to validate a deletion range.
     * @param entries - contiguous event-window entries, oldest first.
     * @returns visible node seqs, their events, tombstone sizes, per-cut balance
     * and the tool names still open at each cut.
     */
    function foldWindow(entries) {
      const nodes = []
      const events = new Map()
      const tombstones = new Map()
      for (const entry of entries) {
        if (!entry || entry.type !== 'event') continue
        const event = entry.event
        if (!event || typeof event.seq !== 'number') continue
        events.set(event.seq, event)
        if (!SURFACE_TYPES.has(event.type)) continue
        const op = event.surfaceOp
        if (op === undefined) continue
        if (op === 'append') {
          nodes.push(event.seq)
          continue
        }
        if (op && op.op === 'replace') {
          const startIdx = nodes.indexOf(op.startSeq)
          const endIdx = nodes.indexOf(op.endSeq)
          if (startIdx >= 0 && endIdx >= startIdx) {
            const removed = endIdx - startIdx + 1
            nodes.splice(startIdx, removed, event.seq)
            tombstones.set(event.seq, removed)
            continue
          }
        }
        nodes.push(event.seq)
      }
      // Mirror @deepseek-ai/dsh-compaction's surface counter: an assistant
      // message opens one slot per tool-call block, a tool/result closes one.
      const cuts = [true]
      const openAt = [[]]
      const open = []
      let inflight = 0
      for (const seq of nodes) {
        const event = events.get(seq)
        if (event && event.type === 'assistant/message') {
          const content = event.data && event.data.message && event.data.message.content
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block && block.type === 'tool-call') {
                open.push(typeof block.name === 'string' && block.name ? block.name : 'tool')
                inflight += 1
              }
            }
          }
        } else if (event && event.type === 'tool/result' && open.length > 0) {
          open.shift()
          inflight = Math.max(0, inflight - 1)
        }
        cuts.push(inflight === 0)
        openAt.push(open.slice())
      }
      return { nodes, events, tombstones, cuts, openAt }
    }

    const styles = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        minHeight: 0,
        fontSize: 13,
      },
      bar: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
        padding: '8px 12px',
        borderBottom: '1px solid rgba(128, 128, 128, 0.25)',
      },
      hint: { opacity: 0.65, fontSize: 12 },
      grow: { flex: '1 1 auto' },
      selection: { fontVariantNumeric: 'tabular-nums', opacity: 0.9 },
      button: {
        padding: '4px 10px',
        borderRadius: 6,
        border: '1px solid rgba(128, 128, 128, 0.4)',
        background: 'transparent',
        color: 'inherit',
        cursor: 'pointer',
      },
      buttonDisabled: { opacity: 0.45, cursor: 'not-allowed' },
      notice: { padding: '6px 12px', fontSize: 12, opacity: 0.85, wordBreak: 'break-word' },
      warning: {
        margin: '6px 12px',
        padding: '6px 10px',
        fontSize: 12,
        borderRadius: 6,
        color: '#ffbf47',
        border: '1px solid rgba(255, 191, 71, 0.45)',
        background: 'rgba(255, 191, 71, 0.12)',
        wordBreak: 'break-word',
      },
      list: { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '4px 8px 12px' },
      empty: { padding: 24, textAlign: 'center', opacity: 0.6 },
      rowBase: {
        display: 'flex',
        alignItems: 'baseline',
        gap: 8,
        padding: '5px 8px',
        borderRadius: 6,
        lineHeight: 1.5,
      },
      seq: { flex: '0 0 auto', minWidth: 44, opacity: 0.5, fontVariantNumeric: 'tabular-nums' },
      role: { flex: '0 0 auto', width: 40, opacity: 0.75 },
      text: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      tombstone: { opacity: 0.5, fontStyle: 'italic' },
    }

    /**
     * Render the Delete Messages view.
     * @param props - Conversation View props.
     */
    function DelMsgView(props) {
      const sessionId = props && props.sessionId
      const [entries, setEntries] = useState([])
      const [hasMore, setHasMore] = useState(false)
      const [startSeq, setStartSeq] = useState(null)
      const [endSeq, setEndSeq] = useState(null)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')

      const binding = useMemo(
        () => (pluginCtx && pluginCtx.sessions && sessionId !== undefined
          ? pluginCtx.sessions.binding(sessionId)
          : undefined),
        [sessionId],
      )

      useEffect(() => {
        if (!binding || !binding.eventSource) {
          setEntries([])
          setHasMore(false)
          return undefined
        }
        const sync = () => {
          const snapshot = binding.eventSource.getSnapshot()
          setEntries(snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : [])
          setHasMore(Boolean(snapshot && snapshot.hasMore))
        }
        sync()
        return binding.eventSource.subscribe(sync)
      }, [binding])

      const folded = useMemo(() => foldWindow(entries), [entries])

      const pick = useCallback(seq => {
        const nodes = folded.nodes
        const index = nodes.indexOf(seq)
        if (index < 0 || folded.tombstones.has(seq)) return
        if (index === 0) {
          setNotice('会话头不可删除，请从它之后的消息开始选')
          return
        }
        const startIndex = startSeq === null ? -1 : nodes.indexOf(startSeq)
        if (startIndex < 0) {
          setStartSeq(seq)
          setEndSeq(null)
          setNotice('')
          return
        }
        if (index === startIndex) {
          setStartSeq(null)
          setEndSeq(null)
          setNotice('')
          return
        }
        if (index < startIndex) {
          setStartSeq(seq)
          setEndSeq(null)
          setNotice('')
          return
        }
        setEndSeq(seq)
        setNotice('')
      }, [folded, startSeq])

      const clearSelection = useCallback(() => {
        setStartSeq(null)
        setEndSeq(null)
        setNotice('')
      }, [])

      const startIndex = startSeq === null ? -1 : folded.nodes.indexOf(startSeq)
      const endIndex = startIndex < 0
        ? -1
        : endSeq === null
          ? startIndex
          : folded.nodes.indexOf(endSeq)
      const rangeValid = startIndex >= 0 && endIndex >= startIndex
      // Pre-flight the same invariants the host enforces, so an illegal range is
      // refused here instead of surfacing as a failed command round-trip.
      const blockers = []
      if (rangeValid) {
        if (startIndex === 0) blockers.push('会话头不可删除')
        if (!folded.cuts[startIndex]) {
          blockers.push('起点落在一组工具调用的中间（' + (folded.openAt[startIndex] || []).join('、') + ' 还没返回结果）')
        }
        if (!folded.cuts[endIndex + 1]) {
          blockers.push('终点落在一组工具调用的中间（' + (folded.openAt[endIndex + 1] || []).join('、') + ' 还没返回结果）')
        }
      }
      const canDelete = rangeValid && blockers.length === 0 && !busy

      const runDelete = useCallback(async () => {
        if (startSeq === null || busy) return
        const from = startSeq
        const to = endSeq === null ? startSeq : endSeq
        setBusy(true)
        setNotice('')
        try {
          const result = await pluginCtx.remote.commands.execute(
            sessionId,
            '/del-msg ' + from + ':' + to,
            [],
          )
          const text = result && typeof result === 'object'
            ? (result.text || result.message || '')
            : String(result === undefined ? '' : result)
          setNotice(text || '已提交删除。')
          setStartSeq(null)
          setEndSeq(null)
        } catch (error) {
          setNotice('删除失败：' + (error && error.message ? error.message : String(error)))
        } finally {
          setBusy(false)
        }
      }, [startSeq, endSeq, busy, sessionId])

      const spanText = startSeq === null
        ? '未选择'
        : endSeq === null
          ? '起点 ' + startSeq
          : startSeq + ' → ' + endSeq

      const rows = folded.nodes.map((seq, index) => {
        const tomb = folded.tombstones.get(seq)
        if (tomb !== undefined) {
          return h('div', {
            key: seq,
            style: Object.assign({}, styles.rowBase, styles.tombstone),
          },
          h('span', { style: styles.seq }, '#' + seq),
          h('span', { style: styles.grow }, '已删除 ' + tomb + ' 个节点'),
          )
        }
        const event = folded.events.get(seq)
        if (!event) return null
        const selectable = index > 0
        const selected = rangeValid && index >= startIndex && index <= endIndex
        return h('div', {
          key: seq,
          onClick: selectable ? () => pick(seq) : undefined,
          title: selectable ? undefined : '会话头不可删除',
          style: Object.assign({}, styles.rowBase, {
            cursor: selectable ? 'pointer' : 'not-allowed',
            opacity: selectable ? 1 : 0.5,
            background: selected ? 'rgba(110, 150, 255, 0.18)' : 'transparent',
          }),
        },
        h('span', { style: styles.seq }, '#' + seq),
        h('span', { style: styles.role }, ROLE_LABEL[event.type] || event.type),
        h('span', { style: styles.text }, previewOf(event) || '—'),
        )
      })

      return h('div', { style: styles.root },
        h('div', { style: styles.bar },
          h('span', { style: styles.grow }, '选择一段连续对话后删除；删除只影响模型可见上下文。'),
          h('span', { style: styles.selection }, spanText),
          h('button', {
            style: Object.assign({}, styles.button, canDelete ? {} : styles.buttonDisabled),
            disabled: !canDelete,
            onClick: runDelete,
          }, busy ? '删除中…' : '删除所选'),
          h('button', { style: styles.button, onClick: clearSelection }, '取消'),
        ),
        blockers.length > 0
          ? h('div', { style: styles.warning }, '无法删除：' + blockers.join('；'))
          : null,
        notice ? h('div', { style: styles.notice }, notice) : null,
        hasMore
          ? h('div', { style: styles.notice }, '仅显示最近一段事件窗口，更早的历史未加载。')
          : null,
        h('div', { style: styles.list }, rows.length > 0 ? rows : h('div', { style: styles.empty }, '没有可显示的对话。')),
      )
    }

    /** Plugin definition. */
    return {
      inject: ['slots', 'sessions', 'uiConversation', 'remote.commands'],
      apply(ctx) {
        pluginCtx = ctx
        // A registered target is what makes the view selectable. The builder is
        // intentionally inert: this view derives everything from the event window.
        ctx.effect(() => ctx.uiConversation.views.register({
          target: TARGET,
          create: () => ({
            empty: EMPTY_SNAPSHOT,
            replace: () => EMPTY_SNAPSHOT,
            apply: () => EMPTY_SNAPSHOT,
          }),
        }), 'dsh-del-msg: view target')

        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: TARGET,
          order: 20,
          label: () => VIEW_LABEL,
          inject: sessionId => ({ sessionId }),
        }, DelMsgView))
      },
    }
  },
})
