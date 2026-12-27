import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(join(tmpdir(), 'cli skills '));
after(() => rmSync(work, { recursive: true, force: true }));
const agents = ['codex', 'agy', 'qwen', 'claude'];
const task = "--literal 你好\n$(touch UNEXPECTED) 'quoted' $HOME";
const script = name => join(root, 'skills', name, 'scripts', 'run.mjs');
const file = (name, base) => readFileSync(join(dirname(script(name)), base), 'utf8');
const json = line => JSON.parse(line);
const lines = output => output.trim().split('\n').map(json);

// Only temporary executables are on PATH. No provider credentials or network required.
for (const name of agents) {
  writeFileSync(join(work, name), '#!' + process.execPath + '\n' + String.raw`
    const { writeFileSync, readFileSync } = require('node:fs');
    writeFileSync('invocation', JSON.stringify({
      argv: process.argv.slice(2), stdin: readFileSync(0, 'utf8'), parent: process.env.CLI_SKILLS_PARENT,
    }));
    if (process.env.CHANGE_FILES) {
      writeFileSync('tracked', 'after\nline\n');
      writeFileSync('dirty', 'edited again');
      writeFileSync('new file', 'one\ntwo');
      require('node:fs').unlinkSync('deleted');
    }
    process.stderr.write(process.env.DIAGNOSTIC);
    process.stdout.write('CLI banner\n');
    process.stdout.write(process.env.EVENTS);
    if (process.env.PIPE_HOLDER) {
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'],
        { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();
    }
    if (process.env.HANG) setInterval(() => {}, 1000);
    process.exitCode = Number(process.env.EXIT);
  `, { mode: 0o755 });
}

function config(events, env = {}) {
  return {
    cwd: work, input: task, encoding: 'utf8', timeout: 5000,
    env: { PATH: work, EVENTS: events.map(e => JSON.stringify(e)).join('\n'),
           EXIT: '0', DIAGNOSTIC: '', ...env },
  };
}

function invoke(name, events, args = [], env = {}) {
  const result = spawnSync(process.execPath, [script(name), ...args], config(events, env));
  assert.ifError(result.error);
  return result;
}

const tool = { type: 'tool_use', name: 'Read', id: 'read-1', input: { path: 'PRIVATE' } };
const piece = text => ({ type: 'stream_event', event: {
  type: 'content_block_delta', delta: { type: 'text_delta', text },
} });
const messages = [
  { type: 'system', subtype: 'init' },
  { type: 'stream_event', event: { type: 'content_block_start', content_block: tool } },
  { type: 'assistant', message: { content: [tool] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: tool.id, content: 'PRIVATE' }] } },
  { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'PRIVATE' } } },
  { type: 'assistant', parent_tool_use_id: 'nested', message: { content: [{ type: 'text', text: 'PRIVATE' }] } },
  piece('答'), piece('复'),
  { type: 'assistant', message: { content: [{ type: 'text', text: '答复' }] } },
  { type: 'result', subtype: 'success', is_error: false, result: '答复' },
];
const cmd = { id: 'shell-1', type: 'command_execution', command: 'PRIVATE' };
const step = (step_type, state, data) => ({
  event: 'step_update', step_update: { step_index: 1, step_type, state, ...data },
});
const traces = {
  codex: [
    { type: 'thread.started' }, { type: 'turn.started' },
    { type: 'item.started', item: cmd },
    { type: 'item.completed', item: { ...cmd, exit_code: 0, aggregated_output: 'PRIVATE' } },
    { type: 'item.completed', item: { type: 'reasoning', text: 'PRIVATE' } },
    { type: 'item.completed', item: { type: 'agent_message', text: '答复' } },
    { type: 'turn.completed' },
  ],
  agy: [
    { event: 'init' },
    step('tool', 'ACTIVE', { tool_name: 'read_file' }),
    step('tool', 'DONE', { tool_name: 'read_file', tool_info: { output: 'PRIVATE' } }),
    step('agent_response', 'ACTIVE', { text_delta: '答' }),
    step('agent_response', 'DONE', { text_delta: '复' }),
    { event: 'result', result: { status: 'SUCCESS', response: '答复' } },
  ],
  qwen: messages,
  claude: messages,
};
const modes = {
  codex: ['--sandbox', 'read-only', 'workspace-write'],
  agy: ['--mode', 'plan', 'accept-edits'],
  qwen: ['--approval-mode', 'plan', 'auto-edit'],
  claude: ['--permission-mode', 'plan', 'acceptEdits'],
};

