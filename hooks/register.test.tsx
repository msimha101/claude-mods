import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'status-band',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

type Body = Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>
type Stub = Parameters<Body>[1]
type Dollar = Parameters<Body>[0]

function engine(on: Stub, opts: { percent?: number; limits?: boolean } = {}) {
  const toasts: string[] = []
  on('command.register', () => ({ value: { command: 'status-band' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string }).text ?? ''))
    return { value: undefined }
  })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200_000, tokens: 1000, percent: opts.percent ?? 20 },
      rateLimits:
        opts.limits === false
          ? []
          : [{ kind: 'seven_day', percentUsed: 62, resetsAt: '2026-12-04T17:00:00' }],
      cost: { usd: 3.02 },
    },
  }))
  on('agent.list', () => ({
    value: ([
      { id: 'a1', type: 'quiz', model: 'claude-sonnet-5-5', description: 'landing-page', status: 'running', kind: 'local_agent', cost: { usd: 0.5 } },
      { id: 'a2', type: 'Explore', description: 'search', status: 'running', kind: 'local_agent', cost: { usd: 0.66 } },
      { id: 'a3', type: 'Explore', description: 'old', status: 'completed', kind: 'local_agent' },
    ] as never),
  }))

  return toasts
}

async function mount($: Dollar) {
  return $.ui.mount({ ...BAND, surface: 'terminal' })
}

test('every row draws from session usage and the agent list', async ($, on) => {
  engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await mount($)

  expect(await ui.find({ type: 'Text', text: /PLAN/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /62%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\$3\.02/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /20%/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /2 running · 1 done/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\$1\.16/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /landing-page/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /sonnet-5\.5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /off · nothing hidden/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /no goal set/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /no requests yet/ })).toBeDefined()
  await ui.unmount()
})

test('off a subscription the plan row says so', async ($, on) => {
  engine(on, { limits: false })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await mount($)

  expect(await ui.find({ type: 'Text', text: /no plan data/ })).toBeDefined()
  await ui.unmount()
})

test('crossing 80% context toasts once', async ($, on) => {
  const toasts = engine(on, { percent: 85 })
  on('agent.spawn', () => ({ model: 'sonnet', agentId: 'a9' }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // Two agent spawns refresh again at the same 85%: no second toast.
  for (let i = 0; i < 2; i++) {
    await $.agent.spawn({ prompt: 'p', description: 'd', subagentType: 'Explore' } as never)
  }

  expect(toasts.filter(t => t.includes('85%')).length).toBe(1)
})

test('the recording button turns REC on', async ($, on) => {
  engine(on)
  on('fs.write', () => ({ value: undefined }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await mount($)

  await ui.press({ key: 'rec-toggle' })
  expect(await ui.find({ type: 'Text', text: /0 events/ })).toBeDefined()
  await ui.unmount()
})

test('hidden band passes to the engine', async ($, on) => {
  engine(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await mount($)
  await ui.press({ key: 'hide' })

  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})
