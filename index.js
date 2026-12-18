/**
 * dsh-cua-assist — CUA / See-Now 辅助插件（合并版）。
 *
 * 合并自 dsh-cua-fastpath 与 dsh-cua-metrics：
 *   1) /cua 本地快路径：不经模型、不截图，直接经 cua_run_code 执行确定性操作
 *      open / windows / scroll / type / key（坐标用相对千分比 relative:true）。
 *   2) CUA 耗时统计（仅内存、按会话）：cua/operation-submit → prepare → finished，
 *      以及 tools/execute 包住的 cua_run_code / see_now / cua 调用总耗时。
 *      暴露 cua_metrics 模型工具与 /cua-metrics 人类命令。
 */

export const name = 'dsh-cua-assist'
export const inject = ['commands', 'tools']

// 操作协议（⚠️ 仅描述，未强制执行）：优先内置自动命令；单次鼠标/键盘操作最多等 3–5s，
// 读屏（getState）最多等 60s；无响应重试同一操作一次，仍无响应则放弃该单次操作。
// 2026-12-18 实测（0.3.0-rc.4）：click 1442–4910ms、typeText 194–550ms、pressKey 187–293ms、
// getState 2041–56729ms —— 按实测把描述阈值定为 鼠标/键盘 3–5s、读屏 60s；仍不实现（仅描述）。
export const OP_WAIT_MS = 5000
export const OP_WAIT_MIN_MS = 3000
export const OP_WAIT_MAX_MS = 5000
export const OP_SCREEN_READ_WAIT_MS = 60000
export const OP_RETRIES = 1
export const operationPolicy = {
  prefer: 'builtin-auto-commands',
  agentAutomation: 'builtin-cua-commands-first',
  humanCommand: '/cua',
  uiSimulation: 'fallback-only-when-builtin-command-fails',
  singleOperationWaitsMs: [3000, 5000],
  screenReadWaitMs: OP_SCREEN_READ_WAIT_MS,
  defaultWaitMs: OP_WAIT_MS,
  retries: OP_RETRIES,
  onNoResponse: 'abandon-single-operation',
  singleOperation: 'one mouse, keyboard or screen-view action',
  // ⚠️ 仅描述：插件未实现上述阈值（实测 鼠标/键盘 0.19–4.9s、读屏 2–57s）
  enforcement: 'description-only',
}

const USAGE = [
  '用法（人工命令；agent 自动化请直接用内置 cua_run_code 的 cua.* 命令）：',
  '  /cua open <app>',
  '  /cua windows <app>',
  '  /cua scroll <app> up|down [N]       (N 1..10，默认 3)',
  '  /cua type <app> <text>',
  '  /cua key <app> <combo>              (如 ctrl+c)',
  '  /cua help',
  '操作协议（仅描述，未强制执行）：优先内置自动命令；等待上限：鼠标/键盘 3–5s，读屏（getState）60s；无响应重试一次，仍无响应则放弃。插件未实现该阈值。',
  '不要把 /cua 放进 agent 自动化步骤（在 cua_run_code 运行中敲它也会 PTC 并发冲突，请由人手动输入）。',
  'app 可用双引号，如 /cua windows "Visual Studio Code"',
].join('\n')

const MODIFIERS = new Set(['command', 'control', 'ctrl', 'option', 'alt', 'shift', 'win', 'fn'])

let programSeq = 0

function tokenize(raw) {
  const out = []
  let i = 0
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++
    if (i >= raw.length) break
    let value = ''
    if (raw[i] === '"') {
      i++
      while (i < raw.length && raw[i] !== '"') value += raw[i++]
      i++
    } else {
      while (i < raw.length && !/\s/.test(raw[i])) value += raw[i++]
    }
    out.push({ value, end: i })
  }
  return out
}

function appPrelude(app) {
  const n = JSON.stringify(app)
  return [
    `const __appName = ${n};`,
    `const __apps = await cua.listApps();`,
    `const __appInfo = __apps.find((x) => (x.displayName || '').toLowerCase() === __appName.toLowerCase() || (x.id || '').toLowerCase() === __appName.toLowerCase());`,
    `if (!__appInfo) throw new Error('找不到应用: ' + __appName);`,
    `const __app = await cua.getApp(__appInfo.id);`,
    `const __wins = await __app.getWindows();`,
    `const __winInfo = __wins.find((w) => w.isOnScreen) || __wins[0];`,
    `if (!__winInfo) throw new Error('应用没有窗口: ' + __appName);`,
    `const __win = await __app.getWindow(__winInfo.windowId);`,
  ].join('\n')
}