for (const name of agents) {
  test(name + ' streams tool state and text exactly once', () => {
    const result = invoke(name, traces[name], ['--jsonl', '--model', 'demo']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.doesNotMatch(result.stdout, /PRIVATE/);
    const events = lines(result.stdout);
    assert(events.find(e => e.type === 'tool_end').duration_ms >= 0);
    assert.equal(events[0].requestedModel, 'demo');
    assert(events.every(e => e.agent === name && e.elapsed_ms >= 0));
    assert.deepEqual(events.filter(e => e.type !== 'delta').map(e => e.type),
      ['starting', 'running', 'tool_start', 'tool_end', 'responding', 'completed']);
    assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), '答复');
    assert.equal(events.at(-1).text, '答复');
    const { argv, parent, stdin } = json(readFileSync(join(work, 'invocation')));
    assert.equal(parent, name);
    assert.equal(name === 'agy' ? json(stdin).message.content : stdin, task);
    assert(!existsSync(join(work, 'UNEXPECTED')));
    assert(!argv.includes(task));
    assert(argv.includes(name === 'codex' ? '--json' : 'stream-json'));
    assert.deepEqual(argv.slice(-2), ['--model', 'demo']);
    const [flag, mode] = modes[name];
    assert(argv.includes(flag));
    assert.equal(argv[argv.indexOf(flag) + 1], mode);
  });

  test(name + ' leaves model selection to the CLI by default', () => {
    const result = invoke(name, traces[name], ['--jsonl']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(lines(result.stdout)[0].requestedModel, null);
    const { argv } = json(readFileSync(join(work, 'invocation')));
    assert(!argv.some(arg => arg === '--model' || arg.startsWith('--model=')));
  });

  test(name + ' supports explicit edits, prints only the final answer to stdout', () => {
    const result = invoke(name, traces[name], ['--write', '--', task]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '答复\n');
    assert.match(result.stderr, /starting write requestedModel=CLI Default/);
    assert.match(result.stderr, /tool_start.*\n.*tool_end/);
    assert.doesNotMatch(result.stderr, /PRIVATE/);
    const { argv } = json(readFileSync(join(work, 'invocation')));
    const [flag, , mode] = modes[name];
    assert.equal(argv[argv.indexOf(flag) + 1], mode);
    assert.doesNotMatch(argv.join(' '), /yolo|danger|bypass/i);
  });
}

test('protocol failures override a zero process exit', () => {
  for (const [agent, event] of [
    ['codex', { type: 'turn.failed', error: { message: 'denied' } }],
    ['agy', { event: 'result', result: { status: 'ERROR', error: 'denied' } }],
    ['claude', { type: 'result', subtype: 'success', is_error: true, result: 'denied' }],
    ['qwen', { type: 'result', subtype: 'error_during_execution', error: { message: 'denied' } }],
    ['qwen', { type: 'result', subtype: 'success', terminal_reason: 'max_tokens' }],
  ]) {
    const result = invoke(agent, [event], ['--jsonl']);
    assert.equal(result.status, 1);
    const last = lines(result.stdout).at(-1);
    assert.equal(last.type, 'failed');
    assert.match(last.message, /denied|max_tokens/);
  }
});

test('incomplete streams and nonzero exits never report success', () => {
  const truncated = invoke('codex', traces.codex.slice(0, -1));
  assert.equal(truncated.status, 1);
  assert.equal(truncated.stdout, '');
  assert.match(truncated.stderr, /Missing final/);
  const bad = invoke('claude', messages, [], { EXIT: '9', DIAGNOSTIC: 'error detail\n    at internal\n' });
  assert.equal(bad.status, 9);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /error detail/);
});

