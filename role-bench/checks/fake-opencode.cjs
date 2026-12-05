// Offline stand-in for `opencode run`, used only by direct-run.test.ts. It never contacts a model: it logs
// each invocation and writes the session rows a real CLI would, replying from the test's own scripted answers.
// The test bakes FAKE_OPENCODE_* into the PATH wrapper, so a runner that scrubs the child env still reaches them.
const { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync } = require('node:fs');
const { dirname, isAbsolute, join, relative } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const VALUE_FLAGS = new Set(['--title', '--session', '--agent', '-m']);
const BOOL_FLAGS = new Set(['--auto', '--standalone']);
const DEFAULT_AGENT = 'build';
const DEFAULT_MODEL = 'fixture/default';
const SCHEMA = `
  create table if not exists session_v2 (
    id text primary key, title text, parent_id text, directory text, agent text,
    time_created integer, time_updated integer, tokens_input integer, tokens_output integer
  );
  create table if not exists session_message (
    session_id text, seq integer, type text, data text, time_created integer, time_updated integer
  );
`;

function die(message) {
  process.stderr.write(`fake-opencode: ${message}\n`);
  process.exit(2);
}

const { FAKE_OPENCODE_ROOT: root, FAKE_OPENCODE_REPLIES: repliesPath, FAKE_OPENCODE_LOG: logPath } = process.env;
if (!root || !repliesPath || !logPath) die('fixture paths are not set');

function isInside(base, target) {
  const offset = relative(base, target);
  return offset !== '' && !offset.startsWith('..') && !isAbsolute(offset);
}

/** Same location rule as the real CLI; refuses anything outside the fixture tree, so no real DB is touched. */
function databasePath() {
  const dataHome = process.env.XDG_DATA_HOME || (process.env.HOME && join(process.env.HOME, '.local', 'share'));
  if (!dataHome) die('neither XDG_DATA_HOME nor HOME is set');
  const path = join(dataHome, 'opencode', 'opencode.db');
  mkdirSync(dirname(path), { recursive: true });
  if (!isInside(realpathSync(root), join(realpathSync(dirname(path)), 'opencode.db'))) die('database is outside the fixture');
  return path;
}

/** The frozen role config must come from the fixture tree; the user's real OpenCode config is never read. */
function loadFrozenConfig() {
  const path = process.env.OPENCODE_CONFIG;
  if (!path || !isAbsolute(path)) die('OPENCODE_CONFIG must be an absolute path');
  let realPath;
  try {
    realPath = realpathSync(path);
  } catch {
    die('OPENCODE_CONFIG does not exist');
  }
  if (!isInside(realpathSync(root), realPath)) die('OPENCODE_CONFIG is outside the fixture');
  if (isInside(realpathSync(process.cwd()), realPath)) die('OPENCODE_CONFIG sits inside the candidate workspace');
  try {
    return JSON.parse(readFileSync(realPath, 'utf8'));
  } catch {
    die('OPENCODE_CONFIG is not valid JSON');
  }
}

function requireAgentDefined(config, agent) {
  const agents = config.agents ?? config.agent ?? {};
  if (typeof agents !== 'object' || !Object.hasOwn(agents, agent)) die('agent is not defined in OPENCODE_CONFIG');
}

function listFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path, base) : [relative(base, path)];
  }).sort();
}

function parseArgs(args) {
  const flags = {};
  const positionals = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (VALUE_FLAGS.has(arg)) {
      if (index + 1 >= args.length) die(`missing value for ${arg}`);
      flags[arg] = args[++index];
    } else if (BOOL_FLAGS.has(arg)) {
      flags[arg] = true;
    } else if (arg.startsWith('-')) {
      die(`unsupported flag ${arg}`);
    } else {
      positionals.push(arg);
    }
  }
  return { flags, positionals };
}