function openCode(app) {
  const n = JSON.stringify(app)
  return [
    `const __appName = ${n};`,
    `const __found = await cua.findApps(__appName);`,
    `const __hit = __found.find((x) => (x.displayName || '').toLowerCase() === __appName.toLowerCase()) || __found[0];`,
    `if (!__hit) throw new Error('找不到应用: ' + __appName);`,
    `const __app = await cua.getApp(__hit.id);`,
    `const __r = await __app.launch();`,
    `inspect('dispatched=' + __r.dispatched + ' | app=' + (__hit.displayName || ''));`,
  ].join('\n')
}

function windowsCode(app) {
  return [
    appPrelude(app),
    `inspect(JSON.stringify(__wins.map((w) => ({ windowId: w.windowId, title: w.title, isOnScreen: w.isOnScreen, bounds: w.bounds }))));`,
  ].join('\n')
}

function scrollCode(app, dir, n) {
  // 指南：deltaLinesY 正数表示显示上方内容（向上滚）；所以向下滚用负数。
  const dy = (dir === 'down' ? -1 : 1) * n
  return [
    appPrelude(app),
    `try { await __win.getAccessibilityTree(); } catch {}`,
    `const __r = await __win.scroll({ x: 500, y: 500, deltaLinesX: 0, deltaLinesY: ${dy}, relative: true });`,
    `inspect('dispatched=' + __r.dispatched + ' | window=' + (__winInfo.title || ''));`,
  ].join('\n')
}

function typeCode(app, text) {
  return [
    appPrelude(app),
    `const __r = await __win.typeText(${JSON.stringify(text)});`,
    `inspect('dispatched=' + __r.dispatched + ' | window=' + (__winInfo.title || ''));`,
  ].join('\n')
}

function keyCode(app, key, modifiers) {
  return [
    appPrelude(app),
    `const __r = await __win.pressKey(${JSON.stringify(key)}, ${JSON.stringify(modifiers)});`,
    `inspect('dispatched=' + __r.dispatched + ' | window=' + (__winInfo.title || ''));`,
  ].join('\n')
}

function textOfResult(r) {
  if (!r) return ''
  if (r.error && typeof r.error.message === 'string') return r.error.message
  if (Array.isArray(r.content)) {
    return r.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
  }
  return ''
}

async function runProgram(ctx, agent, signal, code, description) {
  const id = 'cua-fastpath-' + (++programSeq)
  const batch = await ctx.tools.execute({
    calls: [{
      type: 'tool-call',
      id,
      name: 'cua_run_code',
      arguments: JSON.stringify({ code, description }),
    }],
    agent,
    signal,
  })
  const first = batch && Array.isArray(batch.results) ? batch.results[0] : undefined
  if (!first) throw new Error('cua_run_code 没有返回结果')
  const r = first.result
  if (r && r.isError) throw new Error(textOfResult(r) || 'cua_run_code 执行失败')
  if (r && r.value && Array.isArray(r.value.logs) && r.value.logs.length) {
    return r.value.logs.join('\n')
  }
  return textOfResult(r) || '已完成'
}

