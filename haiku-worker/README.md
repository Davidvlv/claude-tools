# haiku-worker

The [`haiku-worker` skill](skills/haiku-worker/SKILL.md) hands the mechanical work of a task to background Haiku subagents, one job per unit, each returning only its result. Its jobs are every test, build or diagnostic run that prints more than about 300 lines, every log read, search across several files, code map, read of a file the agent will not change, and edit to a written spec. The agent that starts the jobs keeps every judgment.

## The reminder hook

An agent that knows the rule still tends to run searches and read logs itself, and its context fills with output a Haiku job could have digested. The plugin's `PostToolUse` hook counts that output and reminds the agent when it grows.

1. The hook turns on for an agent when that agent loads the `haiku-worker` skill, or from its first tool call when its subagent type is in the `alwaysOnAgentTypes` option. A main session and each subagent are tracked apart, so a session that loads the skill does not turn the hook on for its subagents.
2. It adds up the characters of the results of `Bash`, `PowerShell`, `Grep`, `Glob`, `TaskOutput` and `Monitor` calls. `Read` results are left out, because reading the code it is about to change is the agent's own work.
3. Starting a `haiku-worker` subagent sets the total back to zero.
4. Each time the total passes another multiple of the `budget` option, the hook adds a short reminder to that tool result for the agent to read: the total so far, the three calls with the largest output since the last Haiku job, and which work to hand to Haiku.

The hook never blocks a call and never changes an output. It runs on any model.

## Options

Set them with `/config`, or in `settings.json`:

```json
{
  "pluginConfigs": {
    "haiku-worker@claude-tools": {
      "options": {
        "alwaysOnAgentTypes": "epic-phase-worker,ship-child",
        "budget": "20000"
      }
    }
  }
}
```

- `alwaysOnAgentTypes`: comma-separated subagent types, as in the `name` of an agent file, that the hook covers even when they never load the skill. Use it for long-running agents whose brief tells them to use Haiku workers. Default: none.
- `budget`: the characters of counted tool output per reminder step. Default: `20000`, about 5,000 tokens.

## Where it writes

- Per-agent totals in the plugin data folder. Files older than two days are deleted.
- One JSON line per event in `haiku-worker/log/<date>.jsonl` in the Claude config folder (`~/.claude`, or `CLAUDE_CONFIG_DIR` when it is set): `on` when the hook turns on for an agent and why, `remind` with the total, and `reset` with the total at each new Haiku job. Files older than 14 days are deleted. The log shows which agents loaded the skill and how much output they took in between Haiku jobs.
