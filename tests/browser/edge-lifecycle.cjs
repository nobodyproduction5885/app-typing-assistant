'use strict';

// App-specific control logic. No filesystem, browser launcher, or production hooks.
// The same module runs under node:test and the Codex functions tool bridge.
const VERSION = '1.1.0';
const SERVER = 'typing-edge-devtools';
const CHECKS = [
  'source_identity', 'artifact_identity', 'harness_identity', 'browser_identity',
  'install_extension', 'extension_identity', 'reload_extension', 'worker_inspection',
  'trigger_extension_action', 'popup_inspection', 'worker_diagnostics',
  'popup_diagnostics', 'host_permissions', 'cleanup', 'evidence_finalization',
];
const STATUSES = ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN'];
const EDITOR_CHECKS = ['fixture_server', 'fixture_page', 'synthetic_origin', 'content_activation',
  'candidate_presentation', 'forward_cycle', 'backward_cycle', 'tab_acceptance', 'undo', 'dismissal',
  'tab_invalidation', 'navigation_invalidation', 'fixture_reload', 'no_enter', 'no_submission',
  'origin_revocation', 'provider_cleanup', 'server_cleanup'];
const REQUIRED_TOOLS = ['list_pages', 'new_page', 'evaluate_script', 'install_extension',
  'list_extensions', 'reload_extension', 'select_page', 'trigger_extension_action',
  'take_snapshot', 'take_screenshot', 'list_console_messages', 'close_page'];
const LIMITS = { discoveryAttempts: 6, consoleMessages: 20, messageChars: 512, toolTextChars: 65536, toolCalls: 100 };

class Stop extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
function requireThat(condition, code, message, status = 'FAIL') {
  if (!condition) throw new Stop(status, code, message);
}
function overall(receipt) {
  const values = [...Object.values(receipt.checks), ...Object.values(receipt.editorChecks ?? {})].map(c => c.status);
  return ['FAIL', 'BLOCKED', 'NOT_RUN'].find(s => values.includes(s)) ?? 'PASS';
}
function createReceipt(identity, runId, startedAt = new Date().toISOString(), slice = 'lifecycle') {
  const receipt = {
    schemaVersion: 1, scope: 'typing-assistant-edge-lifecycle', runId,
    startedAt, completedAt: null, finalizedAt: null, status: 'NOT_RUN',
    identity: { ...identity, browser: null, extension: null },
    checks: Object.fromEntries(CHECKS.map(id => [id, { status: 'NOT_RUN', code: 'not_reached', message: '', details: null }])),
    observations: { worker: null, popup: null, auxiliaryPages: [], diagnostics: { worker: null, popup: null },
      grantedOrigins: null, lifecycle: { windowId: null, closeAcknowledged: false, ownershipVerified: false } },
    outOfScope: Object.fromEntries(['native_messaging', 'registry', 'site_grants', 'startup',
      'native_windows_acceptance', 'editor_journeys', 'browser_restart', 'os_process_exit'].map(id => [id, 'NOT_RUN'])),
    toolCalls: [], evidence: [],
  };
  if (slice === 'editor') {
    receipt.schemaVersion = 2; receipt.scope = 'typing-assistant-edge-editor';
    receipt.editorChecks = Object.fromEntries(EDITOR_CHECKS.map(id => [id, {status:'NOT_RUN',code:'not_reached',message:'',details:null}]));
    receipt.editor = {provider:'synthetic-native-port',fixture:null,documents:[],failureDiagnostics:null,reload:null,revoked:false,providerRestored:false};
    delete receipt.outOfScope.editor_journeys; delete receipt.outOfScope.site_grants;
    receipt.outOfScope.real_site_grants = 'NOT_RUN';
    receipt.outOfScope.native_candidate_ui = 'NOT_RUN';
  }
  return receipt;
}

