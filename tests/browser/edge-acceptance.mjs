import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import lifecycle from './edge-lifecycle.cjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HERE = path.join(ROOT, 'tests/browser');
const HARNESS_FILES = ['edge-lifecycle.cjs', 'edge-editor.cjs', 'synthetic-provider.cjs', 'fixture-server.mjs',
  'edge-acceptance.mjs', 'codex-edge-bridge.cjs', 'edge-receipt.schema.json', 'edge-editor-receipt.schema.json']
  .map(file => `tests/browser/${file}`).concat(['tools/serve-fixture.mjs', 'fixtures/browser-editor.html', 'fixtures/browser-editor.js']);
const EXPECTED_BRANCH = 'build/initial-windows-stabilization';
const ORIGIN = 'https://github.com/example/app-typing-assistant.git';
const digest = value => createHash('sha256').update(value).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const assert = (ok, message) => { if (!ok) throw new Error(message); };

function fileIdentity(file, relative) {
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2 * 1024 * 1024, `Unexpected identity file: ${relative}`);
  return { path: relative.replaceAll('\\', '/'), bytes: stat.size, sha256: digest(fs.readFileSync(file)) };
}
function fileSet(files) { return { files, sha256: digest(JSON.stringify(files)) }; }
function sourceIdentity(expectedHead) {
  const head = git('rev-parse', 'HEAD'), branch = git('branch', '--show-current');
  assert(fs.realpathSync(git('rev-parse', '--show-toplevel')) === fs.realpathSync(ROOT), 'Repository root mismatch.');
  assert(git('remote', 'get-url', 'origin') === ORIGIN, 'Repository origin mismatch.');
  assert(branch === EXPECTED_BRANCH && head === expectedHead, 'Expected branch/HEAD mismatch.');
  assert(git('status', '--porcelain=v1', '--untracked-files=all') === '', 'Working tree must be clean, including untracked files.');
  return { repository: 'Nobodyworld/app-typing-assistant', root: ROOT, branch, head, clean: true };
}
function artifactIdentity() {
  const relative = 'extension/edge/dist', directory = path.join(ROOT, relative);
  const tracked = git('ls-files', '--', relative).split('\n').sort();
  const actual = fs.readdirSync(directory).map(name => `${relative}/${name}`).sort();
  assert(JSON.stringify(tracked) === JSON.stringify(actual), 'Unpacked artifact contains unexpected or missing files.');
  const files = actual.map(file => fileIdentity(path.join(ROOT, file), file));
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/edge/package.json'), 'utf8'));
  assert(manifest.name === 'Typing Assistant — local completion' && manifest.version === pkg.version && manifest.manifest_version === 3,
    'Unexpected Typing Assistant artifact identity.');
  assert(manifest.background?.service_worker === 'worker.js' && manifest.action?.default_popup === 'popup.html', 'Unexpected extension entrypoints.');
  return { name: manifest.name, version: manifest.version, manifestVersion: 3, ...fileSet(files) };
}
function harnessIdentity() {
  return { version: lifecycle.VERSION, nodeVersion: process.version, server: lifecycle.SERVER,
    expectedMcpPackage: 'chrome-devtools-mcp@1.10.1',
    ...fileSet(HARNESS_FILES.map(file => fileIdentity(path.join(ROOT, file), file))) };
}
export function validateProfile(profile, localAppData, platform = process.platform) {
  assert(platform === 'win32', 'This harness slice requires the dedicated Windows Edge host.');
  const expected = path.win32.join(localAppData ?? '', 'Nobodyworld/Acceptance/TypingAssistant/EdgeAgentProfile');
  const normalize = value => path.win32.resolve(value).toLowerCase();
  assert(localAppData && path.win32.isAbsolute(profile) && normalize(profile) === normalize(expected),
    'Only the explicit LocalAppData/Nobodyworld/Acceptance/TypingAssistant/EdgeAgentProfile is allowed.');
  return path.win32.normalize(profile);
}
function noLinks(directory, stop) {
  let current = path.resolve(directory);
  for (;;) {
    assert(!fs.lstatSync(current).isSymbolicLink(), 'Identity/evidence paths must not traverse symbolic links or junctions.');
    if (current.toLowerCase() === path.resolve(stop).toLowerCase()) return;
    const parent = path.dirname(current);
    assert(parent !== current, 'Path escaped its expected root.');
    current = parent;
  }
}

