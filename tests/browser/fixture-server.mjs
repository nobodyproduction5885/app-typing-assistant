import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {createFixtureServer} from '../../tools/serve-fixture.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HERE = fileURLToPath(import.meta.url);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data) + '\n', {flag:'wx'});
function checkedDirectory(directory) {
  const dir = path.resolve(directory), parent = path.join(ROOT, 'artifacts/evidence');
  if (path.dirname(dir) !== parent || !/^typing-edge-[\w-]+$/.test(path.basename(dir))) throw Error('Unexpected fixture lease directory.');
  for (let p = dir;; p = path.dirname(p)) {
    if (fs.lstatSync(p).isSymbolicLink()) throw Error('Fixture lease paths cannot traverse links.');
    if (p === path.resolve(ROOT)) break;
  }
  const prepared = read(path.join(dir, 'prepared.json'));
  if (prepared.runId !== path.basename(dir) || prepared.slice !== 'editor') throw Error('Fixture run identity mismatch.');
  return dir;
}
export function released(port) {
  return new Promise(resolve => {
    const probe = createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}
export async function serve(directory, lease, lifetime = 20 * 60 * 1000) {
  const {server, counts} = createFixtureServer();
  let stopping = false, poll, expiry;
  const finish = async reason => {
    if (stopping) return;
    stopping = true; clearInterval(poll); clearTimeout(expiry);
    const port = server.address()?.port;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    write(path.join(directory, 'fixture-closed.json'), {...lease, reason, port, closed:true, counts:{...counts}});
  };
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  poll = setInterval(() => {
    const file = path.join(directory, 'fixture-stop.json');
    if (fs.existsSync(file)) {
      try { const request = read(file); if (request.runId === lease.runId && request.nonce === lease.nonce) void finish('requested'); } catch { /* Incomplete request: wait for the next bounded poll. */ }
    }
  }, 100);
  expiry = setTimeout(() => void finish('lease_expired'), lifetime);
  try { write(path.join(directory, 'fixture-ready.json'), {...lease, pid:process.pid, origin:`http://127.0.0.1:${port}`, port}); }
  catch (error) { await finish('initialization_failed'); throw error; }
  return {finish};
}
export async function start(directory) {
  const dir = checkedDirectory(directory);
  const lease = {runId:path.basename(dir), nonce:randomUUID()};
  write(path.join(dir, 'fixture-lease.json'), lease);
  const log = fs.openSync(path.join(dir, 'fixture-server.log'), 'wx');
  const child = spawn(process.execPath, [HERE, 'serve', dir], {cwd:ROOT, windowsHide:true, detached:true, stdio:['ignore',log,log]});
  fs.closeSync(log); child.unref();
  let launchError = false;
  child.on('error', () => { launchError = true; });
  for (let i = 0; i < 50; i++) {
    const ready = path.join(dir, 'fixture-ready.json');
    if (fs.existsSync(ready)) {
      const result = read(ready);
      if (result.pid !== child.pid || result.runId !== lease.runId || result.nonce !== lease.nonce) throw Error('Fixture child ownership mismatch.');
      return result;
    }
    if (launchError) break;
    await sleep(100);
  }
  // Signal only this lease, including a late child. Never kill a PID or an existing listener.
  write(path.join(dir, 'fixture-stop.json'), lease);
  throw Error('Fixture server readiness was not confirmed; owned lease shutdown requested.');
}
export async function stop(directory) {
  const dir = checkedDirectory(directory), lease = read(path.join(dir, 'fixture-lease.json'));
  const readyFile = path.join(dir, 'fixture-ready.json');
  if (!fs.existsSync(path.join(dir, 'fixture-stop.json'))) write(path.join(dir, 'fixture-stop.json'), lease);
  for (let i = 0; i < 60; i++) {
    const closedFile = path.join(dir, 'fixture-closed.json');
    if (fs.existsSync(closedFile) && fs.existsSync(readyFile)) {
      const closed = read(closedFile), ready = read(readyFile);
      if (closed.nonce !== lease.nonce || closed.runId !== lease.runId || ready.nonce !== lease.nonce || closed.port !== ready.port) throw Error('Fixture shutdown identity mismatch.');
      const portReleased = await released(ready.port);
      return {closed:closed.closed, reason:closed.reason, portReleased, counts:closed.counts, pid:ready.pid};
    }
    await sleep(100);
  }
  throw Error('Fixture shutdown acknowledgement missing; lease expiry remains armed.');
}
if (process.argv[1] && path.resolve(process.argv[1]) === HERE) {
  const [command, directory] = process.argv.slice(2);
  try {
    if (command === 'serve') await serve(checkedDirectory(directory), read(path.join(directory, 'fixture-lease.json')));
    else if (command === 'start' || command === 'stop') console.log(JSON.stringify(await (command === 'start' ? start : stop)(directory)));
    else throw Error('Use start or stop with the prepared run directory.');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