function toolText(result) {
  requireThat(result && Array.isArray(result.content), 'tool_response', 'Missing MCP content.', 'BLOCKED');
  const value = result.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  requireThat(value.length <= LIMITS.toolTextChars, 'tool_response_bound', 'MCP text exceeds the evidence bound.', 'BLOCKED');
  requireThat(!result.isError, 'mcp_error', value.slice(0, LIMITS.messageChars), 'BLOCKED');
  return value;
}
function evaluated(text) {
  const match = text.match(/```json\s*([\s\S]*?)\s*```/);
  requireThat(match, 'evaluation_format', 'MCP evaluation did not return a JSON result.', 'BLOCKED');
  try { return JSON.parse(match[1]); }
  catch { throw new Stop('BLOCKED', 'evaluation_json', 'Invalid MCP evaluation JSON.'); }
}
function pagesFrom(text) {
  const pages = [], workers = [];
  for (const line of text.split('\n')) {
    const worker = line.match(/^(sw-\d+): (chrome-extension:\/\/[^\s]+)\s*$/);
    if (worker) { workers.push({ id: worker[1], url: worker[2] }); continue; }
    const page = line.match(/^(\d+): (.+?)(?: \[selected\])?$/);
    if (page) {
      const url = page[2].match(/\(([^()]+:\/\/[^()]+)\)$/)?.[1] ?? page[2];
      pages.push({ id: Number(page[1]), url, selected: line.endsWith('[selected]') });
    }
  }
  requireThat(text.includes('## Pages'), 'page_list_format', 'Unrecognized MCP page listing.', 'BLOCKED');
  return { pages, workers };
}

// Handles are usable only in the generation in which list_pages discovered them.
// Retired worker IDs are tombstones, never reusable handles: MCP may list them again.
class Targets {
  constructor() { this.generation = 0; this.pages = []; this.workers = []; this.retiredWorkers = new Set(); }
  discover(text) {
    const found = pagesFrom(text);
    this.pages = found.pages.map(p => ({ ...p, kind: 'page', generation: this.generation }));
    this.workers = found.workers.filter(w => !this.retiredWorkers.has(w.id))
      .map(w => ({ ...w, kind: 'worker', generation: this.generation }));
    return this;
  }
  invalidate() {
    for (const w of this.workers) this.retiredWorkers.add(w.id);
    this.generation++; this.pages = []; this.workers = [];
  }
  args(handle) {
    requireThat(handle && handle.generation === this.generation, 'stale_target', 'A target crossed an extension reload.');
    const current = (handle.kind === 'worker' ? this.workers : this.pages).some(h => h.id === handle.id && h.url === handle.url);
    requireThat(current, 'undiscovered_target', 'Target was not present in the latest discovery.', 'BLOCKED');
    return handle.kind === 'worker' ? { serviceWorkerId: handle.id } : { pageId: handle.id };
  }
}
function normalizedPath(value) { return String(value).replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase(); }
function browserFrom(text, expected) {
  // innerText uses tab-separated fields; accessibility snapshots insert colons.
  const version = text.match(/Microsoft Edge\s*:?\s*(\d+\.\d+\.\d+\.\d+)/)?.[1];
  const profilePath = text.match(/Profile path\s*:?\s*([^\r\n]+)/)?.[1]?.trim();
  const executable = text.match(/Executable path\s*:?\s*([^\r\n]+)/)?.[1]?.trim();
  requireThat(version && profilePath && executable, 'browser_identity_format', 'Cannot read Edge version/profile/executable.', 'BLOCKED');
  requireThat(normalizedPath(profilePath) === normalizedPath(expected.profilePath + '\\Default'),
    'profile_mismatch', 'Edge is not using the explicitly selected isolated acceptance profile.', 'BLOCKED');
  requireThat(version === expected.edgeVersion, 'browser_version_mismatch', `Expected Edge ${expected.edgeVersion}; observed ${version}.`, 'BLOCKED');
  requireThat(/\\Microsoft\\Edge\\Application\\msedge\.exe$/i.test(executable) && text.includes('--remote-debugging-pipe'),
    'browser_transport', 'Expected MCP pipe-launched Microsoft Edge.', 'BLOCKED');
  return { version, profilePath, executable, transport: 'remote-debugging-pipe' };
}
function diagnosticsFrom(text) {
  if (text.includes('<no console messages found>')) return { messages: [], truncated: false };
  const messages = [];
  for (const line of text.split('\n')) {
    const match = line.match(/^msgid=(\d+) \[([^\]]+)\] (.*)$/);
    if (match) messages.push({ id: Number(match[1]), type: match[2], text: match[3].slice(0, LIMITS.messageChars) });
  }
  requireThat(messages.length > 0, 'console_format', 'Unrecognized nonempty console response.', 'BLOCKED');
  const truncated = messages.length > LIMITS.consoleMessages || /next page|has more|more messages/i.test(text);
  return { messages: messages.slice(0, LIMITS.consoleMessages), truncated };
}