async function handle(ctx, invocation) {
  const raw = String(invocation.rawInput == null ? '' : invocation.rawInput).trim()
  if (!raw || raw.toLowerCase() === 'help' || raw === '?') {
    return { kind: 'success', text: USAGE }
  }
  const toks = tokenize(raw)
  const cmd = toks[0].value.toLowerCase()

  const needApp = () => {
    if (toks.length < 2 || !toks[1].value) return null
    return toks[1].value
  }

  try {
    switch (cmd) {
      case 'open': {
        const app = needApp()
        if (!app) return { kind: 'error', text: '用法：/cua open <app>' }
        const out = await runProgram(ctx, invocation.agent, invocation.signal, openCode(app), 'cua-fastpath: open ' + app)
        return { kind: 'success', text: out }
      }
      case 'windows': {
        const app = needApp()
        if (!app) return { kind: 'error', text: '用法：/cua windows <app>' }
        const out = await runProgram(ctx, invocation.agent, invocation.signal, windowsCode(app), 'cua-fastpath: windows ' + app)
        return { kind: 'success', text: out }
      }
      case 'scroll': {
        const app = needApp()
        if (!app || toks.length < 3) return { kind: 'error', text: '用法：/cua scroll <app> up|down [N]' }
        const dir = toks[2].value.toLowerCase()
        if (dir !== 'up' && dir !== 'down') return { kind: 'error', text: '方向必须是 up 或 down' }
        let n = toks[3] ? Number.parseInt(toks[3].value, 10) : 3
        if (!Number.isFinite(n) || n < 1 || n > 10) return { kind: 'error', text: 'N 必须是 1..10 的整数' }
        const out = await runProgram(ctx, invocation.agent, invocation.signal, scrollCode(app, dir, n), 'cua-fastpath: scroll ' + dir + ' ' + app)
        return { kind: 'success', text: 'scroll ' + dir + ' ×' + n + ' → ' + app + '\n' + out }
      }
      case 'type': {
        const app = needApp()
        if (!app || toks.length < 3) return { kind: 'error', text: '用法：/cua type <app> <text>' }
        let text = raw.slice(toks[1].end).trim()
        if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1)
        if (!text) return { kind: 'error', text: 'text 不能为空' }
        const out = await runProgram(ctx, invocation.agent, invocation.signal, typeCode(app, text), 'cua-fastpath: type ' + app)
        return { kind: 'success', text: 'type → ' + app + '\n' + out }
      }
      case 'key': {
        const app = needApp()
        if (!app || toks.length < 3) return { kind: 'error', text: '用法：/cua key <app> <combo>' }
        const combo = toks[2].value
        const parts = combo.split('+').filter((x) => x.length > 0)
        if (!parts.length) return { kind: 'error', text: '无效的组合键' }
        const keyName = parts[parts.length - 1]
        const modifiers = parts.slice(0, -1).map((m) => m.toLowerCase())
        for (const m of modifiers) {
          if (!MODIFIERS.has(m)) return { kind: 'error', text: '不支持的修饰键: ' + m }
        }
        const out = await runProgram(ctx, invocation.agent, invocation.signal, keyCode(app, keyName, modifiers), 'cua-fastpath: key ' + combo + ' ' + app)
        return { kind: 'success', text: 'key ' + combo + ' → ' + app + '\n' + out }
      }
      default:
        return { kind: 'error', text: '未知子命令: ' + cmd + '\n' + USAGE }
    }
  } catch (error) {
    const msg = error && error.message ? error.message : String(error)
    const hint = /persistent PTC does not accept concurrent runs/i.test(msg)
      ? '\n提示：/cua 是人工命令；在 cua_run_code 正在运行（例如由它模拟键盘输入 /cua）时会与持久 PTC 状态并发冲突。agent 自动化请直接用内置 cua_run_code 的 cua.* 命令，或由人手打完等本次调用结束。'
      : ''
    return { kind: 'error', text: 'cua fastpath 失败: ' + msg + hint }
  }
}

// ───────────── metrics helpers ─────────────

const TRACKED_TOOLS = new Set(['cua_run_code', 'see_now', 'cua'])
const MAX_SAMPLES = 4000
const MAX_PENDING = 256

function toMs(v) {
  return Math.round(v * 10) / 10
}

function newState() {
  return {
    startedAt: Date.now(),
    ops: 0,
    failures: 0,
    methods: {},
    pending: [], // 已提交、还未 prepare
    submitToPrepare: [],
    submitToFinish: [],
    tools: {}, // name -> { count, failures, totalMs, maxMs }
  }
}

function pushSample(arr, v) {
  arr.push(v)
  if (arr.length > MAX_SAMPLES) arr.splice(0, arr.length - MAX_SAMPLES)
}