function modelOf(ref) {
  const [base, variant] = ref.split('#');
  const slash = base.indexOf('/');
  if (slash <= 0) die('malformed -m value');
  return { providerID: base.slice(0, slash), id: base.slice(slash + 1), ...(variant ? { variant } : {}) };
}

const argv = process.argv.slice(2);
appendFileSync(logPath, `${JSON.stringify({
  argv, cwd: process.cwd(), pwd: process.env.PWD ?? null, files: listFiles(process.cwd()),
  config: process.env.OPENCODE_CONFIG ?? null,
})}\n`);
if (argv.length === 1 && argv[0] === '--version') {
  process.stdout.write('0.0.0-role-bench-fixture\n');
  process.exit(0);
}

const { flags, positionals } = parseArgs(argv);
if (positionals[0] !== 'run' || positionals.length !== 2) die('expected `run <prompt>`');
if (('--title' in flags) === ('--session' in flags)) die('expected exactly one of --title or --session');
const prompt = positionals[1];
const replies = JSON.parse(readFileSync(repliesPath, 'utf8'));
const turnIndex = replies.findIndex(({ turnText }) => prompt.includes(turnText));
if (turnIndex === -1) die('prompt matches no scripted turn');

const agent = flags['--agent'] ?? DEFAULT_AGENT;
const model = modelOf(flags['-m'] ?? DEFAULT_MODEL);
const frozenConfig = loadFrozenConfig();
requireAgentDefined(frozenConfig, agent);
const sessionId = flags['--session'] ?? `ses_fixture_${process.pid}_${Date.now()}`;
const db = new DatabaseSync(databasePath());
db.exec(`pragma busy_timeout = 2000; ${SCHEMA}`);
db.exec('begin immediate');
function abort(message) {
  db.exec('rollback');
  db.close();
  die(message);
}

const now = Date.now();
if (flags['--title']) {
  db.prepare(`insert into session_v2 (id, title, parent_id, directory, agent, time_created, time_updated,
    tokens_input, tokens_output) values (?, ?, null, ?, ?, ?, ?, 0, 0)`)
    .run(sessionId, flags['--title'], process.cwd(), agent, now, now);
} else {
  const existing = db.prepare('select agent, directory from session_v2 where id = ? and parent_id is null').get(sessionId);
  if (!existing) abort('resumed session does not exist');
  if (existing.agent !== agent) abort('resumed session runs a different agent');
}
const userTurns = db.prepare("select count(*) as n from session_message where session_id = ? and type = 'user'")
  .get(sessionId).n;
if (userTurns !== turnIndex) abort(`prompt is turn ${turnIndex + 1} but session is at turn ${userTurns + 1}`);

// Strictly increasing timestamps keep turn attribution in runners/lib/trace.ts unambiguous.
const last = db.prepare(`select coalesce(max(seq), 0) as seq, coalesce(max(time_updated), 0) as at
  from session_message where session_id = ?`).get(sessionId);
const start = Math.max(now, last.at + 1);
const insert = db.prepare(`insert into session_message (session_id, seq, type, data, time_created, time_updated)
  values (?, ?, ?, ?, ?, ?)`);
const { answer } = replies[turnIndex];
const reply = {
  agent, model, finish: 'stop', time: { created: start + 1, completed: start + 2 },
  tokens: { input: 100, output: 20 }, content: [{ type: 'text', text: answer }],
};
insert.run(sessionId, last.seq + 1, 'user', JSON.stringify({ text: prompt, agent, model }), start, start);
insert.run(sessionId, last.seq + 2, 'assistant', JSON.stringify(reply), start + 1, start + 2);
insert.run(sessionId, last.seq + 3, 'idle', JSON.stringify({ outcome: 'succeeded' }), start + 3, start + 3);
db.prepare(`update session_v2 set time_updated = ?, tokens_input = tokens_input + 100,
  tokens_output = tokens_output + 20 where id = ?`).run(start + 3, sessionId);
db.exec('commit');
db.close();
process.stdout.write(`${answer}\n`);