test('nested calls, missing executable and invalid inputs fail clearly', () => {
  assert.equal(invoke('agy', [], [], { CLI_SKILLS_PARENT: 'qwen' }).status, 2);
  assert.equal(invoke('agy', [], ['--timeout', 'NaN']).status, 2);
  assert.equal(invoke('agy', [], ['--model=--write']).status, 2);
  assert.equal(invoke('agy', [], ['--', '  ']).status, 2);
  const missing = invoke('agy', [], [], { PATH: join(work, 'none') });
  assert.equal(missing.status, 127);
  assert.match(missing.stderr, /not found on PATH/);
  const invalid = invoke('claude', [], ['--jsonl', '--timeout', 'bad']);
  assert.equal(json(invalid.stdout).exit_code, 2);
});

test('permission denials are visible even if a CLI finishes successfully', () => {
  const result = invoke('claude', [
    { type: 'result', subtype: 'success', result: 'partial', permission_denials: [{ tool_name: 'Edit' }] },
  ], ['--jsonl']);
  const events = lines(result.stdout);
  assert(events.some(e => e.type === 'warning' && e.message.includes('denied')));
  assert.equal(events.at(-1).text, 'partial');
});

test('failed tool and transient connection events do not hide recovery', () => {
  const result = invoke('codex', [
    { type: 'error', message: 'Reconnecting' },
    { type: 'item.completed', item: { ...cmd, exit_code: 1 } },
    ...traces.codex,
  ], ['--jsonl']);
  assert.equal(result.status, 0);
  const events = lines(result.stdout);
  assert(events.some(e => e.type === 'tool_error'));
  assert.equal(events.at(-1).text, '答复');
});

test('silent child emits heartbeat and times out', () => {
  const r = invoke('qwen', [], ['--jsonl', '--timeout', '0.35', '--heartbeat', '0.05'], { HANG: '1' });
  assert.equal(r.status, 124);
  const events = lines(r.stdout);
  assert(events.some(e => e.type === 'heartbeat'));
  assert.equal(events.at(-1).type, 'timeout');
});

test('tool status arrives before exit and can trigger cancellation', async () => {
  const child = spawn(process.execPath, [script('claude'), '--jsonl', '--timeout', '3'],
    config(messages.slice(0, 3), { HANG: '1' }));
  const done = once(child, 'close');
  const events = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const { type } = json(line);
    events.push(type);
    if (type === 'tool_start') child.kill('SIGINT');
  });
  child.stdin.end(task);
  assert.equal((await done)[0], 130);
  assert.equal(events.at(-1), 'cancelled');
});

test('copies are in sync and a single installed skill works from another cwd', () => {
  for (const name of agents) assert.equal(file(name, 'bridge.mjs'), file('codex', 'bridge.mjs'));
  assert.equal(file('qwen', 'messages.mjs'), file('claude', 'messages.mjs'));
  const install = () => spawnSync(process.execPath, [join(root, 'install.mjs'), work, 'qwen'], config([]));
  assert.equal(install().status, 0);
  const dir = join(work, '.agents', 'skills', 'qwen');
  assert(!existsSync(join(work, '.agents', 'skills', 'codex')));
  assert(existsSync(join(work, '.claude', 'skills', 'qwen', 'SKILL.md')));
  writeFileSync(join(dir, 'SKILL.md'), 'custom');
  assert.equal(install().status, 0);
  assert.equal(readFileSync(join(dir, 'SKILL.md'), 'utf8'), 'custom');
  const result = spawnSync(process.execPath, [join(dir, 'scripts', 'run.mjs'), '--cwd', work],
    { ...config(messages), cwd: root });
  assert.equal(result.stdout, '答复\n', result.stderr);
});

test('agy preserves plan mode and surfaces execution mode warnings', () => {
  const r = invoke('agy', traces.agy, ['--jsonl', '--', '/absolute/file'], {
    DIAGNOSTIC: 'warning: --mode plan has no effect while slash command expansion is disabled.',
  });
  const { argv, stdin } = json(readFileSync(join(work, 'invocation')));
  assert(!argv.includes('--disable-slash-commands'));
  assert.equal(json(stdin).message.content, 'Task:\n/absolute/file');
  assert(lines(r.stdout).some(e => e.type === 'warning'));
});

