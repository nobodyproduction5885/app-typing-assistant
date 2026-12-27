import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {randomUUID,webcrypto} from 'node:crypto';
import core from './edge-lifecycle.cjs';
import editor from './edge-editor.cjs';
import provider from './synthetic-provider.cjs';
import bridge from './codex-edge-bridge.cjs';
import {ROOT,validateReceipt,finalize} from './edge-acceptance.mjs';
import {createFixtureServer} from '../../tools/serve-fixture.mjs';
import {serve,start,stop,released} from './fixture-server.mjs';

const id='gbojmgeefjblohjnnkafemfnfnijjlno', origin='http://127.0.0.1:32109', url=origin+'/';
const workerUrl=`chrome-extension://${id}/worker.js`,popupUrl=`chrome-extension://${id}/popup.html`;
const providerSource=fs.readFileSync(new URL('./synthetic-provider.cjs',import.meta.url),'utf8');
const identity={source:{repository:'Nobodyworld/app-typing-assistant',root:ROOT,branch:'build/initial-windows-stabilization',head:'a'.repeat(40),clean:true},
  artifact:{name:'Typing Assistant — local completion',version:'0.1.0',manifestVersion:3,files:[],sha256:'b'.repeat(64)},
  harness:{version:core.VERSION,nodeVersion:process.version,server:core.SERVER,expectedMcpPackage:'chrome-devtools-mcp@1.10.1',files:[],sha256:'c'.repeat(64)}};
