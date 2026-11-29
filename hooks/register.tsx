import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { AgentRow, Recording, Snapshot } from '../types'

const PLUGIN = 'status-band'
const HANDOFF_AT = 80
const TICK_MS = 30_000

const EMPTY: Snapshot = {
  isMainBusy: false,
  agents: [],
  skills: [],
  goal: null,
}

const snapshot = atom({ plugin: 'status-band', key: 'snapshot' } as const, EMPTY, { shape: 'snapshot-1' })
const recording = atom(
  { plugin: 'status-band', key: 'recording' } as const,
  { isOn: false, events: 0, redacted: 0 } as Recording,
  { shape: 'recording-1' },
)
const isHidden = atom({ plugin: 'status-band', key: 'isHidden' } as const, false)
const warnedAt80 = atom({ plugin: 'status-band', key: 'warnedAt80' } as const, false)
const now = atom({ plugin: 'status-band', key: 'now' } as const, 0)

const HANDOFF_BRIEF =
  'Write this as a handoff for a fresh context: the goal, what is done, ' +
  'what is in progress, decisions made, open questions, and the exact next steps ' +
  'with file paths. Drop exploration that led nowhere.'

// List input price per million tokens, for the cache-savings estimate only.
function inputPricePerMTok(model: string | undefined): number {
  const m = (model ?? '').toLowerCase()
  if (m.includes('haiku')) return 1
  if (m.includes('sonnet')) return 3
  return 5
}

export function shortModel(model: string | undefined): string {
  if (!model) return '—'
  return model
    .replace(/^claude-/, '')
    .replace(/-(\d+)-(\d+)(\b|$)/, '-$1.$2')
    .replace(/\[.*\]$/, '')
}

export function bar(percent: number, cells: number): string {
  const filled = Math.max(0, Math.min(cells, Math.round((percent / 100) * cells)))
  return '■'.repeat(filled) + '□'.repeat(cells - filled)
}

export function resetLabel(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const day = d.toLocaleDateString('en-US', { weekday: 'short' })
  const h = d.getHours()
  const hour = `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`
  return `↻${day} ${hour}`
}

