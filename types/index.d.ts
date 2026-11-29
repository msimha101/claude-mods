export type AgentRow = {
  id: string
  type: string
  model?: string
  description: string
  isRunning: boolean
  costUsd: number
}

export type Snapshot = {
  /** Weekly (or five-hour) plan window, absent off a subscription. */
  plan?: { kind: string; percent: number; resetsAt?: string }
  costUsd?: number
  /** Cost change over the last completed turn. */
  costDeltaUsd?: number
  contextPercent?: number
  mainModel?: string
  isMainBusy: boolean
  agents: AgentRow[]
  skills: string[]
  goal: { condition: string | null; lastReason?: string; paused?: boolean } | null
  cache?: { at: number; ttlMs: number; hitPercent: number; savedUsd: number }
}

export type Recording = {
  isOn: boolean
  path?: string
  events: number
  redacted: number
}

declare module 'claude-code' {
  interface PluginState {
    'status-band': {
      snapshot: Shaped<Snapshot>
      recording: Shaped<Recording>
      isHidden: boolean
      warnedAt80: boolean
      /** Clock tick, bumped so the cache countdown redraws. */
      now: number
    }
  }
}