function fake(options={}) {
  const bundle={slice:'editor',runId:'typing-edge-test',identity,providerSource,fixture:{origin,pid:77}};
  const receipt=core.createReceipt(identity,bundle.runId,undefined,'editor');
  const targets=new core.Targets(),pages=new Map([[1,'about:blank']]),calls=[];
  let workerNumber=1,worker,grant=false,active=3,document=1,held=false,original=false,accepted=false,trace=[];
  let counts={enters:0,submissions:0,undoInputs:0,keyEvents:0},state;
  const resetProvider=()=>{state={observations:0,presentations:0,observedFixtureToken:false,index:0,violations:0,forward:0,backward:0,accepts:0,confirmed:0,unknown:0,cancels:0,rejected:0,held:false};};resetProvider();
  const discover=async()=>targets.discover('## Pages\n'+[...pages].map(([i,u])=>`${i}: ${u}`).join('\n')+`\n## Extension Service Workers\nsw-1: ${workerUrl}\n`+(workerNumber>1?`sw-${workerNumber}: ${workerUrl}\n`:''));
  const own=new Set([1]);
  const call=async(name,args)=>{
    calls.push({name,args,generation:targets.generation});
    if(name==='new_page'){const n=args.url===url?3:5;pages.set(n,args.url);active=n;trace.push({event:'cancel',reason:'blur'});state.cancels++;return '## Pages\n'+n+': '+args.url;}
    if(name==='select_page'){active=args.pageId;return '';}
    if(name==='trigger_extension_action'){pages.set(4,popupUrl);return '';}
    if(name==='take_snapshot')return args.pageId===4?'uid=4_1 button "Enable site"':'uid=3_1 textbox "Textarea A"';
    if(name==='click'){if(args.pageId===4)grant=!options.noGrant;else active=3;return '';}
    if(name==='type_text'){original=true;accepted=false;state.observations++;state.presentations++;state.observedFixtureToken=true;state.index=0;trace.push({event:'present',decision:'accepted'});return '';}
    if(name==='press_key'){
      counts.keyEvents++;
      if(args.key==='Shift+Space'){state.forward++;state.index=1;if(options.enter)counts.enters++;}
      if(args.key==='Control+Shift+Space'){state.backward++;state.index=0;}
      if(args.key==='Tab'){state.accepts++;if(held)state.held=true;else{state.confirmed++;original=false;accepted=!options.badApply;}}
      if(args.key==='Control+z'){accepted=false;original=true;counts.undoInputs++;}
      if(args.key==='Escape'){state.cancels++;trace.push({event:'key',action:'dismiss',decision:'intercepted'});}
      return '';
    }
    if(name==='navigate_page'){document++;original=false;accepted=false;trace=[];counts={enters:0,submissions:0,undoInputs:0,keyEvents:0};return '';}
    if(name==='reload_extension'){
      assert.equal(targets.pages.length,0,'Pages must be invalidated before reload');
      assert.equal(targets.workers.length,0,'Workers must be invalidated before reload');
      assert.equal(worker,null,'Caller must release worker before reload');
      if(options.reloadFailure)throw Error('Synthetic reload transport failure');
      workerNumber++;return 'Extension reloaded.';
    }
    assert.fail('Unexpected tool '+name);
  };
  const evaluate=async(handle,script)=>{
    targets.args(handle);calls.push({name:'evaluate_script',handle:{...handle},generation:targets.generation});
    if(script.includes('function installProvider')){resetProvider();return {installed:true,origin};}
    if(script.includes('const installed=globalThis.__typingInstalled'))return {tabId:31,probe:{installed:!options.noActivation,diagnostics:true,extensionId:id},scripts:[{id:'typing-enabled',matches:[origin+'/*'],js:['content.js'],world:'ISOLATED'}]};
    if(script.includes('func:function adapterProbe'))return {installed:true,events:structuredClone(trace)};
    if(script.includes('fixtureVersion:'))return {fixtureVersion:1,documentId:'doc-'+document,counts:{...counts},original,accepted,empty:!original&&!accepted,focused:active===3};
    if(script.includes("document.querySelector('#first').value=''")){
      if(options.failSeedReset)throw new core.Stop('BLOCKED','mcp_error','Protocol error: Target closed; PRIVATE EDITOR CONTENT');
      original=false;accepted=false;return {reset:true};
    }
    if(script.includes('getViews'))return {actual:true,origin};
    if(script.includes('typing-acceptance-permission'))return {observing:true};
    if(script.includes('permissions.remove')){grant=false;return {origins:[],settings:[],scripts:[]};}
    if(script.includes('permissions:await chrome.permissions.getAll'))return {permissions:{origins:[]},settings:{}};
    if(script.includes('chrome.permissions.getAll'))return {origins:grant?[origin+'/*']:[]};
    if(script.includes('__typingSynthetic.hold')){held=true;return {held:true};}
    if(script.includes('__typingSynthetic.release')){held=false;if(active!==3)state.rejected++;state.held=false;return {released:true};}
    if(script.includes('__typingSynthetic.dispose'))return {restored:true};
    if(script.includes('__typingSynthetic.read'))return {...state};
    assert.fail('Unexpected script '+script.slice(0,100));
  };
  const ctx={receipt,targets,call,evaluate,discover,findWorker:async()=>{await discover();return targets.workers.find(w=>w.id===`sw-${workerNumber}`);},
    pause:async()=>{},progress:()=>{},ownedPageIds:own,extensionId:id,getWorker:()=>worker,setWorker:w=>{worker=w;},
    requireThat:(ok,code,message,status='FAIL')=>{if(!ok)throw new core.Stop(status,code,message);},Stop:core.Stop};
  return {receipt,calls,run:async()=>{await discover();worker=targets.workers[0];await editor.run(bundle,ctx);receipt.status=core.overall(receipt);validateReceipt(receipt);return receipt;}};
}
test('editor journeys use trusted chords and rediscover every target after reload',async()=>{
  const f=fake(),r=await f.run();
  for(const key of core.EDITOR_CHECKS.filter(k=>k!=='server_cleanup'))assert.equal(r.editorChecks[key].status,'PASS',key);
  assert.equal(r.status,'NOT_RUN','Lifecycle and server finalization cannot be inferred from editor success');
  assert.equal(r.editor.reload.freshWorkerId,'sw-2');
  const at=f.calls.findIndex(c=>c.name==='reload_extension');
  for(const c of f.calls.slice(at+1).filter(c=>c.handle))assert.equal(c.handle.generation,1);
  assert.ok(f.calls.every(c=>c.args?.key!=='Enter'));
  assert.equal(r.editor.documents.length,3);
});
test('MCP fixture setup failure records safe phase/category and does not replay an uncertain evaluation',async()=>{
  const f=fake({failSeedReset:true}),r=await f.run(),failure=r.editorChecks.candidate_presentation;
  assert.equal(failure.status,'BLOCKED');assert.equal(failure.code,'mcp_error');
  assert.equal(failure.details.phase,'fixture_reset');assert.equal(failure.details.errorClass,'target_closed');
  assert.equal(r.editorChecks.forward_cycle.status,'NOT_RUN');
  assert.equal(r.editorChecks.origin_revocation.status,'PASS');
  assert.equal(r.editorChecks.provider_cleanup.status,'PASS');
  assert.equal(f.calls.filter(c=>c.name==='evaluate_script'&&c.handle.kind==='page'&&c.handle.url===url).length,2);
  assert.ok(!JSON.stringify(r).includes('PRIVATE EDITOR CONTENT'));
});
test('content activation failure blocks downstream journeys and still revokes/restores',async()=>{
  const r=await fake({noActivation:true}).run();assert.equal(r.editorChecks.content_activation.status,'FAIL');
  assert.equal(r.editorChecks.candidate_presentation.status,'NOT_RUN');assert.equal(r.editorChecks.origin_revocation.status,'PASS');assert.equal(r.editorChecks.provider_cleanup.status,'PASS');
  assert.ok(r.editor.failureDiagnostics);
});
test('a permission prompt or refusal is BLOCKED; it cannot fabricate content activation',async()=>{
  const r=await fake({noGrant:true}).run();assert.equal(r.editorChecks.synthetic_origin.status,'BLOCKED');assert.equal(r.editorChecks.content_activation.status,'NOT_RUN');assert.equal(r.editorChecks.origin_revocation.status,'PASS');
});
test('a wrong edit is FAIL and cleanup PASS does not mask it',async()=>{
  const r=await fake({badApply:true}).run();assert.equal(r.status,'FAIL');assert.equal(r.editorChecks.tab_acceptance.status,'FAIL');assert.equal(r.editorChecks.origin_revocation.status,'PASS');
});
test('uncertain reload never reuses the old worker for diagnostics or mutation',async()=>{
  const f=fake({reloadFailure:true}),r=await f.run(),at=f.calls.findIndex(c=>c.name==='reload_extension');
  assert.equal(r.editorChecks.fixture_reload.status,'BLOCKED');assert.equal(r.editorChecks.origin_revocation.status,'NOT_RUN');
  assert.equal(f.calls.slice(at+1).filter(c=>c.handle).length,0);
});
test('an Enter seen in any earlier document fails the aggregate sentinel',async()=>{
  const r=await fake({enter:true}).run();assert.equal(r.editorChecks.no_enter.status,'FAIL');assert.equal(r.editorChecks.no_submission.status,'NOT_RUN');
});
test('v2 receipts cannot omit editor rows or use an invented status',()=>{
  const r=core.createReceipt(identity,'typing-edge-test',undefined,'editor');validateReceipt(r);
  const missing=structuredClone(r);delete missing.editorChecks.undo;assert.throws(()=>validateReceipt(missing));
  r.editorChecks.undo.status='PARTIAL';assert.throws(()=>validateReceipt(r));
});
function syntheticWorker() {
  const original=()=>{throw Error('A real native call is forbidden in this test');};
  const messageListeners=new Set();
  const chrome={runtime:{id,connectNative:original,onMessage:{addListener:fn=>messageListeners.add(fn),removeListener:fn=>messageListeners.delete(fn)}}},context=vm.createContext({chrome,crypto:webcrypto,queueMicrotask,structuredClone});
  const result=vm.runInContext(`(${provider.installProvider.toString()})(${JSON.stringify(origin)})`,context);
  return {chrome,context,result,original,messageListeners,provider:context.__typingSynthetic};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('synthetic provider treats trusted typing prefixes as unmatched observations, not protocol violations',async()=>{
  const w=syntheticWorker(),port=w.chrome.runtime.connectNative('com.nobodyworld.typing_assistant'),received=[];
  port.onMessage.addListener(m=>received.push(m));port.postMessage({type:'hello',epoch:'e'});
  let version=0;
  for(const word of ['Review','app-example'])for(let length=1;length<=word.length;length++){
    port.postMessage({type:'cancel',epoch:'e',channel:'c'});
    port.postMessage({type:'observe',epoch:'e',channel:'c',payload:{snapshot:{site:origin,expected:word.slice(0,length),version:++version}}});
    await tick();
  }
  assert.equal(w.provider.read().violations,0);
  assert.equal(w.provider.read().observedFixtureToken,true);
  assert.equal(received.filter(m=>m.type==='present').length,1);
  assert.equal(received.at(-1).payload.version,version);w.provider.dispose();
});

test('synthetic provider preserves session/revision ordering and never calls the native host',async()=>{
  const w=syntheticWorker(),port=w.chrome.runtime.connectNative('com.nobodyworld.typing_assistant'),received=[];
  port.onMessage.addListener(m=>received.push(m));port.postMessage({type:'hello',epoch:'e'});await tick();assert.equal(received[0].type,'ready');
  port.postMessage({type:'observe',epoch:'e',channel:'tab/document',payload:{snapshot:{site:origin,expected:'app-example',version:9}}});await tick();
  const first=received.at(-1);port.postMessage({type:'cycle',epoch:'e',channel:'tab/document',session:first.session,revision:first.revision,payload:{direction:1}});await tick();
  assert.equal(received.at(-1).revision,2);assert.equal(w.provider.read().index,1);
  port.postMessage({type:'accept',epoch:'e',channel:'tab/document',session:first.session,revision:first.revision,payload:{}});await tick();assert.equal(received.at(-1).type,'present');
  assert.equal(w.provider.read().violations,1);assert.equal(w.provider.read().nativeCalls,0);
  assert.equal(w.provider.dispose().restored,true);assert.equal(w.chrome.runtime.connectNative,w.original);
});
test('synthetic provider refuses other origins and supports delayed apply after cancellation',async()=>{
  const w=syntheticWorker(),port=w.chrome.runtime.connectNative('com.nobodyworld.typing_assistant'),received=[];
  port.onMessage.addListener(m=>received.push(m));port.postMessage({type:'hello',epoch:'e'});
  port.postMessage({type:'observe',epoch:'e',channel:'c',payload:{snapshot:{site:'https://example.invalid',expected:'app-example'}}});assert.equal(w.provider.read().violations,1);
  port.postMessage({type:'observe',epoch:'e',channel:'c',payload:{snapshot:{site:origin,expected:'app-example',version:2}}});await tick();
  const present=received.at(-1);w.provider.hold();port.postMessage({...present,type:'accept'});await tick();assert.equal(w.provider.read().held,true);
  port.postMessage({type:'cancelAll',epoch:'e'});w.provider.release();await tick();assert.equal(received.at(-1).type,'apply');
  assert.equal(received.at(-1).payload.snapshot.version,2);w.provider.dispose();
});
test('permission observation survives popup loss, rejects page senders and removes its listener',()=>{
  const w=syntheticWorker(),observe=[...w.messageListeners][0];
  observe({type:'typing-acceptance-permission',payload:{clicked:true,trusted:true,extra:'SECRET'}},{id,tab:{id:1}},()=>{});
  assert.equal(w.provider.read().permissionAttempt,null);
  observe({type:'typing-acceptance-permission',payload:{clicked:true,trusted:true,extra:'SECRET'}},{id},()=>{});
  assert.equal(w.provider.read().permissionAttempt.clicked,true);assert.ok(!JSON.stringify(w.provider.read()).includes('SECRET'));
  w.provider.dispose();assert.equal(w.messageListeners.size,0);
});
test('failure diagnostics whitelist strips text, arbitrary reason strings, IDs and nested snapshots',()=>{
  const context=vm.createContext({chrome:{runtime:{id}},window:1,top:1,__typingInstalled:true,__typingDiagnostics:{read:()=>Array.from({length:90},()=>({
    event:'key',action:'accept',reason:'PRIVATE EDITOR TEXT',text:'SECRET',snapshot:{expected:'SECRET'},targetId:'SECRET',seq:3,focused:true}))}});
  const result=vm.runInContext(`(${provider.adapterProbe.toString()})()`,context),json=JSON.stringify(result);
  assert.equal(result.events.length,64);assert.equal(result.truncated,true);assert.ok(!/SECRET|PRIVATE|snapshot|targetId/.test(json));assert.equal(result.events[0].reason,'other');
});
function directory(slice='editor') {
  const dir=path.join(ROOT,'artifacts/evidence','typing-edge-selftest-'+randomUUID());fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'prepared.json'),JSON.stringify({runId:path.basename(dir),slice,identity}));return dir;
}
function clean(dir) {
  assert.equal(path.dirname(dir),path.join(ROOT,'artifacts/evidence'));
  for(const name of fs.readdirSync(dir)){const file=path.join(dir,name);assert.ok(fs.lstatSync(file).isFile());fs.unlinkSync(file);}fs.rmdirSync(dir);
}
test('owned fixture serves only the two fixture resources, prevents POST and releases its listener',async()=>{
  const {server,counts}=createFixtureServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  try {
    const base=`http://127.0.0.1:${port}`;
    const response=await fetch(base+'/');assert.equal(response.status,200);assert.match(response.headers.get('content-security-policy'),/form-action 'none'/);
    assert.match(await response.text(),/synthetic-form/);
    assert.equal((await fetch(base+'/browser-editor.js')).status,200);assert.equal((await fetch(base+'/other')).status,404);
    assert.equal((await fetch(base+'/',{method:'POST'})).status,405);assert.equal(counts.nonGet,1);
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  assert.equal(await released(port),true);
});
test('fixture sentinels detect Enter, submit and one historyUndo independently of content',()=>{
  const handlers={},context={window:{addEventListener:(name,fn)=>{handlers[name]=fn;}},crypto:webcrypto};vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(ROOT,'fixtures/browser-editor.js'),'utf8'),context);
  let prevented=false;handlers.keydown({key:'Enter'});handlers.submit({preventDefault:()=>{prevented=true;}});handlers.input({inputType:'historyUndo'});
  assert.equal(prevented,true);assert.equal(context.__typingFixture.read().enters,1);assert.equal(context.__typingFixture.read().submissions,1);assert.equal(context.__typingFixture.read().undoInputs,1);
});
test('fixture lease expiry shuts down only its own listener',async()=>{
  const dir=directory();try {
    await serve(dir,{runId:path.basename(dir),nonce:'test'},40);
    await new Promise(resolve=>setTimeout(resolve,100));const closed=JSON.parse(fs.readFileSync(path.join(dir,'fixture-closed.json')));
    assert.equal(closed.reason,'lease_expired');assert.equal(closed.closed,true);assert.equal(await released(closed.port),true);
  }finally{clean(dir);}
});
test('fixture start/stop verifies child, run lease and released port',async()=>{
  const dir=directory();try {
    const ready=await start(dir);assert.equal(ready.runId,path.basename(dir));assert.ok(ready.pid>0);assert.match(ready.origin,/^http:\/\/127\.0\.0\.1:\d+$/);
    const result=await stop(dir);assert.equal(result.closed,true);assert.equal(result.reason,'requested');assert.equal(result.portReleased,true);
  }finally{clean(dir);}
});
test('bridge finalizes a failure receipt even when server shutdown is unconfirmed',async()=>{
  let pending;
  const bundle={slice:'editor',identity,runId:'typing-edge-test',runDir:'C:/fixture',coreSource:fs.readFileSync(new URL('./edge-lifecycle.cjs',import.meta.url),'utf8'),editorSource:'module.exports={run:async()=>{}};'};
  const tools={exec_command:async args=>{
    if(args.cmd.includes(' start '))return {exit_code:0,output:JSON.stringify({origin,pid:12})};
    if(args.cmd.includes(' stop '))return {exit_code:1,output:'unavailable'};
    assert.ok(pending);return {exit_code:1,output:'final failure'};
  },apply_patch:async patch=>{pending=JSON.parse(patch.split('\n').filter(line=>line.startsWith('+')).map(line=>line.slice(1)).join('\n'));}};
  await bridge(bundle,tools,()=>{});assert.equal(pending.editorChecks.server_cleanup.status,'BLOCKED');assert.equal(pending.status,'BLOCKED');validateReceipt(pending);
});
test('malformed v2 pending input remains a v2 FAIL receipt with editor checks NOT_RUN',()=>{
  const dir=directory();try {
    fs.writeFileSync(path.join(dir,'pending.json'),'{bad input');const result=finalize(dir);
    assert.equal(result.status,'FAIL');assert.equal(Object.keys(result.editorChecks).length,core.EDITOR_CHECKS.length);
    assert.ok(Object.values(result.editorChecks).every(s=>s==='NOT_RUN'));assert.equal(JSON.parse(fs.readFileSync(result.receiptPath)).schemaVersion,2);
  }finally{clean(dir);}
});
test('editor finalization rejects a lifecycle-only receipt that omits the requested journeys',()=>{
  const dir=directory();try {
    fs.writeFileSync(path.join(dir,'pending.json'),JSON.stringify(core.createReceipt(identity,path.basename(dir))));
    const result=finalize(dir),receipt=JSON.parse(fs.readFileSync(result.receiptPath));
    assert.equal(receipt.schemaVersion,2);assert.equal(result.status,'FAIL');assert.match(receipt.checks.evidence_finalization.message,/slice differs/);
  }finally{clean(dir);}
});
