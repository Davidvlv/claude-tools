import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle, readOptions, outputChars, DEFAULT_BUDGET } from './hook.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'haiku-worker-hook-test-'));
const options = (types = '', budget = 100) => ({ alwaysOnAgentTypes: new Set(types.split(',').filter(Boolean)), budget });
const bash = (chars, extra = {}) => ({
  hook_event_name: 'PostToolUse',
  session_id: 's1',
  tool_name: 'Bash',
  tool_input: { command: 'x' },
  tool_response: { stdout: 'x'.repeat(chars), stderr: '', interrupted: false, isImage: false },
  ...extra,
});
const skill = (extra = {}) => ({ hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Skill', tool_input: { skill: 'haiku-worker:haiku-worker' }, ...extra });
const agent = (subagent_type, extra = {}) => ({ hook_event_name: 'PostToolUse', session_id: 's1', tool_name: 'Agent', tool_input: { subagent_type, prompt: 'p' }, ...extra });
const logLines = (dir) =>
  fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))) : [];

function run(inputs, opts) {
  const dirs = { stateDir: tmp(), logDir: tmp() };
  const outs = inputs.map((i) => handle(i, { ...dirs, options: opts }));
  return { outs, log: logLines(dirs.logDir) };
}

test('an agent that never loaded the skill gets no reminder', () => {
  const { outs, log } = run([bash(500), bash(500)], options());
  assert.deepEqual(outs, [undefined, undefined]);
  assert.equal(log.length, 0);
});

test('after the Skill call, a reminder comes each time the total passes another budget step', () => {
  const { outs, log } = run([skill(), bash(60), bash(60), bash(30), bash(90), bash(250)], options());
  const reminded = outs.map((o) => Boolean(o));
  assert.deepEqual(reminded, [false, false, true, false, true, true]);
  assert.equal(outs[2].hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(outs[2].hookSpecificOutput.additionalContext, /120 characters/u);
  assert.deepEqual(log.map((l) => l.event), ['on', 'remind', 'remind', 'remind']);
  assert.equal(log[0].trigger, 'skill');
});

test('a haiku-worker job sets the total back to zero; other agents do not', () => {
  const { outs, log } = run([skill(), bash(90), agent('Explore'), bash(20), agent('haiku-worker:haiku-worker'), bash(90)], options());
  assert.deepEqual(outs.map((o) => Boolean(o)), [false, false, false, true, false, false]);
  assert.deepEqual(log.filter((l) => l.event === 'reset').map((l) => l.total), [110]);
});

test('Read, Edit and Write results are not counted', () => {
  const big = (tool_name) => ({ ...bash(0), tool_name, tool_response: { file: { content: 'x'.repeat(5000) } } });
  const { outs } = run([skill(), big('Read'), big('Edit'), big('Write'), bash(50)], options());
  assert.deepEqual(outs.map((o) => Boolean(o)), [false, false, false, false, false]);
});

test('an always-on agent type is covered from its first call without the skill', () => {
  const sub = { agent_id: 'a1', agent_type: 'epic-phase-worker' };
  const { outs, log } = run([bash(150, sub)], options('epic-phase-worker,ship-child'));
  assert.ok(outs[0]);
  assert.equal(log[0].trigger, 'agent_type');
  assert.equal(log[0].agent_type, 'epic-phase-worker');
});

test('subagents of one session keep separate totals', () => {
  const a = { agent_id: 'a1', agent_type: 'ship-child' };
  const b = { agent_id: 'b2', agent_type: 'ship-child' };
  const { outs } = run([bash(60, a), bash(60, b), bash(60, a)], options('ship-child'));
  assert.deepEqual(outs.map((o) => Boolean(o)), [false, false, true]);
});

test('the main session loading the skill does not turn the hook on for its subagents', () => {
  const sub = { agent_id: 'a1', agent_type: 'Explore' };
  const { outs } = run([skill(), bash(500, sub)], options());
  assert.deepEqual(outs, [undefined, undefined]);
});

test('a reminder names the three largest calls since the last haiku-worker job', () => {
  const cmd = (command, chars) => ({ ...bash(chars), tool_input: { command } });
  const grep = (pattern, chars) => ({ ...bash(chars), tool_name: 'Grep', tool_input: { pattern } });
  const { outs } = run(
    [skill(), cmd('old log', 5000), agent('haiku-worker:haiku-worker'), cmd('cat a.log', 3000), grep('needle', 9000), cmd('ls', 10), cmd('godot   --run\n tests', 6000)],
    options('', 15000),
  );
  const text = outs[6].hookSpecificOutput.additionalContext;
  assert.match(text, /The largest: Grep `needle` \(9k\), Bash `godot --run tests` \(6k\), Bash `cat a.log` \(3k\)\./u);
  assert.doesNotMatch(text, /old log|`ls`/u);
});

test('outputChars adds up every string in the response', () => {
  assert.equal(outputChars('abc'), 3);
  assert.equal(outputChars({ stdout: 'ab', stderr: 'c', interrupted: false, list: ['de', { f: 'g' }] }), 6);
  assert.equal(outputChars(undefined), 0);
});

test('options come from the environment first, then settings.json, then the defaults', () => {
  const dir = tmp();
  const settings = path.join(dir, 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ pluginConfigs: { 'haiku-worker@claude-tools': { options: { alwaysOnAgentTypes: 'a, b', budget: '500' } } } }));
  const fromFile = readOptions({}, settings);
  assert.deepEqual([...fromFile.alwaysOnAgentTypes], ['a', 'b']);
  assert.equal(fromFile.budget, 500);
  const fromEnv = readOptions({ CLAUDE_PLUGIN_OPTION_ALWAYSONAGENTTYPES: 'c', CLAUDE_PLUGIN_OPTION_BUDGET: '7' }, settings);
  assert.deepEqual([...fromEnv.alwaysOnAgentTypes], ['c']);
  assert.equal(fromEnv.budget, 7);
  const none = readOptions({}, path.join(dir, 'missing.json'));
  assert.equal(none.alwaysOnAgentTypes.size, 0);
  assert.equal(none.budget, DEFAULT_BUDGET);
});

test('the script reads stdin and prints the hook JSON', () => {
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: tmp(), CLAUDE_CONFIG_DIR: tmp(), CLAUDE_PLUGIN_OPTION_BUDGET: '10' };
  const script = fileURLToPath(new URL('./hook.mjs', import.meta.url));
  const call = (input) => execFileSync(process.execPath, [script], { input: JSON.stringify(input), env, encoding: 'utf8' });
  assert.equal(call(skill()), '');
  const out = JSON.parse(call(bash(20)));
  assert.match(out.hookSpecificOutput.additionalContext, /^haiku-worker: 20 characters/u);
  assert.equal(call('not json'), '');
});
