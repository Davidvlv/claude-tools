// PostToolUse hook: counts the tool output that comes back into an agent's context since its last
// haiku-worker job, and reminds the agent to hand mechanical work to Haiku each time the count
// passes another budget step. It never blocks a call and never changes an output.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_BUDGET = 20000;
const STATE_DAYS = 2;
const LOG_DAYS = 14;
const PLUGIN_KEY = 'haiku-worker@claude-tools';
// Read is left out because it is how the agent reads the code it is about to change.
const COUNTED_TOOLS = new Set(['Bash', 'PowerShell', 'Grep', 'Glob', 'TaskOutput', 'Monitor']);
const SKILL_NAMES = new Set(['haiku-worker', 'haiku-worker:haiku-worker']);
const LARGEST_KEPT = 3;
const LABEL_CHARS = 60;

export function configDir() {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

// Claude Code passes a /config value to hooks as CLAUDE_PLUGIN_OPTION_<KEY> only when it was set,
// so the settings file is read as well.
export function readOptions(env = process.env, settingsFile = path.join(configDir(), 'settings.json')) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).pluginConfigs?.[PLUGIN_KEY]?.options ?? {};
  } catch {}
  const types = env.CLAUDE_PLUGIN_OPTION_ALWAYSONAGENTTYPES ?? saved.alwaysOnAgentTypes ?? '';
  const budget = Number.parseInt(env.CLAUDE_PLUGIN_OPTION_BUDGET ?? saved.budget ?? '', 10);
  return {
    alwaysOnAgentTypes: new Set(String(types).split(',').map((t) => t.trim()).filter(Boolean)),
    budget: budget > 0 ? budget : DEFAULT_BUDGET,
  };
}

export function outputChars(value) {
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.reduce((n, v) => n + outputChars(v), 0);
  if (value && typeof value === 'object') return Object.values(value).reduce((n, v) => n + outputChars(v), 0);
  return 0;
}

const isHaikuWorkerType = (type) => SKILL_NAMES.has(String(type ?? ''));

// Names the call so the agent recognises which of its own commands a worker should have run.
export function callLabel(tool, toolInput = {}) {
  const raw = toolInput.command ?? toolInput.pattern ?? toolInput.description ?? toolInput.task_id ?? '';
  const text = String(raw).replace(/\s+/gu, ' ').trim();
  const cut = text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS)}…` : text;
  return cut ? `${tool} \`${cut}\`` : tool;
}

export function reminder(total, largest = []) {
  const named = largest.length
    ? ` The largest: ${largest.map((c) => `${c.label} (${Math.round(c.chars / 1000)}k)`).join(', ')}.`
    : '';
  return (
    `haiku-worker: ${total} characters of tool output have come into your context since your last haiku-worker job.${named} ` +
    'Hand every test, build or diagnostic run, log read, multi-file search and code map to background haiku-worker jobs ' +
    'by the haiku-worker skill, and keep every judgment yourself.'
  );
}

export function handle(input, { stateDir = defaultStateDir(), logDir = defaultLogDir(), options = readOptions(), now = new Date() } = {}) {
  if (input.hook_event_name !== 'PostToolUse') return undefined;
  const tool = input.tool_name;
  const key = stateKey(input);
  const log = (event, fields) => writeLog(logDir, now, { event, session: input.session_id, agent_id: input.agent_id ?? null, agent_type: input.agent_type ?? null, ...fields });
  let state = readState(stateDir, key);

  if (!state.on) {
    let trigger = null;
    if (input.agent_type && options.alwaysOnAgentTypes.has(input.agent_type)) trigger = 'agent_type';
    else if (tool === 'Skill' && SKILL_NAMES.has(input.tool_input?.skill)) trigger = 'skill';
    if (!trigger) return undefined;
    state = { on: true, total: 0, steps: 0, largest: [] };
    log('on', { trigger });
  }

  if ((tool === 'Agent' || tool === 'Task') && isHaikuWorkerType(input.tool_input?.subagent_type)) {
    log('reset', { total: state.total });
    state.total = 0;
    state.steps = 0;
    state.largest = [];
    writeState(stateDir, key, state);
    return undefined;
  }

  if (!COUNTED_TOOLS.has(tool)) {
    writeState(stateDir, key, state);
    return undefined;
  }

  const chars = outputChars(input.tool_response);
  state.total += chars;
  state.largest = [...state.largest, { label: callLabel(tool, input.tool_input), chars }]
    .sort((a, b) => b.chars - a.chars)
    .slice(0, LARGEST_KEPT);
  const steps = Math.floor(state.total / options.budget);
  const remind = steps > state.steps;
  state.steps = steps;
  writeState(stateDir, key, state);
  if (!remind) return undefined;
  log('remind', { total: state.total });
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reminder(state.total, state.largest) } };
}

// A subagent's hook gets its parent's session_id, so agent_id separates the agents of one session.
function stateKey(input) {
  return `${input.session_id ?? 'none'}-${input.agent_id ?? 'main'}`.replace(/[^\w-]/gu, '_');
}

function defaultStateDir() {
  return process.env.CLAUDE_PLUGIN_DATA || path.join(os.tmpdir(), 'haiku-worker');
}

export function defaultLogDir() {
  return path.join(configDir(), 'haiku-worker', 'log');
}

function readState(dir, key) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, `${key}.json`), 'utf8'));
    const largest = Array.isArray(s.largest) ? s.largest : [];
    return { on: Boolean(s.on), total: Number(s.total) || 0, steps: Number(s.steps) || 0, largest };
  } catch {
    return { on: false, total: 0, steps: 0, largest: [] };
  }
}

function writeState(dir, key, state) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${key}.json`);
  const fresh = !fs.existsSync(file);
  fs.writeFileSync(file, JSON.stringify(state));
  if (fresh) prune(dir, '.json', STATE_DAYS);
}

function dayName(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// The log must never change what the hook does, so a failure to write is ignored.
function writeLog(dir, now, entry) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${dayName(now)}.jsonl`);
    const fresh = !fs.existsSync(file);
    fs.appendFileSync(file, JSON.stringify({ time: now.toISOString(), ...entry }) + '\n');
    if (fresh) prune(dir, '.jsonl', LOG_DAYS);
  } catch {}
}

function prune(dir, ext, days) {
  const cutoff = Date.now() - days * 86400000;
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    try {
      if (f.endsWith(ext) && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    } catch {}
  }
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  // A broken hook must never stop the agent, so any failure ends silently.
  try {
    const out = handle(JSON.parse(raw));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch (err) {
    process.stderr.write(`haiku-worker hook: ${err.message}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