const SCRIPTS = {
  browser: '() => ({text: document.body.innerText.split("Variations Source")[0]})',
  worker: `async () => ({url:self.location.href,extensionId:chrome.runtime.id,
    isServiceWorker:self instanceof ServiceWorkerGlobalScope,state:self.registration.active?.state ?? null,
    manifest:chrome.runtime.getManifest(),permissions:await chrome.permissions.getAll()})`,
  popup: `async () => {
    const isActionPopup=chrome.extension.getViews({type:'popup'}).includes(window);
    if(!isActionPopup)return {isActionPopup:false,url:location.href};
    return {isActionPopup:true,url:location.href,visibility:document.visibilityState,readyState:document.readyState,
      width:document.body.getBoundingClientRect().width,height:document.body.getBoundingClientRect().height,
      statusText:document.getElementById('status')?.innerText ?? null,
      extensionId:document.getElementById('extensionId')?.innerText ?? null,
      connection:await chrome.runtime.sendMessage({type:'status'}),permissions:await chrome.permissions.getAll()};
  }`,
  windows: 'async () => (await chrome.windows.getAll({populate:true})).map(w=>({id:w.id,type:w.type,tabCount:w.tabs?.length ?? 0}))',
};

async function run(bundle, { callTool, editor, progress = () => {}, pause = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const receipt = createReceipt(bundle.identity, bundle.runId, undefined, bundle.slice);
  const targets = new Targets();
  let extensionId = null, worker = null, popup = null, isolated = false, initialBlank = false, actionRequested = false;
  // Ownership IDs survive as a ledger only; all control handles must be rediscovered.
  const ownedPageIds = new Set();
  const actionPopupIds = new Set();
  const set = (id, status, code, message = '', details = null) => {
    receipt.checks[id] = { status, code, message: String(message).slice(0, LIMITS.messageChars), details };
    progress({ check: id, status, code });
  };
  async function step(id, fn) {
    try { const details = await fn(); set(id, 'PASS', 'verified', '', details ?? null); return true; }
    catch (error) { set(id, error.status ?? 'BLOCKED', error.code ?? 'transport_exception', error.message); return false; }
  }
  async function call(name, args = {}) {
    requireThat([...REQUIRED_TOOLS, ...(editor ? ['click', 'press_key', 'type_text', 'navigate_page'] : [])].includes(name), 'tool_not_allowed', 'Tool is outside this acceptance slice.');
    requireThat(receipt.toolCalls.length < (editor ? 300 : LIMITS.toolCalls), 'call_bound', 'Tool call budget exhausted.', 'BLOCKED');
    const entry = { name, generation: targets.generation, pageId: args.pageId ?? null,
      serviceWorkerId: args.serviceWorkerId ?? null, status: 'BLOCKED', elapsedMs: 0 };
    receipt.toolCalls.push(entry);
    const start = Date.now();
    try { const text = toolText(await callTool(name, args)); entry.status = 'PASS'; return text; }
    finally { entry.elapsedMs = Date.now() - start; }
  }
  const discover = async () => targets.discover(await call('list_pages'));
  const evaluate = async (handle, script) => evaluated(await call('evaluate_script', { ...targets.args(handle), function: script, waitForStableDom: false }));
  const blank = () => targets.pages.find(p => ownedPageIds.has(p.id) && p.url === 'about:blank');
  const workerUrl = () => `chrome-extension://${extensionId}/worker.js`;
  const popupUrl = () => `chrome-extension://${extensionId}/popup.html`;
  async function findWorker() {
    for (let attempt = 0; attempt < LIMITS.discoveryAttempts; attempt++) {
      await discover();
      const matches = targets.workers.filter(w => w.url === workerUrl());
      requireThat(matches.length <= 1, 'ambiguous_worker', 'Multiple fresh workers match the extension.', 'BLOCKED');
      if (matches.length === 1) return matches[0];
      if (attempt + 1 < LIMITS.discoveryAttempts) await pause(1000);
    }
    throw new Stop('BLOCKED', 'worker_not_discovered', 'No fresh worker appeared within the discovery bound.');
  }
  async function readDiagnostics(kind, handle) {
    const args = { pageId: kind === 'worker' ? targets.args(blank()).pageId : targets.args(handle).pageId,
      pageSize: LIMITS.consoleMessages + 1, includePreservedMessages: true, includeStackTraces: false };
    if (kind === 'worker') args.serviceWorkerId = targets.args(handle).serviceWorkerId;
    const data = diagnosticsFrom(await call('list_console_messages', args));
    if (editor) for (const message of data.messages) message.text = '[redacted in editor slice]';
    receipt.observations.diagnostics[kind] = data;
    requireThat(!data.truncated, 'diagnostic_limit', 'Console exceeds the bounded capture; absence of errors is unproven.', 'BLOCKED');
    requireThat(!data.messages.some(m => /^(error|assert|issue)$/.test(m.type)), 'console_error', `${kind} emitted error diagnostics.`);
    return { captured: data.messages.length };
  }
  try {
    for (const id of ['source_identity', 'artifact_identity', 'harness_identity']) set(id, 'PASS', 'local_preflight');
    if (!await step('browser_identity', async () => {
      await discover();
      requireThat(targets.pages.length === 1 && targets.pages[0].url === 'about:blank',
        'session_in_use', 'MCP session must start with exactly one blank tab; existing pages are preserved.', 'BLOCKED');
      initialBlank = true; ownedPageIds.add(targets.pages[0].id);
      const result = pagesFrom(await call('new_page', { url: 'edge://version', background: true }));
      const created = result.pages.find(p => p.selected && p.url === 'edge://version/');
      requireThat(created, 'version_page', 'Version page was not identified.', 'BLOCKED');
      ownedPageIds.add(created.id);
      await discover();
      const info = await evaluate(targets.pages.find(p => p.id === created.id), SCRIPTS.browser);
      receipt.identity.browser = browserFrom(info.text, bundle.expected);
      isolated = true;
      return receipt.identity.browser;
    })) return receipt;
    if (!await step('install_extension', async () => {
      const text = await call('install_extension', { path: bundle.extensionPath });
      extensionId = text.match(/Extension installed\. Id: ([a-p]{32})/)?.[1];
      requireThat(extensionId, 'install_identity', 'Install did not return an extension ID.', 'BLOCKED');
      return { extensionId };
    })) return receipt;
    if (!await step('extension_identity', async () => {
      const text = await call('list_extensions');
      const entries = [...text.matchAll(/^id=([a-p]{32}) "(.+)" v(\S+) (Enabled|Disabled)$/gm)];
      requireThat(entries.length === 1, 'unexpected_extensions', 'Acceptance profile must contain only this unpacked extension.', 'BLOCKED');
      const entry = entries[0];
      requireThat(entry[1] === extensionId && entry[2] === bundle.identity.artifact.name &&
        entry[3] === bundle.identity.artifact.version && entry[4] === 'Enabled', 'extension_mismatch', 'Installed identity differs from the artifact.');
      receipt.identity.extension = { id: extensionId, name: entry[2], version: entry[3], enabled: true };
      return receipt.identity.extension;
    })) return receipt;
    if (!await step('reload_extension', async () => {
      // Installation can return before MCP announces the old worker. An empty
      // baseline makes a late old target look new after reload. Require a stable,
      // nonempty pre-reload inventory; keep IDs solely as exclusion tombstones.
      let previous = '', established = false;
      for (let attempt = 0; attempt < LIMITS.discoveryAttempts; attempt++) {
        await discover();
        const ids = targets.workers.filter(w => w.url === workerUrl()).map(w => w.id).sort().join(',');
        if (ids && ids === previous) { established = true; break; }
        previous = ids;
        if (attempt + 1 < LIMITS.discoveryAttempts) await pause(1000);
      }
      requireThat(established, 'worker_baseline_missing', 'Pre-reload worker inventory never stabilized; reload refused.', 'BLOCKED');
      targets.invalidate(); worker = null; popup = null;
      requireThat((await call('reload_extension', { id: extensionId })).includes('Extension reloaded.'),
        'reload_ack', 'Reload was not acknowledged.', 'BLOCKED');
      worker = await findWorker();
      return { generation: targets.generation, freshWorkerId: worker.id, retiredWorkerIds: [...targets.retiredWorkers] };
    })) return receipt;
    if (!await step('worker_inspection', async () => {
      const data = await evaluate(worker, SCRIPTS.worker);
      receipt.observations.worker = data;
      requireThat(data.url === workerUrl() && data.isServiceWorker && data.state === 'activated' && data.extensionId === extensionId,
        'worker_identity', 'Worker URL, runtime ID, or active state differs.');
      requireThat(data.manifest.name === bundle.identity.artifact.name && data.manifest.version === bundle.identity.artifact.version &&
        data.manifest.manifest_version === 3, 'worker_manifest', 'Worker manifest differs from the tested artifact.');
      requireThat(Array.isArray(data.permissions?.origins) && data.permissions.origins.length === 0,
        'existing_host_grants', 'Existing host grants are outside this first slice.', 'BLOCKED');
      const windows = await evaluate(worker, SCRIPTS.windows);
      requireThat(windows.length === 1 && windows[0].type === 'normal' && windows[0].tabCount === targets.pages.length,
        'window_ownership', 'Cannot establish exclusive ownership of the isolated browser window.', 'BLOCKED');
      receipt.observations.lifecycle = { windowId: windows[0].id, closeAcknowledged: false, ownershipVerified: true };
      return { workerId: worker.id, url: data.url, state: data.state };
    })) return receipt;
    if (!await step('trigger_extension_action', async () => {
      await call('select_page', { ...targets.args(blank()), bringToFront: true });
      actionRequested = true;
      requireThat((await call('trigger_extension_action', { id: extensionId })).includes('Extension action triggered'),
        'action_ack', 'Extension action was not acknowledged.', 'BLOCKED');
    })) return receipt;
    if (!await step('popup_inspection', async () => {
      for (let attempt = 0; attempt < LIMITS.discoveryAttempts; attempt++) {
        await discover();
        const candidates = targets.pages.filter(p => p.url === popupUrl());
        const actual = [];
        for (const candidate of candidates) {
          const data = await evaluate(candidate, SCRIPTS.popup);
          if (data.isActionPopup) actual.push({ handle: candidate, data });
          else if (!receipt.observations.auxiliaryPages.includes(candidate.id)) receipt.observations.auxiliaryPages.push(candidate.id);
        }
        requireThat(actual.length <= 1, 'ambiguous_popup', 'Multiple action popup contexts were observed.', 'BLOCKED');
        if (actual.length === 1) {
          popup = actual[0].handle; ownedPageIds.add(popup.id); actionPopupIds.add(popup.id);
          const data = actual[0].data; receipt.observations.popup = data;
          requireThat(data.url === popupUrl() && data.visibility === 'visible' && data.readyState === 'complete' && data.width > 0 && data.height > 0,
            'popup_render', 'Actual action popup is not visibly rendered.');
          requireThat(data.extensionId === extensionId && data.connection?.extensionId === extensionId && data.connection.connected === false &&
            data.statusText === data.connection.status && data.statusText === 'Open the Windows companion, then press Reconnect.',
            'popup_status', 'Popup did not report the expected unconfigured companion state.');
          const snapshot = await call('take_snapshot', targets.args(popup));
          requireThat(snapshot.includes('Typing Assistant') && snapshot.includes(data.statusText) && snapshot.includes(extensionId),
            'popup_snapshot', 'Popup accessibility snapshot does not match the visible state.');
          await call('take_screenshot', { ...targets.args(popup), filePath: bundle.screenshotPath });
          receipt.evidence.push({ name: 'popup.png', sha256: null, bytes: null });
          return { pageId: popup.id, isActionPopup: true, connected: false };
        }
        // MCP 1.10.1 may expose the action target only after an extension page is opened.
        // This page is solely a discovery aid and can never satisfy popup acceptance.
        if (attempt === 1) {
          const opened = pagesFrom(await call('new_page', { url: popupUrl(), background: true }));
          const auxiliary = opened.pages.find(p => p.selected && p.url === popupUrl());
          requireThat(auxiliary, 'auxiliary_identity', 'Discovery-aid page was not identified.', 'BLOCKED');
          ownedPageIds.add(auxiliary.id);
        }
      }
      throw new Stop('BLOCKED', 'actual_popup_missing', 'No actual action popup appeared within the discovery bound.');
    })) return receipt;
    await step('host_permissions', async () => {
      const origins = receipt.observations.popup.permissions?.origins;
      requireThat(Array.isArray(origins) && origins.length === 0, 'host_grants_changed', 'Host grants are not empty.');
      receipt.observations.grantedOrigins = origins;
      return { origins };
    });
    if (editor) {
      // Complete popup diagnostics before fixture focus closes that transient surface.
      if (popup) await step('popup_diagnostics', () => readDiagnostics('popup', popup));
      popup = null;
      await editor.run(bundle, {receipt,targets,call,evaluate,discover,findWorker,pause,progress,
        ownedPageIds,extensionId,blank,getWorker:()=>worker,setWorker:value=>{worker=value;},requireThat,Stop});
    }
  } catch (error) {
    set('browser_identity', error.status ?? 'BLOCKED', error.code ?? 'unexpected_exception', error.message);
  } finally {
    // Diagnostics and cleanup also execute on assertion/transport failure.
    if (worker) await step('worker_diagnostics', () => readDiagnostics('worker', worker));
    if (popup) await step('popup_diagnostics', () => readDiagnostics('popup', popup));
    if (worker && ['mcp_error', 'transport_exception'].includes(receipt.checks.worker_inspection.code))
      targets.retiredWorkers.add(worker.id); // Never evaluate a timed-out handle again during cleanup.
    if (initialBlank) await step('cleanup', async () => {
      await discover();
      if (!isolated) {
        for (const page of targets.pages.filter(p => ownedPageIds.has(p.id) && p.url === 'edge://version/'))
          await call('close_page', targets.args(page));
        throw new Stop('BLOCKED', 'unverified_profile_preserved', 'Only the diagnostic page was closed; unverified profile preserved.');
      }
      for (const page of targets.pages.filter(p => !ownedPageIds.has(p.id))) {
        if (actionRequested && page.url === popupUrl() && (await evaluate(page, SCRIPTS.popup)).isActionPopup) {
          ownedPageIds.add(page.id); actionPopupIds.add(page.id);
        } else throw new Stop('BLOCKED', 'foreign_page_preserved', 'An unowned page appeared; window close refused.');
      }
      const cleanupWorkers = targets.workers.filter(w => w.url === workerUrl());
      requireThat(cleanupWorkers.length <= 1, 'cleanup_worker_ambiguous', 'Multiple workers remain; shutdown authority is uncertain.', 'BLOCKED');
      worker = cleanupWorkers[0] ?? null;
      if (!worker) {
        for (const page of [...targets.pages].filter(p => ownedPageIds.has(p.id) && p.url !== 'about:blank'))
          await call('close_page', targets.args(page));
        throw new Stop('BLOCKED', 'cleanup_worker_missing', 'Owned pages closed; no worker API available to confirm window shutdown.');
      }
      const windows = await evaluate(worker, SCRIPTS.windows);
      requireThat(windows.length === 1 && windows[0].type === 'normal', 'cleanup_window_ownership', 'Browser window ownership is ambiguous.', 'BLOCKED');
      const prior = receipt.observations.lifecycle.windowId;
      requireThat(prior === null || windows[0].id === prior, 'cleanup_window_changed', 'Browser window changed during the run.', 'BLOCKED');
      const windowId = windows[0].id;
      // Revalidate inside the browser immediately before the only window mutation.
      const result = await evaluate(worker, `async () => {
        const windows=await chrome.windows.getAll({populate:true});
        if(windows.length!==1 || windows[0].id!==${windowId} || windows[0].tabs.length!==${targets.pages.filter(p => !actionPopupIds.has(p.id)).length})
          return {closed:false};
        await chrome.windows.remove(${windowId}); return {closed:true,windowId:${windowId}};
      }`);
      requireThat(result.closed === true && result.windowId === windowId, 'window_close_unconfirmed', 'Browser API did not confirm the owned window close.', 'BLOCKED');
      receipt.observations.lifecycle = { windowId, closeAcknowledged: true, ownershipVerified: true };
      return { windowId, browserApiAcknowledged: true, osProcessExit: 'NOT_RUN' };
    });
    receipt.completedAt = new Date().toISOString(); receipt.status = overall(receipt);
  }
  return receipt;
}

module.exports = { VERSION, SERVER, CHECKS, EDITOR_CHECKS, STATUSES, REQUIRED_TOOLS, LIMITS, Stop, Targets,
  createReceipt, overall, toolText, pagesFrom, evaluated, browserFrom, diagnosticsFrom, run };