function percentiles(samples) {
  if (!samples || samples.length === 0) return null
  const s = [...samples].sort((a, b) => a - b)
  const at = (p) => s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]
  let total = 0
  for (const v of s) total += v
  return {
    n: s.length,
    min: toMs(s[0]),
    p50: toMs(at(0.5)),
    p95: toMs(at(0.95)),
    max: toMs(s[s.length - 1]),
    mean: toMs(total / s.length),
  }
}

function summarizeTools(tools) {
  const out = {}
  for (const [n, t] of Object.entries(tools)) {
    out[n] = {
      count: t.count,
      failures: t.failures,
      meanMs: t.count ? toMs(t.totalMs / t.count) : 0,
      maxMs: toMs(t.maxMs),
    }
  }
  return out
}

function summarize(state) {
  return {
    startedAt: new Date(state.startedAt).toISOString(),
    ops: state.ops,
    failures: state.failures,
    pending: state.pending.length,
    methods: { ...state.methods },
    submitToPrepareMs: percentiles(state.submitToPrepare),
    submitToFinishMs: percentiles(state.submitToFinish),
    tools: summarizeTools(state.tools),
  }
}

function mergeStates(states) {
  const merged = newState()
  merged.startedAt = Math.min(...states.map((s) => s.startedAt))
  for (const s of states) {
    merged.ops += s.ops
    merged.failures += s.failures
    merged.pending.push(...s.pending)
    merged.submitToPrepare.push(...s.submitToPrepare)
    merged.submitToFinish.push(...s.submitToFinish)
    for (const [k, v] of Object.entries(s.methods)) {
      merged.methods[k] = (merged.methods[k] || 0) + v
    }
    for (const [k, t] of Object.entries(s.tools)) {
      const m = merged.tools[k] || (merged.tools[k] = { count: 0, failures: 0, totalMs: 0, maxMs: 0 })
      m.count += t.count
      m.failures += t.failures
      m.totalMs += t.totalMs
      m.maxMs = Math.max(m.maxMs, t.maxMs)
    }
  }
  return merged
}

function formatSummary(x) {
  const lines = []
  lines.push('CUA 耗时统计')
  lines.push('  操作次数: ' + x.ops + '，失败: ' + x.failures + '，等待 prepare: ' + x.pending)
  const methods = Object.entries(x.methods || {})
  if (methods.length) {
    lines.push('  方法: ' + methods.map(([k, v]) => k + ' x' + v).join(', '))
  }
  const sp = x.submitToPrepareMs
  const sf = x.submitToFinishMs
  if (sp) {
    lines.push('  submit→prepare (ms): n=' + sp.n + ' p50=' + sp.p50 + ' p95=' + sp.p95 + ' max=' + sp.max)
  } else {
    lines.push('  submit→prepare: (暂无样本)')
  }
  if (sf) {
    lines.push('  submit→finish  (ms): n=' + sf.n + ' p50=' + sf.p50 + ' p95=' + sf.p95 + ' max=' + sf.max)
  } else {
    lines.push('  submit→finish: (暂无样本)')
  }
  const tools = Object.entries(x.tools || {})
  if (tools.length) {
    for (const [n, t] of tools) {
      lines.push('  工具 ' + n + ': ' + t.count + ' 次，平均 ' + t.meanMs + ' ms，最大 ' + t.maxMs + ' ms，失败 ' + t.failures)
    }
  } else {
    lines.push('  工具: (暂无样本)')
  }
  return lines.join('\n')
}