// Validator for the small, checked-in receipt schema; no runtime dependency.
// Unsupported schema features fail instead of being silently ignored.
export function validateReceipt(receipt) {
  const schema = JSON.parse(fs.readFileSync(path.join(HERE, receipt.schemaVersion === 2 ? 'edge-editor-receipt.schema.json' : 'edge-receipt.schema.json'), 'utf8'));
  function visit(value, rule, at) {
    const supported = ['$schema', '$id', '$defs', '$ref', 'const', 'enum', 'type', 'pattern', 'minimum', 'items', 'required', 'additionalProperties', 'properties'];
    assert(rule && Object.keys(rule).every(key => supported.includes(key)), `${at}: unsupported schema feature`);
    if (rule.$ref) return visit(value, schema.$defs[rule.$ref.replace('#/$defs/', '')], at);
    if (rule.const !== undefined) assert(value === rule.const, `${at}: wrong constant`);
    if (rule.enum) assert(rule.enum.includes(value), `${at}: invalid enum`);
    if (rule.type) {
      const types = Array.isArray(rule.type) ? rule.type : [rule.type];
      const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
      assert(types.includes(type) || (types.includes('integer') && Number.isInteger(value)), `${at}: wrong type`);
    }
    if (value === null) return;
    if (rule.pattern) assert(new RegExp(rule.pattern).test(value), `${at}: invalid pattern`);
    if (rule.minimum !== undefined) assert(value >= rule.minimum, `${at}: below minimum`);
    if (Array.isArray(value) && rule.items) value.forEach((v, i) => visit(v, rule.items, `${at}[${i}]`));
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const key of rule.required ?? []) assert(Object.hasOwn(value, key), `${at}: missing ${key}`);
      if (rule.additionalProperties === false) for (const key of Object.keys(value)) assert(Object.hasOwn(rule.properties ?? {}, key), `${at}: unknown ${key}`);
      for (const [key, child] of Object.entries(rule.properties ?? {})) if (Object.hasOwn(value, key)) visit(value[key], child, `${at}.${key}`);
    }
  }
  visit(receipt, schema, '$');
  assert(JSON.stringify(Object.keys(receipt.checks)) === JSON.stringify(lifecycle.CHECKS), 'Receipt checks differ from the stable ordered contract.');
  if (receipt.schemaVersion === 2) assert(JSON.stringify(Object.keys(receipt.editorChecks)) === JSON.stringify(lifecycle.EDITOR_CHECKS), 'Editor checks differ from the stable ordered contract.');
  assert(receipt.status === lifecycle.overall(receipt), 'Overall status contradicts check outcomes.');
  if (receipt.status === 'PASS') {
    assert(receipt.identity.source?.clean && receipt.identity.browser && receipt.identity.extension, 'PASS requires complete identity.');
    assert(receipt.observations.popup?.isActionPopup && receipt.observations.lifecycle.closeAcknowledged, 'PASS requires actual popup and shutdown proof.');
    assert(receipt.finalizedAt && receipt.evidence.length === 1 && receipt.evidence[0].sha256, 'PASS requires finalized evidence.');
    if (receipt.schemaVersion === 2) assert(receipt.editor.revoked && receipt.editor.providerRestored && receipt.editor.documents.length >= 3 &&
      receipt.editorChecks.server_cleanup.details?.closed && receipt.editorChecks.server_cleanup.details?.portReleased, 'PASS requires editor and server cleanup proof.');
  }
  return receipt;
}
export function writeReceipt(file, receipt) {
  validateReceipt(receipt);
  // Unique run directory + exclusive create: an earlier receipt is never replaced.
  fs.writeFileSync(file, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', encoding: 'utf8' });
  return digest(fs.readFileSync(file));
}
export function verifyIdentities(prepared, receipt, current) {
  for (const key of ['source', 'artifact', 'harness']) {
    assert(JSON.stringify(receipt.identity[key]) === JSON.stringify(prepared.identity[key]), `Receipt ${key} identity was changed.`);
    assert(JSON.stringify(current[key]) === JSON.stringify(prepared.identity[key]), `${key} changed during acceptance.`);
  }
}

export function prepare(options) {
  assert(!options.slice || ['lifecycle', 'editor'].includes(options.slice), '--slice must be lifecycle or editor.');
  assert(/^[0-9a-f]{40}$/.test(options['expected-head'] ?? ''), '--expected-head must be an exact SHA.');
  assert(/^\d+\.\d+\.\d+\.\d+$/.test(options['edge-version'] ?? ''), '--edge-version is required.');
  const profile = validateProfile(options.profile ?? '', process.env.LOCALAPPDATA);
  noLinks(profile, process.env.LOCALAPPDATA);
  const identity = { source: sourceIdentity(options['expected-head']), artifact: artifactIdentity(), harness: harnessIdentity() };
  const runId = `typing-edge-${new Date().toISOString().replace(/[-:.]/g, '')}-${randomUUID().slice(0, 8)}`;
  const runDir = path.join(ROOT, 'artifacts/evidence', runId);
  for (const directory of [path.join(ROOT, 'artifacts'), path.join(ROOT, 'artifacts/evidence')]) {
    if (!fs.existsSync(directory)) fs.mkdirSync(directory);
    noLinks(directory, ROOT);
  }
  fs.mkdirSync(runDir);
  noLinks(runDir, ROOT);
  const bundle = { runId, runDir, slice: options.slice ?? 'lifecycle', identity, expected: { profilePath: profile, edgeVersion: options['edge-version'] },
    extensionPath: path.join(ROOT, 'extension/edge/dist'), screenshotPath: path.join(runDir, 'popup.png'),
    coreSource: fs.readFileSync(path.join(HERE, 'edge-lifecycle.cjs'), 'utf8'),
    bridgeSource: fs.readFileSync(path.join(HERE, 'codex-edge-bridge.cjs'), 'utf8'),
    editorSource: fs.readFileSync(path.join(HERE, 'edge-editor.cjs'), 'utf8'),
    providerSource: fs.readFileSync(path.join(HERE, 'synthetic-provider.cjs'), 'utf8') };
  fs.writeFileSync(path.join(runDir, 'prepared.json'), JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx' });
  return bundle;
}
export function finalize(runDir) {
  const parent = path.join(ROOT, 'artifacts/evidence');
  assert(path.dirname(path.resolve(runDir)) === path.resolve(parent) && /^typing-edge-[a-zA-Z0-9-]+$/.test(path.basename(runDir)), 'Unexpected evidence run directory.');
  noLinks(runDir, ROOT);
  const prepared = JSON.parse(fs.readFileSync(path.join(runDir, 'prepared.json'), 'utf8'));
  let receipt, collectionError = null;
  try {
    receipt = JSON.parse(fs.readFileSync(path.join(runDir, 'pending.json'), 'utf8'));
    validateReceipt(receipt);
    assert(receipt.schemaVersion === (prepared.slice === 'editor' ? 2 : 1), 'Receipt slice differs from prepared scope.');
    assert(receipt.runId === prepared.runId && receipt.identity.source?.head === prepared.identity.source.head, 'Receipt/run identity mismatch.');
  } catch (error) {
    collectionError = error;
    receipt = lifecycle.createReceipt(prepared.identity, prepared.runId, undefined, prepared.slice);
    receipt.completedAt = new Date().toISOString();
  }
  try {
    if (collectionError) throw collectionError;
    const current = { source: sourceIdentity(prepared.identity.source.head), artifact: artifactIdentity(), harness: harnessIdentity() };
    verifyIdentities(prepared, receipt, current);
    for (const item of receipt.evidence) {
      assert(item.name === 'popup.png', 'Unexpected evidence artifact.');
      const info = fileIdentity(path.join(runDir, item.name), item.name);
      assert(fs.readFileSync(path.join(runDir, item.name)).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), 'Screenshot is not a PNG.');
      item.sha256 = info.sha256; item.bytes = info.bytes;
    }
    receipt.checks.evidence_finalization = { status: 'PASS', code: 'identity_reverified', message: '', details: { unchanged: true } };
  } catch (error) {
    receipt.checks.evidence_finalization = { status: 'FAIL', code: 'finalization_failed', message: error.message.slice(0, 512), details: null };
  }
  receipt.finalizedAt = new Date().toISOString(); receipt.status = lifecycle.overall(receipt);
  const receiptPath = path.join(runDir, 'receipt.json');
  const sha256 = writeReceipt(receiptPath, receipt);
  return { status: receipt.status, receiptPath, sha256, sourceHead: receipt.identity.source?.head,
    checks: Object.fromEntries(Object.entries(receipt.checks).map(([id, check]) => [id, check.status])),
    ...(receipt.editorChecks ? {editorChecks:Object.fromEntries(Object.entries(receipt.editorChecks).map(([id, check]) => [id, check.status]))} : {}) };
}

function main() {
  const [command, ...args] = process.argv.slice(2), options = {};
  assert(args.length % 2 === 0, 'Arguments must be --name value pairs.');
  for (let i = 0; i < args.length; i += 2) {
    assert(['--expected-head', '--edge-version', '--profile', '--run-dir', '--slice'].includes(args[i]) && args[i + 1], 'Unknown or missing argument.');
    assert(!Object.hasOwn(options, args[i].slice(2)), 'Duplicate argument.');
    options[args[i].slice(2)] = args[i + 1];
  }
  const result = command === 'prepare' ? prepare(options) : command === 'finalize' ? finalize(options['run-dir']) : null;
  assert(result, 'Use prepare or finalize; see tests/browser/README.md.');
  process.stdout.write(JSON.stringify(result) + '\n');
  if (command === 'finalize' && result.status !== 'PASS') process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    const sliceAt = process.argv.indexOf('--slice');
    const receipt = lifecycle.createReceipt({ source: null, artifact: null, harness: harnessIdentity() }, `typing-edge-preflight-${randomUUID()}`, undefined,
      sliceAt >= 0 ? process.argv[sliceAt + 1] : 'lifecycle');
    const finalizing = process.argv[2] === 'finalize';
    receipt.checks[finalizing ? 'evidence_finalization' : 'source_identity'] = {
      status: finalizing ? 'FAIL' : 'BLOCKED', code: finalizing ? 'finalization_exception' : 'local_preflight',
      message: error.message.slice(0, 512), details: null };
    receipt.completedAt = new Date().toISOString(); receipt.status = lifecycle.overall(receipt);
    process.stdout.write(JSON.stringify(receipt) + '\n'); process.exitCode = 1;
  }
}