test('no adapter reports success for an empty or stale final answer', () => {
  for (const name of agents) {
    const terminal = name === 'agy' ? { event: 'result', result: { status: 'SUCCESS', response: ' ' } }
      : name === 'codex' ? { type: 'turn.completed' } : { type: 'result', subtype: 'success', result: '' };
    const preview = name === 'codex' ? [] : name === 'agy'
      ? [step('agent_response', 'DONE', { text_delta: 'preview' })] : messages.slice(0, -1);
    const result = invoke(name, [...preview, terminal], ['--jsonl']);
    assert.equal(result.status, 1, name);
    assert.match(lines(result.stdout).at(-1).message, /Empty final response/);
  }
});

test('missing result field only uses text from the final message', () => {
  const final = { type: 'result', subtype: 'success' };
  const preview = messages.at(-2);
  assert.equal(invoke('claude', [preview, final]).stdout, '答复\n');
  assert.equal(invoke('qwen', [preview, ...messages.slice(1, 4), final]).status, 1);
});

test('Codex preserves standalone error details on failure', () => {
  const r = invoke('codex', [{ type: 'error', message: 'Quota exhausted' }], ['--jsonl'], { EXIT: '1' });
  assert.equal(lines(r.stdout).at(-1).message, 'Quota exhausted');
});

test('timeout includes waiting for stdin EOF', async () => {
  const child = spawn(process.execPath, [script('agy'), '--jsonl', '--timeout', '0.15'], config([]));
  const done = once(child, 'close');
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stdin.write('still open');
  assert.equal((await done)[0], 124);
  assert.equal(json(output).type, 'timeout');
});

test('a detached descendant cannot hold the timeout response indefinitely', () => {
  const start = Date.now();
  const r = invoke('agy', [], ['--timeout', '0.5'], { PIPE_HOLDER: '1', HANG: '1' });
  assert.equal(r.status, 124);
  assert(Date.now() - start < 3500);
});

test('a failed install leaves no partial skill and can be retried', () => {
  const source = join(work, 'package');
  const project = join(work, 'retry');
  mkdirSync(project);
  const installer = join(source, 'install.mjs');
  cpSync(join(root, 'install.mjs'), installer);
  const install = () => spawnSync(process.execPath, [installer, project, 'agy'], config([]));
  const destination = join(project, '.agents', 'skills', 'agy');
  assert.notEqual(install().status, 0);
  assert(!existsSync(destination));
  cpSync(join(root, 'skills', 'agy'), join(source, 'skills', 'agy'), { recursive: true });
  assert.equal(install().status, 0);
  assert(existsSync(join(destination, 'SKILL.md')));
});

test('Codex excludes pre-tool progress and commentary from the final answer', () => {
  const progress = { type: 'item.completed', item: { type: 'agent_message', text: 'Checking' } };
  const end = { type: 'turn.completed' };
  for (const sequence of [
    [progress, { type: 'item.started', item: cmd }],
    [progress, { type: 'item.completed', item: cmd }],
    [{ ...progress, item: { ...progress.item, phase: 'commentary' } }],
  ]) {
    const r = invoke('codex', [...sequence, end], ['--jsonl']);
    const events = lines(r.stdout);
    assert(events.some(e => e.type === 'delta' && e.text === 'Checking'));
    assert.equal(events.at(-1).type, 'failed');
    assert.equal(r.status, 1);
  }
  const result = invoke('codex', [progress, ...traces.codex.slice(2)]);
  assert.equal(result.stdout, '答复\n');
});

test('Codex reports final diagnostics ahead of transient errors', () => {
  const retry = { type: 'error', message: 'Reconnecting...' };
  const env = { EXIT: '1', DIAGNOSTIC: 'Fatal: disk full\n' };
  for (const events of [[retry], [retry, ...traces.codex], [retry, { type: 'turn.failed' }]]) {
    const r = invoke('codex', events, ['--jsonl'], env);
    assert.equal(lines(r.stdout).at(-1).message, 'Fatal: disk full');
  }
  const failure = { type: 'turn.failed', error: { message: 'Request denied' } };
  const r = invoke('codex', [retry, failure], ['--jsonl'], env);
  assert.equal(lines(r.stdout).at(-1).message, 'Request denied');
});

test('Codex keeps late diagnostics without overwriting the final answer', () => {
  const events = [...traces.codex, { type: 'error', message: 'Failed to flush session' }];
  const r = invoke('codex', events, ['--jsonl'], { EXIT: '1' });
  assert.equal(r.status, 1);
  assert.equal(lines(r.stdout).at(-1).message, 'Failed to flush session');
  assert.equal(invoke('codex', events).stdout, '答复\n');
});

