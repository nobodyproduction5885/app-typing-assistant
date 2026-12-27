'use strict';

// The lifecycle harness supplies ownership, generation-checked handles and MCP I/O.
// All typed values are fixed synthetic fixture data; receipts never contain editor text.
async function run(bundle, ctx) {
  const {receipt,targets,call,evaluate,discover,findWorker,pause,progress,ownedPageIds,extensionId,requireThat,Stop}=ctx;
  const providerModule={exports:{}};
  new Function('module',bundle.providerSource)(providerModule);
  const {installProvider,adapterProbe}=providerModule.exports;
  const origin=bundle.fixture.origin, url=origin+'/';
  requireThat(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin),'fixture_origin','Fixture must use the owned loopback origin.');
  let pageId=null, tabId=null, grantAttempted=false, providerInstalled=false;
  // Browser tool failures can contain editor data. Store only fixed phase
  // labels and known error categories in schema-v2 receipts.
  let phase='not_started';
  const classifyFailure=error=>{
    const message=typeof error?.message==='string'?error.message:'';
    if(/target closed|target not found|no target with given id/i.test(message))return 'target_closed';
    if(/execution context (?:was destroyed|not available|is gone)/i.test(message))return 'context_lost';
    if(/timed out|timeout/i.test(message))return 'timeout';
    if(/\b(?:TypeError|ReferenceError|SyntaxError|DOMException)\b/.test(message))return 'script_exception';
    return error?.code==='mcp_error'?'mcp_error_other':'unclassified';
  };
  const set=(id,status,code,details=null,message='')=>{
    receipt.editorChecks[id]={status,code,message,details};progress({group:'editor',check:id,status,code});
  };
  const step=async(id,fn)=>{
    phase=id+'_start';
    try{set(id,'PASS','verified',(await fn())??null);return true;}
    catch(error){
      const errorClass=classifyFailure(error);
      set(id,error?.status??'BLOCKED',error?.code??'editor_transport',
        {phase,errorClass},'Stopped during '+phase+' ('+errorClass+').');
      return false;
    }
  };
  const worker=()=>ctx.getWorker();
  const page=()=>targets.pages.find(p=>p.id===pageId&&p.url===url);
  const workerEval=script=>evaluate(worker(),script);
  const pageEval=script=>evaluate(page(),script);
  const providerRead=()=>workerEval('() => globalThis.__typingSynthetic.read()');
  const adapter=()=>workerEval(`async () => {
    const results=await chrome.scripting.executeScript({target:{tabId:${tabId}},world:'ISOLATED',func:${adapterProbe.toString()}});
    if(results.length!==1||results[0].frameId!==0)throw Error('Unexpected fixture frames');return results[0].result;
  }`);
  const probe=()=>pageEval(`() => ({fixtureVersion:globalThis.__typingFixture?.version,documentId:globalThis.__typingFixture?.documentId,
    counts:globalThis.__typingFixture?.read(),focused:document.hasFocus(),
    original:document.querySelector('#first')?.value==='Review app-example',
    accepted:document.querySelector('#first')?.value==='Review app-example-alpha',
    empty:document.querySelector('#first')?.value==='',
    richOriginal:document.querySelector('#rich')?.innerText==='Review app-example',
    richAccepted:document.querySelector('#rich')?.innerText==='Review app-example-alpha'})`);
  async function checkpoint() {
    const info=await probe();
    requireThat(info.fixtureVersion===1&&info.documentId&&info.counts,'fixture_sentinel','Fixture sentinel is missing.');
    const record={documentId:info.documentId,...info.counts};
    const index=receipt.editor.documents.findIndex(d=>d.documentId===info.documentId);
    if(index<0)receipt.editor.documents.push(record);else receipt.editor.documents[index]=record;
    return info;
  }
  async function install() {
    const result=await workerEval(`() => (${installProvider.toString()})(${JSON.stringify(origin)})`);
    requireThat(result.installed&&result.origin===origin,'provider_install','Synthetic responder did not install.');
    providerInstalled=true;
  }
  async function activate() {
    const result=await workerEval(`async () => {
      const tabs=(await chrome.tabs.query({})).filter(tab=>tab.url===${JSON.stringify(url)});
      if(tabs.length!==1)throw Error('Ambiguous fixture tab');
      const scripts=await chrome.scripting.getRegisteredContentScripts();
      const probe=await chrome.scripting.executeScript({target:{tabId:tabs[0].id},world:'ISOLATED',func:()=>{
        const installed=globalThis.__typingInstalled===true;
        globalThis.__typingDiagnostics?.start();
        return {installed,diagnostics:typeof globalThis.__typingDiagnostics?.read==='function',extensionId:chrome.runtime.id};
      }});
      return {tabId:tabs[0].id,probe:probe[0]?.result,scripts:scripts.map(s=>({id:s.id,matches:s.matches,js:s.js,world:s.world??'ISOLATED'}))};
    }`);
    tabId=result.tabId;
    requireThat(result.probe?.installed&&result.probe.diagnostics&&result.probe.extensionId===extensionId,'content_not_active','Real content script is not active.');
    requireThat(result.scripts.length===1&&result.scripts[0].id==='typing-enabled'&&
      JSON.stringify(result.scripts[0].matches)===JSON.stringify([origin+'/*'])&&
      JSON.stringify(result.scripts[0].js)===JSON.stringify(['content.js'])&&result.scripts[0].world==='ISOLATED',
      'content_registration','Unexpected real content script registration.');
    return {isolatedWorld:true,extensionId,tabId,registeredArtifact:'content.js'};
  }
  async function clickEditor(label) {
    const snapshot=await call('take_snapshot',targets.args(page()));
    const escaped=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const uid=snapshot.match(new RegExp('uid=([^\\s]+) textbox "'+escaped+'"'))?.[1];
    requireThat(uid,'fixture_editor_missing','Editor accessibility target is missing.','BLOCKED');
    await call('click',{...targets.args(page()),uid});
  }
  const key=key=>call('press_key',{...targets.args(page()),key});
  async function seed(label='Textarea A') {
    // Setup only. Acceptance/undo below must come from trusted MCP keyboard events.
    phase='fixture_reset';
    await pageEval("() => {document.querySelector('#first').value='';document.querySelector('#rich').replaceChildren(document.createElement('p'));return {reset:true};}");
    phase='editor_click';
    await clickEditor(label);
    phase='trusted_typing';
    await call('type_text',{...targets.args(page()),text:'Review app-example'});
  }
  async function navigate() {
    const args=targets.args(page()); tabId=null;
    await call('navigate_page',{...args,type:'reload',ignoreCache:true});
    await discover(); // Rebind document context, even when the numeric page ID survives.
    requireThat(page(),'fixture_rediscovery','Fixture page was not rediscovered.','BLOCKED');
    await activate();
  }
  async function acceptedAndUndo(rich=false) {
    await key('Tab');
    let info=await checkpoint();
    requireThat(rich?info.richAccepted:info.accepted,'insertion_mismatch','Trusted Tab did not replace the exact synthetic token.');
    const before=info.counts.undoInputs;
    await key('Control+z'); info=await checkpoint();
    requireThat((rich?info.richOriginal:info.original)&&info.counts.undoInputs===before+1,'undo_mismatch','One Ctrl+Z did not restore the synthetic draft.');
  }
  try {
    set('fixture_server','PASS','owned_loopback_listener',{pid:bundle.fixture.pid,origin,leaseBound:true});
    receipt.editor.fixture={origin,pid:bundle.fixture.pid,server:'tools/serve-fixture.mjs'};
    if(!await step('fixture_page',async()=>{
      const text=await call('new_page',{url});
      // Opening may select a target without giving the actual tab focus; verify below.
      await discover();
      const matches=targets.pages.filter(p=>p.url===url);
      requireThat(matches.length===1,'fixture_page_ambiguous','Expected one owned fixture page.','BLOCKED');
      pageId=matches[0].id; ownedPageIds.add(pageId);
      requireThat(text.includes(url),'fixture_open','MCP did not acknowledge the fixture URL.','BLOCKED');
      const info=await checkpoint();return {pageId,documentId:info.documentId};
    }))return;
    if(!await step('synthetic_origin',async()=>{
      const initial=await workerEval('async () => ({permissions:await chrome.permissions.getAll(),settings:await chrome.storage.local.get(["origins"])})');
      requireThat(initial.permissions.origins.length===0&&(!initial.settings.origins||initial.settings.origins.length===0),
        'existing_origin_state','Acceptance profile has existing origin state.','BLOCKED');
      await install();
      await call('select_page',{...targets.args(page()),bringToFront:true});
      await call('trigger_extension_action',{id:extensionId});
      let actual=null;
      for(let attempt=0;attempt<6&&!actual;attempt++){
        await discover();
        for(const p of targets.pages.filter(p=>p.url===`chrome-extension://${extensionId}/popup.html`)){
          const info=await evaluate(p,"() => ({actual:chrome.extension.getViews({type:'popup'}).includes(window),origin:document.getElementById('origin')?.innerText})");
          if(info.actual){requireThat(info.origin===origin,'popup_origin','Action popup is bound to a different origin.');actual=p;break;}
        }
        if(!actual)await pause(500);
      }
      requireThat(actual,'fixture_action_popup','No actual action popup for the fixture.','BLOCKED');
      ownedPageIds.add(actual.id);
      await evaluate(actual, `() => {
        const attempt={clicked:false,trusted:false,settled:false,granted:null,error:null};
        const report=()=>{void chrome.runtime.sendMessage({type:'typing-acceptance-permission',payload:{...attempt}}).catch(()=>{});};
        document.getElementById('enable').addEventListener('click',e=>{attempt.clicked=true;attempt.trusted=e.isTrusted;report();},true);
        const request=chrome.permissions.request;
        chrome.permissions.request=options=>{
          const result=request(options);
          result.then(granted=>{attempt.settled=true;attempt.granted=granted;report();},error=>{
            attempt.settled=true;attempt.error=/gesture/i.test(error.message)?'gesture':/pattern|origin/i.test(error.message)?'pattern':'other';report();
          });
          return result;
        };
        return {observing:true};
      }`);
      const snapshot=await call('take_snapshot',targets.args(actual));
      const uid=snapshot.match(/uid=([^\s]+) button "Enable (?:this )?site"/i)?.[1];
      requireThat(uid,'enable_site_button','Enable site button is unavailable.','BLOCKED');
      grantAttempted=true;
      await call('click',{...targets.args(actual),uid});
      progress({group:'editor',check:'synthetic_origin',status:'NOT_RUN',code:'permission_requested',origin});
      let origins=[];
      for(let attempt=0;attempt<24;attempt++){
        origins=(await workerEval('async () => await chrome.permissions.getAll()')).origins;
        if(origins.length)break;
        const attemptState=(await providerRead()).permissionAttempt;
        if(attemptState?.settled)break;
        await pause(1000);
      }
      receipt.editor.fixture.permission={requested:origin+'/*',observed:origins,attempt:(await providerRead()).permissionAttempt??null};
      await discover();
      requireThat(JSON.stringify(origins)===JSON.stringify([origin+'/*']),'local_permission_unconfirmed','Exact synthetic origin grant is not confirmed.','BLOCKED');
      await call('select_page',{...targets.args(page()),bringToFront:true});
      await discover();
      return {requested:origin+'/*',granted:origins,via:'actual-action-popup'};
    }))return;
    if(!await step('content_activation',activate))return;
    if(!await step('candidate_presentation',async()=>{
      await seed();
      phase='provider_state';const state=await providerRead();
      phase='adapter_diagnostics';const trace=await adapter();
      phase='fixture_checkpoint';const info=await checkpoint();
      phase='candidate_assertion';
      requireThat(state.observations>0&&state.presentations>0&&state.observedFixtureToken&&state.index===0&&state.violations===0&&
        trace.events.some(e=>e.event==='present'&&e.decision==='accepted')&&info.original,'candidate_gate','Real content observation/presentation gate was not established.');
      return {provider:'synthetic-native-port',index:state.index,acceptedPresentation:true,draftUnchanged:true};
    }))return;
    if(!await step('forward_cycle',async()=>{
      await key('Shift+Space'); const state=await providerRead(), info=await checkpoint();
      requireThat(state.forward===1&&state.index===1&&info.original,'forward_cycle','Forward cycle changed the draft or failed to change preview selection.');
      return {direction:1,index:1,draftUnchanged:true};
    }))return;
    if(!await step('backward_cycle',async()=>{
      await key('Control+Shift+Space');const state=await providerRead(), info=await checkpoint();
      requireThat(state.backward===1&&state.index===0&&info.original,'backward_cycle','Backward cycle failed.');
      return {direction:-1,index:0,draftUnchanged:true};
    }))return;
    if(!await step('tab_acceptance',async()=>{
      await key('Tab');const state=await providerRead(),info=await checkpoint();
      requireThat(info.accepted&&state.confirmed===1&&state.accepts===1&&state.unknown===0,'tab_apply','Guarded Tab acceptance was not confirmed.');
      return {exactRange:true,confirmed:1};
    }))return;
    if(!await step('undo',async()=>{
      const before=(await checkpoint()).counts.undoInputs;await key('Control+z');const info=await checkpoint();
      requireThat(info.original&&info.counts.undoInputs===before+1,'undo','One Ctrl+Z failed to restore the draft.');
      return {steps:1,historyUndoObserved:true};
    }))return;
    if(!await step('dismissal',async()=>{
      await seed();const before=await providerRead();await key('Escape');const state=await providerRead(),info=await checkpoint(),trace=await adapter();
      requireThat(info.original&&state.accepts===before.accepts&&state.cancels>before.cancels&&
        trace.events.some(e=>e.event==='key'&&e.action==='dismiss'&&e.decision==='intercepted'),'dismiss','Escape did not dismiss without editing.');
      return {draftUnchanged:true};
    }))return;
    if(!await step('tab_invalidation',async()=>{
      await seed();await workerEval('() => {globalThis.__typingSynthetic.hold();return {held:true};}');
      await key('Tab');requireThat((await providerRead()).held,'held_apply','Delayed apply was not captured.');
      await checkpoint();
      await call('new_page',{url:'about:blank'});await discover();
      const extra=targets.pages.filter(p=>p.url==='about:blank'&&!ownedPageIds.has(p.id));
      requireThat(extra.length===1,'switch_tab_identity','Switch tab was not identified.','BLOCKED');ownedPageIds.add(extra[0].id);
      await call('select_page',{...targets.args(extra[0]),bringToFront:true});
      const before=await providerRead();await workerEval('() => ({released:globalThis.__typingSynthetic.release()})');
      const state=await providerRead(),info=await checkpoint(),trace=await adapter();
      requireThat(info.original&&state.rejected===before.rejected+1&&trace.events.some(e=>e.event==='cancel'&&['blur','hidden','remote'].includes(e.reason)),
        'tab_stale_apply','Inactive tab accepted a delayed edit or did not invalidate its gate.');
      await call('select_page',{...targets.args(page()),bringToFront:true});
      return {delayedApplyRejected:true,draftUnchanged:true};
    }))return;
    if(!await step('navigation_invalidation',async()=>{
      await seed();await workerEval('() => {globalThis.__typingSynthetic.hold();return {held:true};}');await key('Tab');
      requireThat((await providerRead()).held,'held_apply','Delayed apply was not captured.');
      const before=await checkpoint();await navigate();
      await workerEval('() => ({released:globalThis.__typingSynthetic.release()})');
      const after=await checkpoint();
      requireThat(after.documentId!==before.documentId&&after.empty,'navigation_stale_apply','A delayed edit reached the replacement document.');
      return {newDocument:true,delayedApplyIgnored:true};
    }))return;
    if(!await step('fixture_reload',async()=>{
      await seed();const before=await checkpoint();const oldWorker=worker().id;
      // Establish the live baseline, then invalidate *all* handles before mutation.
      await discover();requireThat(targets.workers.filter(w=>w.url===`chrome-extension://${extensionId}/worker.js`).length===1,'reload_inventory','Worker inventory is ambiguous.','BLOCKED');
      targets.invalidate();ctx.setWorker(null);tabId=null;providerInstalled=false;
      requireThat((await call('reload_extension',{id:extensionId})).includes('Extension reloaded.'),'fixture_reload_ack','Reload was not acknowledged.','BLOCKED');
      ctx.setWorker(await findWorker());
      requireThat(worker().id!==oldWorker&&page(),'fresh_fixture_targets','Fresh worker and fixture page were not rediscovered.','BLOCKED');
      const retained=await checkpoint();requireThat(retained.documentId===before.documentId&&retained.original,'reload_fixture_changed','Extension reload altered the fixture.');
      await install();await navigate();const after=await checkpoint();
      requireThat(after.documentId!==before.documentId,'reload_document','Fixture document did not refresh.');
      await seed();await acceptedAndUndo();
      const state=await providerRead();requireThat(state.confirmed===1&&state.violations===0,'reload_adapter','Fresh adapter round trip failed.');
      receipt.editor.reload={generation:targets.generation,oldWorkerId:oldWorker,freshWorkerId:worker().id,pageId,documentReplaced:true};
      return receipt.editor.reload;
    }))return;
    if(!await step('no_enter',async()=>{
      await checkpoint();requireThat(receipt.editor.documents.every(d=>d.enters===0)&&receipt.editor.documents.reduce((sum,d)=>sum+d.keyEvents,0)>0,
        'enter_observed','Enter event observed or key sentinel did not execute.');
      return {documents:receipt.editor.documents.length,enters:0};
    }))return;
    await step('no_submission',async()=>{
      requireThat(receipt.editor.documents.every(d=>d.submissions===0),'submission_observed','Fixture submission behavior observed.');
      return {documents:receipt.editor.documents.length,submissions:0};
    });
  } finally {
    if(Object.values(receipt.editorChecks).some(c=>c.status==='FAIL'||c.status==='BLOCKED')&&worker()&&tabId!==null){
      try{receipt.editor.failureDiagnostics=await adapter();}catch{receipt.editor.failureDiagnostics={unavailable:true};}
    }
    if(grantAttempted&&worker())await step('origin_revocation',async()=>{
      const result=await workerEval(`async () => {
        await chrome.permissions.remove({origins:[${JSON.stringify(origin+'/*')}]});
        const saved=await chrome.storage.local.get(['origins']);
        await chrome.storage.local.set({origins:(saved.origins??[]).filter(o=>o!==${JSON.stringify(origin)})});
        // permissions.onRemoved owns registration removal in the real worker.
        // Do not race a second unregister against that asynchronous listener.
        let scripts=[];
        for(let attempt=0;attempt<20;attempt++){
          scripts=await chrome.scripting.getRegisteredContentScripts();
          if(scripts.length===0)break;await new Promise(resolve=>setTimeout(resolve,50));
        }
        return {origins:(await chrome.permissions.getAll()).origins,settings:(await chrome.storage.local.get(['origins'])).origins,scripts};
      }`);
      requireThat(result.origins.length===0&&result.settings.length===0&&result.scripts.length===0,'origin_cleanup','Synthetic origin or content registration remains.','BLOCKED');
      receipt.editor.revoked=true;return {origins:[],registeredScripts:0};
    });
    if(providerInstalled&&worker())await step('provider_cleanup',async()=>{
      const result=await workerEval('() => globalThis.__typingSynthetic.dispose()');
      requireThat(result.restored,'provider_cleanup','Synthetic provider was not restored.','BLOCKED');
      receipt.editor.providerRestored=true;return {restored:true};
    });
  }
}
module.exports={run};
