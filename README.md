# status-band

A Claude Code mod that adds a seven-row status band above the prompt:

| Row | Shows |
|---|---|
| ◔ PLAN | Weekly (or 5-hour) plan usage bar, reset time, session cost and the last turn's change |
| ⇄ HANDOFF | Context-window fill, a one-time toast at 80%, and a **Handoff Now** button that compacts with a handoff brief |
| ◎ AGENTS | Main model, running subagents with their models, skills used this session |
| ◆ GOAL | The active `/goal` and its status |
| ○ REC | Start/stop a redacted markdown log of prompts, tool calls and turn ends (saved to `recordings/`) |
| ● CACHE | Prompt-cache minutes left (1h or 5m), hit rate, estimated savings |
| ⋮ THREADS | Background agents running/done, their combined cost, the first running one |

Costs and savings are client-side estimates, not billing data.

**Hide** collapses the band; `/status-band` toggles it back.

## Install

At the prompt of a Claude Code session:

```
/plugin install status-band --marketplace msimha101/claude-mods
```

From a shell:

```
claude plugin install status-band --marketplace msimha101/claude-mods
```

The repository is private: you need access to it on GitHub, and GitHub set up on the computer you install from.

## Develop

```
claude plugin validate .
claude plugin test .
```