test('Codex forgets errors after recovery but retains details for bare turn failures', () => {
  const error = { type: 'error', message: 'Request interrupted' };
  const failure = { type: 'turn.failed' };
  const reason = events => lines(invoke('codex', events, ['--jsonl']).stdout).at(-1).message;
  assert.equal(reason([error, failure]), error.message);
  assert.equal(reason([error, { type: 'turn.started' }, failure]), 'Codex turn failed');
});

test('details retain late tool input without printing script arguments or tool output', () => {
  const bash = { ...tool, name: 'Bash', input: {} };
  const full = { ...bash, input: { command: 'node --test PRIVATE' } };
  for (const agent of ['claude', 'qwen']) {
    const result = invoke(agent, [
      { type: 'stream_event', event: { type: 'content_block_start', content_block: bash } },
      { type: 'assistant', message: { content: [full] } },
      messages[3], messages.at(-1),
    ], ['--details', '--jsonl']);
    assert.doesNotMatch(result.stdout, /PRIVATE/);
    const events = lines(result.stdout);
    assert.equal(events.filter(e => e.type === 'tool_start').length, 1);
    assert.equal(events.find(e => e.type === 'tool_update').command, 'node --test');
    assert.equal(events.find(e => e.type === 'tool_end').command, 'node --test');
  }
});

test('details show relative paths and safe command summaries on stderr', () => {
  const r = invoke('agy', [
    step('tool', 'ACTIVE', { tool_name: 'read_file', tool_info: { input: { path: join(work, 'a.js') } } }),
    ...traces.agy.slice(2),
  ], ['--details']);
  assert.match(r.stderr, /tool_end read_file a\.js \(\d+ms\)/);
  assert.equal(r.stdout, '答复\n');
  const shell = { ...cmd, command: "/bin/zsh -lc 'git status --token=PRIVATE'" };
  const c = invoke('codex', [
    { type: 'item.started', item: shell },
    { type: 'item.completed', item: { ...shell, exit_code: 1 } },
    ...traces.codex.slice(-2),
  ], ['--details']);
  assert.match(c.stderr, /tool_error command_execution git status \(\d+ms\)/);
  assert.doesNotMatch(c.stderr + r.stderr, /PRIVATE/);
});

test('write details report workspace changes even on failure and omit unrelated dirty files', () => {
  const cwd = join(work, 'repo');
  mkdirSync(cwd);
  function git(...args) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  git('init', '-q');
  for (const name of ['tracked', 'dirty', 'deleted', 'untouched']) writeFileSync(join(cwd, name), 'before\n');
  writeFileSync(join(cwd, '.gitignore'), 'invocation\n');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--no-gpg-sign', '-qm', 'initial');
  for (const name of ['dirty', 'untouched']) writeFileSync(join(cwd, name), 'in progress');
  const r = invoke('codex', traces.codex, ['--cwd', cwd, '--write', '--details', '--jsonl'], {
    CHANGE_FILES: '1', EXIT: '1', PATH: work + ':' + process.env.PATH,
  });
  const events = lines(r.stdout);
  assert.equal(events.at(-1).type, 'failed');
  assert.equal(events.at(-2).total, 4, r.stdout);
  const files = events.filter(e => e.type === 'file_change');
  assert.deepEqual(files.map(e => [e.path, e.added, e.removed]).sort(), [
    ['deleted', 0, 1], ['dirty', undefined, undefined], ['new file', 2, 0], ['tracked', 2, 1],
  ]);
});

test('missing Git only warns and external tool paths are masked', () => {
  const r = invoke('codex', [
    { type: 'item.completed', item: { type: 'file_change', changes: [{ path: '../PRIVATE' }, { path: 'ok.js' }] } },
    ...traces.codex.slice(-2),
  ], ['--write', '--details', '--jsonl']);
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /PRIVATE/);
  const events = lines(r.stdout);
  assert.deepEqual(events.find(e => e.type === 'tool_end').files, ['[external]', 'ok.js']);
  assert.equal(events.at(-2).type, 'warning');
  assert.equal(events.at(-1).type, 'completed');
});