function usd(n: number): string {
  return `$${n.toFixed(2)}`
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

export function cacheMinutesLeft(cache: Snapshot['cache'], at: number): number {
  if (!cache) return 0
  return Math.max(0, Math.ceil((cache.at + cache.ttlMs - at) / 60_000))
}

let log = ''
let isWarning = false

// Usage, context and agents: cheap reads, refreshed on events and on the tick.
async function refresh($: EngineInterface): Promise<void> {
  const [usage, list] = await Promise.all([
    $.session.usage().catch(() => undefined),
    $.agent.list().catch(() => []),
  ])
  const plan =
    usage?.rateLimits.find(r => r.kind === 'seven_day') ??
    usage?.rateLimits.find(r => r.kind === 'five_hour')
  const agents: AgentRow[] = list
    .filter(a => a.kind === 'local_agent')
    .map(a => ({
      id: a.id,
      type: a.type,
      model: a.model,
      description: a.description,
      isRunning: a.status === 'running' || a.status === 'pending' || a.status === 'waiting',
      costUsd: a.cost?.usd ?? 0,
    }))
  const percent = usage?.context.percent

  await update($, snapshot, s => ({
    ...s,
    plan: plan ? { kind: plan.kind, percent: plan.percentUsed, resetsAt: plan.resetsAt } : undefined,
    costUsd: usage?.cost?.usd,
    contextPercent: percent,
    agents,
  }))
  await update($, now, () => Date.now())

  if (percent !== undefined && percent >= HANDOFF_AT && !isWarning) {
    // Set before any await: refreshes from the tick and from events overlap.
    isWarning = true
    let wasWarned = false
    await update($, warnedAt80, w => {
      wasWarned = w
      return true
    })
    if (!wasWarned) {
      $.ui.toast(`Context at ${percent}% — use Handoff Now in the status band to compact with a handoff brief`)
    }
  }
  if (percent !== undefined && percent < HANDOFF_AT) {
    isWarning = false
    await update($, warnedAt80, () => false)
  }
}

async function record($: EngineInterface, line: string): Promise<void> {
  const rec = await read($, recording)
  if (!rec.isOn || !rec.path) return
  const clean = await $.session.redact(line)
  log += `${clean}\n`
  await $.fs.write(rec.path, log)
  await update($, recording, r => ({
    ...r,
    events: r.events + 1,
    redacted: r.redacted + (clean === line ? 0 : 1),
  }))
}

export const register: Register = on => {
  let costAtTurnStart: number | undefined
  let ticker: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'status-band',
      description: 'Show or hide the status band above the prompt',
    })
    ticker?.cancel()
    ticker = $.clock.every(TICK_MS, () => {
      refresh($).catch(() => {})
    })
    // A reload keeps the recording on: pick its log back up.
    const rec = await read($, recording)
    if (rec.isOn && rec.path) {
      log = await $.fs.read(rec.path).catch(() => '')
    }
    await refresh($).catch(() => {})

    return next(e)
  })

  on('session.end', ($, e, next) => {
    ticker?.cancel()
    ticker = undefined

    return next(e)
  })

  on('command.run', { command: 'status-band' }, async $ => {
    const hidden = await update($, isHidden, h => !h)

    return { text: hidden ? 'Status band hidden.' : 'Status band shown.' }
  })

  on('prompt.submit', async ($, e, next) => {
    costAtTurnStart = (await read($, snapshot)).costUsd
    await update($, snapshot, s => ({ ...s, isMainBusy: true }))
    await record($, `\n## ${new Date().toISOString()} prompt\n${e.text}`)

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const res = yield* next(e)
    const usage = res.usage
    if (!e.agentId) {
      await update($, snapshot, s => ({ ...s, mainModel: e.model }))
    }
    if (usage) {
      const read_ = usage.cache_read_input_tokens
      const total = usage.input_tokens + read_ + usage.cache_creation_input_tokens
      const hasLifetime = usage.ephemeral_1h_input_tokens !== undefined
      await update($, snapshot, s => {
        const ttlMs = hasLifetime
          ? (usage.ephemeral_1h_input_tokens ?? 0) > 0
            ? 3_600_000
            : 300_000
          : (s.cache?.ttlMs ?? 300_000)
        const saved = (read_ / 1_000_000) * inputPricePerMTok(e.model) * 0.9

        return {
          ...s,
          cache: {
            at: Date.now(),
            ttlMs,
            hitPercent: total > 0 ? Math.round((read_ / total) * 100) : 0,
            savedUsd: (s.cache?.savedUsd ?? 0) + saved,
          },
        }
      })
    }

    return res
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool === 'GetGoal') return next(e)
    if (e.tool === 'Skill') {
      const name = String((e as { skill?: unknown }).skill ?? '')
      if (name) {
        await update($, snapshot, s => ({
          ...s,
          skills: s.skills.includes(name) ? s.skills : [...s.skills, name],
        }))
      }
    }
    await record($, `- tool ${e.tool}`)

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const res = await next(e)
    await refresh($).catch(() => {})

    return res
  })

  on('turn.complete', async ($, e, next) => {
    const res = await next(e)
    await update($, snapshot, s => ({ ...s, isMainBusy: false }))
    await refresh($)
    const after = (await read($, snapshot)).costUsd
    if (after !== undefined && costAtTurnStart !== undefined) {
      await update($, snapshot, s => ({ ...s, costDeltaUsd: after - costAtTurnStart! }))
    }
    try {
      const goal = await $.tool.call({ tool: 'GetGoal' })
      if (goal.result) {
        const g = goal.result as { condition: string | null; lastReason?: string; paused?: boolean }
        await update($, snapshot, s => ({ ...s, goal: g }))
      }
    } catch {
      // No goal tool in this session: the row shows none.
    }
    await record($, `- turn end`)

    return res
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, isHidden))) {
      return next(e)
    }
    const s = await read($, snapshot)
    const rec = await read($, recording)
    const at = (await read($, now)) || Date.now()
    const { Box, Button, Text } = $.ui.resolve(e)

    const chip = (label: string, bg: string) => (
      <Text backgroundColor={bg} color="#101418" bold>
        {` ${label} `}
      </Text>
    )
    const sep = <Text dimColor> │ </Text>
    const spin = <Text color="#f0a040"> ⟳</Text>

    // PLAN
    const planRow = (
      <Box key="plan" flexDirection="row">
        {chip('◔ PLAN', '#6aa9ff')}
        {s.plan ? (
          <Text>
            {' '}
            <Text dimColor>{s.plan.kind === 'seven_day' ? 'week' : '5h'} </Text>
            <Text color="#f0b040">
              {bar(s.plan.percent, 7)} {Math.round(s.plan.percent)}%
            </Text>
            <Text dimColor>{resetLabel(s.plan.resetsAt)}</Text>
          </Text>
        ) : (
          <Text dimColor> no plan data</Text>
        )}
        {sep}
        <Text>
          session {s.costUsd !== undefined ? usd(s.costUsd) : '—'}
          <Text dimColor>
            {s.costDeltaUsd ? ` (+${usd(s.costDeltaUsd)})` : ''} est.
          </Text>
        </Text>
      </Box>
    )

    // HANDOFF
    const ctx = s.contextPercent
    const ctxColor = ctx === undefined ? undefined : ctx >= HANDOFF_AT ? '#ff6060' : ctx >= 60 ? '#f0b040' : '#40d080'
    const handoffRow = (
      <Box key="handoff" flexDirection="row">
        {chip('⇄ HANDOFF', '#b48cff')}
        <Text>
          {' '}
          <Text dimColor>ctx </Text>
          {ctx === undefined ? (
            <Text dimColor>—</Text>
          ) : (
            <Text color={ctxColor} bold>
              {bar(ctx, 7)} {ctx}%
            </Text>
          )}
          <Text dimColor> · asks at {HANDOFF_AT}% </Text>
        </Text>
        <Button
          key="handoff-now"
          label="Handoff Now"
          variant="primary"
          onPress={() => {
            $.ui.toast('Compacting with a handoff brief…')
            void $.session.compact({ instructions: HANDOFF_BRIEF }).then(() => update($, warnedAt80, () => false))
          }}
        />
      </Box>
    )

    // AGENTS
    const running = s.agents.filter(a => a.isRunning)
    const agentsRow = (
      <Box key="agents" flexDirection="row">
        {chip('◎ AGENTS', '#ff7ab6')}
        <Text>
          {' '}
          <Text dimColor>main </Text>
          <Text color="#f0a040" bold>
            {shortModel(s.mainModel)}
          </Text>
        </Text>
        {s.isMainBusy && spin}
        {running.slice(0, 2).map(a => (
          <Text key={a.id}>
            <Text dimColor> │ </Text>
            {a.type} <Text color="#6aa9ff">{shortModel(a.model)}</Text>{' '}
            <Text dimColor>"{truncate(a.description, 12)}"</Text>
            <Text color="#f0a040"> ⟳</Text>
          </Text>
        ))}
        {running.length > 2 && <Text dimColor> +{running.length - 2}</Text>}
        {sep}
        <Text dimColor>skills: {s.skills.length ? truncate(s.skills.join(', '), 30) : 'none'}</Text>
      </Box>
    )

    // GOAL
    const goal = s.goal
    const goalStatus = !goal?.condition
      ? 'no goal set · /goal to set one'
      : goal.paused
        ? 'paused'
        : goal.lastReason
          ? `not met: ${truncate(goal.lastReason, 40)}`
          : 'planning…'
    const goalRow = (
      <Box key="goal" flexDirection="row">
        {chip('◆ GOAL', '#ffd23f')}
        <Text>
          {' '}
          {goal?.condition ? <Text bold>{truncate(goal.condition, 28)} </Text> : null}
          <Text dimColor>{goalStatus}</Text>
        </Text>
      </Box>
    )

    // REC
    const recRow = (
      <Box key="rec" flexDirection="row">
        {chip(rec.isOn ? '● REC' : '○ REC', rec.isOn ? '#ff6060' : '#9aa0a6')}
        <Text>
          {' '}
          {rec.isOn ? (
            <Text>
              <Text color="#ff6060">on</Text>
              <Text dimColor>
                {' '}
                · {rec.events} events · {rec.redacted ? `${rec.redacted} redacted` : 'nothing hidden'}
              </Text>
            </Text>
          ) : (
            <Text dimColor>off · nothing hidden</Text>
          )}
        </Text>
        {sep}
        <Button
          key="rec-toggle"
          label={rec.isOn ? 'Stop recording' : 'Start recording'}
          variant="primary"
          onPress={async () => {
            const cur = await read($, recording)
            if (cur.isOn) {
              await update($, recording, r => ({ ...r, isOn: false }))
              if (cur.path) $.ui.toast(`Recording saved to ${cur.path}`)
              return
            }
            const stamp = new Date().toISOString().replace(/[:.]/g, '-')
            const path = `${$.plugin.root}/recordings/${stamp}.md`
            log = `# Session recording ${new Date().toISOString()}\n`
            await $.fs.write(path, log)
            await update($, recording, () => ({ isOn: true, path, events: 0, redacted: 0 }))
          }}
        />
      </Box>
    )

    // CACHE
    const mins = cacheMinutesLeft(s.cache, at)
    const cacheRow = (
      <Box key="cache" flexDirection="row">
        {chip('● CACHE', '#22d3ee')}
        {s.cache ? (
          <Text>
            {' '}
            <Text color={mins === 0 ? '#ff6060' : mins <= 5 ? '#f0b040' : '#40d080'} bold>
              {mins === 0 ? 'cold' : `${mins}m`}
            </Text>{' '}
            {s.cache.hitPercent}%<Text dimColor> · ≈ {usd(s.cache.savedUsd)} saved</Text>
          </Text>
        ) : (
          <Text dimColor> no requests yet</Text>
        )}
      </Box>
    )

    // THREADS
    const done = s.agents.filter(a => !a.isRunning).length
    const threadCost = s.agents.reduce((sum, a) => sum + a.costUsd, 0)
    const first = running[0]
    const threadsRow = (
      <Box key="threads" flexDirection="row">
        {chip('⋮ THREADS', '#8b8cff')}
        <Text>
          {' '}
          <Text color="#f0a040" bold>
            {running.length} running · {done} done
          </Text>
          <Text dimColor> · ≈ {usd(threadCost)}</Text>
        </Text>
        {first && (
          <Text>
            <Text dimColor> │ </Text>
            {truncate(first.description, 24)}
            <Text color="#f0a040"> ⟳</Text>
            {running.length > 1 && <Text dimColor> +{running.length - 1} more</Text>}
          </Text>
        )}
      </Box>
    )

    return (
      <Box flexDirection="column">
        <Box key="head" flexDirection="row">
          <Text dimColor>status-band · costs are estimates </Text>
          <Button key="hide" label="Hide" plain onPress={() => update($, isHidden, () => true)} />
        </Box>
        {planRow}
        {handoffRow}
        {agentsRow}
        {goalRow}
        {recRow}
        {cacheRow}
        {threadsRow}
      </Box>
    )
  })
}