export function apply(ctx) {
  // ───────── fast path: /cua ─────────
  ctx.effect(() => ctx.commands.register({
    name: 'cua',
    description: '人工快路径（/cua …）：不经过模型执行确定性电脑操作（/cua help）。agent 自动化请优先用内置 cua_run_code 的 cua.* 命令。',
    input: { hint: 'help | open <app> | windows <app> | scroll <app> up|down [N] | type <app> <text> | key <app> <combo>' },
    handler: (invocation) => handle(ctx, invocation),
  }), 'dsh-cua-assist.cua.command')

  // ───────── metrics: /cua-metrics + cua_metrics ─────────

  const sessions = new Map()

  const stateOf = (sessionId) => {
    let s = sessions.get(sessionId)
    if (!s) {
      s = newState()
      sessions.set(sessionId, s)
    }
    return s
  }

  const recordTool = (exec, ms, failed) => {
    try {
      const id = exec && exec.agent && exec.agent.id
      if (!id) return
      const s = stateOf(id)
      const t = s.tools[exec.name] || (s.tools[exec.name] = { count: 0, failures: 0, totalMs: 0, maxMs: 0 })
      t.count += 1
      if (failed) t.failures += 1
      t.totalMs += ms
      t.maxMs = Math.max(t.maxMs, ms)
    } catch {
      /* 测量绝不能干扰工具调用 */
    }
  }

  // 1) 工具调用总耗时（cua_run_code / see_now / cua）
  ctx.on('tools/execute', async (exec, next) => {
    if (!exec || !exec.name || !TRACKED_TOOLS.has(exec.name)) return next()
    const started = performance.now()
    try {
      const result = await next()
      recordTool(exec, performance.now() - started, false)
      return result
    } catch (error) {
      recordTool(exec, performance.now() - started, true)
      throw error
    }
  })

  // 2) 原生操作提交
  ctx.on('cua/operation-submit', (event) => {
    try {
      const s = stateOf(event.sessionId)
      s.ops += 1
      s.methods[event.method] = (s.methods[event.method] || 0) + 1
      const rec = { method: event.method, at: performance.now(), prepared: false }
      s.pending.push(rec)
      if (s.pending.length > MAX_PENDING) s.pending.shift()
      if (event.finished && typeof event.finished.then === 'function') {
        event.finished.then(
          () => { pushSample(s.submitToFinish, performance.now() - rec.at) },
          () => {
            s.failures += 1
            pushSample(s.submitToFinish, performance.now() - rec.at)
          },
        )
      }
    } catch {
      /* ignore */
    }
  })

  // 3) 即将执行（prepare）
  ctx.on('cua/operation-prepare', (event) => {
    try {
      const s = sessions.get(event.sessionId)
      if (!s) return
      const idx = s.pending.findIndex((p) => p.method === event.method && !p.prepared)
      if (idx < 0) return
      const rec = s.pending[idx]
      rec.prepared = true
      pushSample(s.submitToPrepare, performance.now() - rec.at)
      s.pending.splice(idx, 1)
    } catch {
      /* ignore */
    }
  })

  // 4) 人类命令 /cua-metrics
  ctx.effect(() => ctx.commands.register({
    name: 'cua-metrics',
    description: '显示本会话的电脑操作（CUA）耗时统计',
    handler: (invocation) => {
      const s = sessions.get(invocation.agent.id)
      if (!s) return { kind: 'success', text: '本会话还没有 CUA 操作记录。' }
      return { kind: 'success', text: formatSummary(summarize(s)) }
    },
  }), 'dsh-cua-assist.metrics.command')

  // 5) 模型工具 cua_metrics
  ctx.tools.register({
    name: 'cua_metrics',
    description: 'Read the in-process computer-use (CUA) timing metrics: operation counts and latency percentiles for submit→prepare and submit→finish, plus cua_run_code / see_now tool call durations. Returns a summary object. Metrics are in memory only and reset when DSH restarts. For operations, prefer built-in cua_run_code cua.* commands; /cua is a human command.',
    parameters: {
      type: 'object',
      properties: {
        all: { type: 'boolean', description: 'Aggregate every session in this process instead of only the calling session.' },
        reset: { type: 'boolean', description: 'Clear the recorded samples for this session after the summary is built.' },
      },
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    execute: (args, exec) => {
      const a = args && typeof args === 'object' ? args : {}
      const id = exec && exec.agent && exec.agent.id
      let summary
      if (a.all) {
        const states = [...sessions.values()]
        summary = states.length ? summarize(mergeStates(states)) : null
      } else if (id) {
        const s = sessions.get(id)
        summary = s ? summarize(s) : null
      } else {
        summary = null
      }
      if (a.reset) {
        if (a.all) sessions.clear()
        else if (id) sessions.delete(id)
      }
      return {
        session: a.all ? 'all' : (id || null),
        ...(summary || { note: 'no CUA activity recorded yet' }),
      }
    },
    presentCall: () => ({ card: 'generic', title: 'CUA metrics', kind: 'read' }),
  })
}
