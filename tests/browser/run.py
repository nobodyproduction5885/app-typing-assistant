"""Synthetic Chromium adapter acceptance, not Windows/Edge/native acceptance.
Install playwright only for developer testing. Production does not use Python.
"""
import argparse, hashlib, json, os, platform
from importlib.metadata import version
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[2]
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output',type=Path,default=ROOT/'artifacts/evidence/browser-tests.json')
parser.add_argument('--executable',default=os.environ.get('CHROMIUM_PATH'))
parser.add_argument('--channel',default='msedge' if os.name=='nt' else None)
parser.add_argument('--case',help='Run only cases whose name contains this literal text')
parser.add_argument('--script',type=Path,default=ROOT/'extension/edge/dist/content.js')
args=parser.parse_args()
SCRIPT=args.script.read_text(encoding='utf-8')
HARNESS=r'''() => {
 if(!crypto.randomUUID)crypto.randomUUID=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
 window.sent=[];window.listeners=[];window.rev=1;window.holdApply=false;
 window.holdPresent=false;window.presentations=[];window.hostVisible=false;window.echoCancel=false;
 window.present=m=>{window.presentations.push(structuredClone(m));if(!window.holdPresent)queueMicrotask(()=>window.reply(m));};
 window.reply=(m)=>{if(m.type==='apply')window.lastApply=m;window.listeners.forEach(fn=>fn({v:1,seq:0,payload:{},...m}));};
 window.chrome={runtime:{connect(){return {
   onMessage:{addListener(fn){window.listeners.push(fn);queueMicrotask(()=>fn({v:1,type:'ready',seq:0,payload:{enabled:true,keys:{next:'Shift+Space',previous:'Ctrl+Shift+Space',accept:'Tab',lookup:'Ctrl+Alt+Space'}}}));}},
   onDisconnect:{addListener(){}},disconnect(){},
   postMessage(m){
    window.sent.push(m);
    if(m.type==='observe'){window.snap=m.payload.snapshot;window.sid=crypto.randomUUID();window.rev=1;window.hostVisible=true;window.present({type:'present',session:window.sid,revision:window.rev,payload:{version:window.snap.version}});}
    if(m.type==='cycle'){window.rev++;window.present({type:'present',session:window.sid,revision:window.rev,payload:{version:window.snap.version}});}
    if(m.type==='cancel'){const wasVisible=window.hostVisible;window.hostVisible=false;if(wasVisible&&window.echoCancel)queueMicrotask(()=>window.reply({type:'cancel'}));}
    if(m.type==='accept'){
     window.hostVisible=false;
     window.pendingApply={type:'apply',session:window.sid,revision:window.rev,payload:{operationId:crypto.randomUUID(),snapshot:{...window.snap,groupIds:null},text:window.chosenText??'app-repo-complete',fromPicker:false}};
     if(!window.holdApply)queueMicrotask(()=>window.reply(window.pendingApply));
    }
   }
 };}}};
}'''
HTML='''<!doctype html><html><body><label>A<textarea id="a"></textarea></label><label>B<textarea id="b"></textarea></label><input id="password" type="password"><div style="min-height:90px;border:1px solid" id="rich" role="textbox" contenteditable="true"><p></p></div></body></html>'''
results=[]
active_page=None
def run(name,fn):
 if args.case and args.case not in name:return
 try:fn();results.append({'name':name,'status':'PASS'})
 except Exception as e:
  trace=active_page.evaluate('globalThis.__typingDiagnostics?.read()??[]') if active_page and not active_page.is_closed() else []
  results.append({'name':name,'status':'FAIL','error':str(e)[:500],'trace':trace})
 finally:
  if active_page and not active_page.is_closed():active_page.close()
with sync_playwright() as p:
 browser=p.chromium.launch(executable_path=args.executable,channel=None if args.executable else args.channel,headless=True,chromium_sandbox=True)
 browser_version=browser.version
 context=browser.new_context()
 def page():
  global active_page
  q=context.new_page();active_page=q;q.set_content(HTML);q.evaluate(HARNESS);q.add_script_tag(content=SCRIPT);q.evaluate('globalThis.__typingDiagnostics?.start()');return q
 def completion():
  q=page();q.locator('#a').click();q.keyboard.type('Please review app-repo');q.wait_for_timeout(80);q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#a').input_value()=='Please review app-repo-complete';q.close()
 def undo():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.keyboard.press('Tab');q.wait_for_timeout(80);q.keyboard.press('Control+z');assert q.locator('#a').input_value()=='app-repo';q.close()
 def cycle():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.keyboard.press('Shift+Space');q.keyboard.press('Control+Shift+Space');q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#a').input_value()=='app-repo-complete';assert q.evaluate("sent.filter(m=>m.type==='cycle').length")==2;q.close()
 def escape():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.keyboard.press('Escape');q.keyboard.type('-more');q.wait_for_timeout(80);assert q.locator('#a').input_value()=='app-repo-more';assert q.evaluate("sent.filter(m=>m.type==='observe').at(-1).payload.snapshot.expected")=='app-repo';q.close()
 def stale():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);old=q.evaluate('snap');q.locator('#b').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.evaluate("s=>reply({type:'apply',payload:{operationId:'stale',snapshot:s,text:'WRONG',fromPicker:false}})",old);q.wait_for_timeout(40);assert q.locator('#a').input_value()=='app-repo';assert q.locator('#b').input_value()=='app-repo';q.close()
 def rich():
  q=page();q.locator('#rich').click();q.keyboard.type('Review app-repo');q.wait_for_timeout(80);q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#rich').inner_text()=='Review app-repo-complete';q.keyboard.press('Control+z');assert q.locator('#rich').inner_text()=='Review app-repo';q.close()
 def secret():
  q=page();q.locator('#password').click();q.keyboard.type('secret-example');q.wait_for_timeout(80);assert not q.evaluate("sent.some(m=>m.type==='observe')");q.close()
 def no_preview():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);assert 'app-repo-complete' not in q.content();q.close()
 def trigger():
  q=page();q.locator('#a').click();q.keyboard.type('Before ~p ');q.wait_for_timeout(80);assert q.locator('#a').input_value()=='Before ~p ';m=q.evaluate("sent.filter(m=>m.type==='picker').at(-1)");assert m['payload']['snapshot']['expected']=='~p ';q.evaluate("s=>reply({type:'cancel',payload:{targetId:s.targetId,version:s.version}})",m['payload']['snapshot']);assert q.locator('#a').input_value()=='Before ~p ';assert q.evaluate("__typingDiagnostics.read().some(e=>e.event==='remote-cancel'&&e.decision==='accepted')");q.close()
 def unicode():
  q=page();q.locator('#a').click();q.keyboard.type('😀 (app-repo');q.wait_for_timeout(80);q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#a').input_value()=='😀 (app-repo-complete';q.close()
 def midtoken():
  q=page();q.locator('#a').fill('app-repo');q.locator('#a').click();q.keyboard.press('ArrowLeft');q.wait_for_timeout(80);before=q.evaluate("sent.filter(m=>m.type==='accept').length");q.keyboard.press('Tab');q.wait_for_timeout(30);assert q.locator('#a').input_value()=='app-repo';assert q.evaluate("sent.filter(m=>m.type==='accept').length")==before;q.close()
 def duplicate():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.keyboard.press('Tab');q.wait_for_timeout(80);q.evaluate('reply(lastApply)');q.wait_for_timeout(40);assert q.locator('#a').input_value()=='app-repo-complete';q.close()
 def forged_key():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.evaluate("document.querySelector('#a').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',code:'Tab',bubbles:true,cancelable:true}))");q.wait_for_timeout(30);assert not q.evaluate("sent.some(m=>m.type==='accept')");assert q.locator('#a').input_value()=='app-repo';q.close()
 def unauthorized_apply():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.evaluate("reply({type:'apply',session:sid,revision:rev,payload:{operationId:'unauthorized',snapshot:snap,text:'NOT APPROVED',fromPicker:false}})");q.wait_for_timeout(40);assert q.locator('#a').input_value()=='app-repo';q.close()
 def delayed_edit():
  q=page();q.evaluate('holdApply=true');q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.keyboard.press('Tab');q.keyboard.type('-changed');q.wait_for_timeout(30);q.evaluate('reply(pendingApply)');q.wait_for_timeout(50);assert q.locator('#a').input_value()=='app-repo-changed';q.close()
 def readonly():
  q=page();q.locator('#a').evaluate('(e)=>{e.readOnly=true;e.value="app-repo";e.focus()}');q.wait_for_timeout(50);assert not q.evaluate("sent.some(m=>m.type==='observe')");q.close()
 def composition():
  q=page();q.locator('#a').click();q.keyboard.type('app-repo');q.wait_for_timeout(80);q.evaluate("document.querySelector('#a').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))");q.keyboard.press('Tab');assert not q.evaluate("sent.some(m=>m.type==='accept')");q.close()
 def multiline_picker():
  q=page();q.evaluate("window.enters=0;document.addEventListener('keydown',e=>{if(e.key==='Enter')enters++})");q.locator('#a').click();q.keyboard.type('Before ~p ');q.wait_for_timeout(60);q.evaluate("reply({type:'pickerOpen'});reply({type:'apply',session:'picker',revision:1,payload:{operationId:'prompt',snapshot:sent.findLast(m=>m.type==='picker').payload.snapshot,text:'Line one\\nLine two',fromPicker:true}})");q.wait_for_timeout(80);assert q.locator('#a').input_value()=='Before Line one\nLine two';assert q.evaluate('enters')==0;q.keyboard.press('Control+z');assert q.locator('#a').input_value()=='Before ~p ';q.close()
 def context_unicode():
  q=page();q.locator('#a').click();prefix='😀'+'x'*30+' ';q.keyboard.type(prefix+'app-repo');q.wait_for_timeout(80);assert q.evaluate('snap.before.length')==33;q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#a').input_value()==prefix+'app-repo-complete';q.close()
 def churn(q):
  # A framework replaces text nodes but restores the same logical caret/text.
  q.evaluate('''() => {
   const root=document.querySelector('#rich'), selection=getSelection();
   const original=selection.anchorNode, caret=selection.anchorOffset;
   if(original?.nodeType!==Node.TEXT_NODE || !root.contains(original))throw Error('fixture requires a text caret');
   const span=document.createElement('span'), replacement=original.cloneNode(true);
   span.append(replacement);original.replaceWith(span);selection.collapse(replacement,caret);
  }''')
 def rich_session(q):
  q.locator('#rich').click();q.keyboard.type('Review app-repo');q.wait_for_timeout(80)
 def mutation_cycle():
  q=page();rich_session(q);q.evaluate('holdPresent=true;sent=[]');churn(q)
  assert q.evaluate('hostVisible'), 'mock host should still show its presentation before the chord'
  q.keyboard.press('Shift+Space')
  assert q.locator('#rich').inner_text()=='Review app-repo', 'semantic DOM churn lost the live gate and inserted a space'
  assert q.evaluate("sent.filter(m=>m.type==='cycle').length")==1
  assert not q.evaluate("sent.some(m=>m.type==='observe'||m.type==='cancel')")
  q.close()
 def mutation_accept():
  q=page();rich_session(q);q.evaluate('holdPresent=true;sent=[]');churn(q);q.keyboard.press('Tab');q.wait_for_timeout(80)
  assert q.locator('#rich').inner_text()=='Review app-repo-complete', 'Tab fell through after semantic DOM churn'
  q.keyboard.press('Control+z');assert q.locator('#rich').inner_text()=='Review app-repo';q.close()
 def mutation_delayed_present():
  q=page();q.evaluate('holdPresent=true');rich_session(q)
  q.evaluate('delayed=structuredClone(presentations.at(-1));sent=[]')
  for _ in range(5):churn(q)
  q.evaluate('reply(delayed)');q.keyboard.press('Shift+Space')
  assert q.locator('#rich').inner_text()=='Review app-repo', 'delayed present was invalidated by unchanged DOM churn'
  assert q.evaluate("sent.filter(m=>m.type==='cycle').length")==1;q.close()
 def mutation_cancel():
  q=page();rich_session(q);q.evaluate("sent=[];document.querySelector('#rich').replaceChildren()")
  assert not q.evaluate('hostVisible'), 'local gate cleared but mock native suggestion was left visible'
  assert q.evaluate("sent.some(m=>m.type==='cancel'&&m.payload.reason==='mutation')")
  q.keyboard.press('Shift+Space');assert not q.evaluate("sent.some(m=>m.type==='cycle')");q.close()
 def mutation_stale_present():
  q=page();rich_session(q);q.evaluate('stalePresent=structuredClone(presentations.at(-1));holdPresent=true;sent=[]')
  q.locator('#rich').evaluate("e=>{e.firstChild.textContent='Changed app-other';const s=getSelection();s.collapse(e.firstChild,e.firstChild.childNodes.length)}")
  q.evaluate('reply(stalePresent)');q.keyboard.press('Tab')
  assert not q.evaluate("sent.some(m=>m.type==='accept')");assert q.locator('#rich').inner_text()=='Changed app-other';q.close()
 def reordered_present():
  q=page();rich_session(q);q.evaluate('oldPresent=structuredClone(presentations.at(-1))');q.keyboard.press('Shift+Space')
  q.evaluate('reply(oldPresent)');q.keyboard.press('Tab');q.wait_for_timeout(80)
  assert q.evaluate("sent.findLast(m=>m.type==='accept').revision")==2, 'late presentation rolled the active gate revision backward'
  q.close()
 def no_suggestion_keys():
  q=page();q.locator('#a').click();q.keyboard.press('Shift+Space');assert q.locator('#a').input_value()==' '
  q.keyboard.press('Tab');assert q.locator('#b').evaluate('e=>document.activeElement===e')
  assert not q.evaluate("sent.some(m=>m.type==='cycle'||m.type==='accept')");q.close()
 def pending_first_present():
  q=page();q.evaluate('holdPresent=true');rich_session(q);q.keyboard.press('Shift+Space')
  text=q.locator('#rich').inner_text().rstrip('\n')
  assert text[:-1]=='Review app-repo' and text[-1].isspace(), 'ordinary Space did not reach the editor before its first present'
  assert not q.evaluate("sent.some(m=>m.type==='cycle')")
  assert q.evaluate("__typingDiagnostics.read().some(e=>e.event==='key'&&e.action==='next'&&e.decision==='passed-through'&&e.reason==='no-gate')")
  q.close()
 def distant_mutation():
  q=page();q.locator('#rich').click();q.keyboard.type('L'+'x'*80+' app-repo');q.wait_for_timeout(80)
  q.evaluate('''() => {
   window.holdPresent=true;window.sent=[];window.oldVersion=snap.version;
   const s=getSelection(), node=s.anchorNode, caret=s.anchorOffset;
   node.data='R'+node.data.slice(1);s.collapse(node,caret);
  }''')
  assert q.evaluate("sent.some(m=>m.type==='observe'&&m.payload.snapshot.version>oldVersion)"), 'distant text change was misclassified as render churn'
  q.keyboard.press('Tab');assert not q.evaluate("sent.some(m=>m.type==='accept')");q.close()
 def duplicate_present_pending():
  q=page();rich_session(q);q.evaluate('oldPresent=structuredClone(presentations.at(-1));holdPresent=true')
  q.keyboard.press('Shift+Space');q.keyboard.press('Tab');q.evaluate('reply(oldPresent)')
  assert not q.evaluate("sent.some(m=>m.type==='accept')"), 'duplicate presentation released a queued accept while cycle was pending'
  q.evaluate('reply(presentations.at(-1))');q.wait_for_timeout(80)
  assert q.evaluate("sent.filter(m=>m.type==='accept').length")==1
  assert q.evaluate("sent.find(m=>m.type==='accept').revision")==2
  assert q.locator('#rich').inner_text()=='Review app-repo-complete';q.close()
 def diagnostics_bounds():
  q=page();rich_session(q)
  assert q.evaluate("!JSON.stringify(__typingDiagnostics.read()).includes('app-repo')"), 'trace leaked editor text'
  q.evaluate("for(let i=0;i<300;i++)document.querySelector('#rich').dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',code:'Tab',bubbles:true,cancelable:true}))")
  trace=q.evaluate('__typingDiagnostics.read()');assert len(trace)==256
  assert all(e['event']=='key' and e['decision']=='passed-through' and e['reason']=='untrusted' for e in trace)
  assert not q.evaluate("sent.some(m=>m.type==='accept')")
  q.evaluate("__typingDiagnostics.read()[0].gate.revision=123;__typingDiagnostics.stop()")
  assert not q.evaluate('__typingDiagnostics.read().some(e=>e.gate?.revision===123)')
  assert q.locator('#rich').inner_text()=='Review app-repo';q.close()
 def cancel_echo():
  q=page();rich_session(q);q.evaluate('echoCancel=true;sent=[]');q.keyboard.type('x');q.wait_for_timeout(60)
  q.keyboard.press('Shift+Space')
  assert q.locator('#rich').inner_text()=='Review app-repox', 'old host cancel echo cleared the replacement observation'
  assert q.evaluate("sent.filter(m=>m.type==='cycle').length")==1;q.close()
 def delayed_cancel_race(scoped):
  q=page();rich_session(q)
  assert q.evaluate("__typingDiagnostics.read().some(e=>e.event==='present'&&e.decision==='accepted')")
  q.evaluate('oldSnapshot=structuredClone(snap);holdPresent=true;sent=[]')
  q.keyboard.type('x');q.wait_for_timeout(60)
  # Deliver the old host cancel only AFTER input/selection/mutation callbacks and the
  # replacement observe have settled. An immediate microtask echo can hide this race.
  for _ in range(3):churn(q)
  q.wait_for_timeout(30)
  assert q.evaluate("sent.findIndex(m=>m.type==='cancel')>=0 && sent.findIndex(m=>m.type==='cancel')<sent.findIndex(m=>m.type==='observe')")
  q.evaluate('replacement=structuredClone(presentations.at(-1));observeCount=sent.filter(m=>m.type==="observe").length')
  assert q.evaluate('snap.version>oldSnapshot.version && hostVisible')
  q.evaluate("scoped=>reply({type:'cancel',payload:scoped?{targetId:oldSnapshot.targetId,version:oldSnapshot.version}:{}})",scoped)
  q.evaluate('reply(replacement)');q.keyboard.press('Shift+Space')
  assert q.locator('#rich').inner_text()=='Review app-repox', 'stale remote cancel erased the replacement snapshot; Shift+Space fell through'
  assert q.evaluate("sent.filter(m=>m.type==='cycle').length")==1
  assert q.evaluate('sent.filter(m=>m.type==="observe").length===observeCount'), 'fixture recovered by sending another observation'
  q.evaluate('reply(presentations.at(-1))');q.keyboard.press('Tab');q.wait_for_timeout(80)
  assert q.locator('#rich').inner_text()=='Review app-repo-complete'
  assert q.evaluate("sent.filter(m=>m.type==='accept').length")==1
  assert q.evaluate("__typingDiagnostics.read().some(e=>e.event==='key'&&e.action==='accept'&&e.decision==='intercepted')")
  q.close()
 def selection_cancel_race():
  q=page();q.locator('#a').click();q.keyboard.type('Review app-repo');q.wait_for_timeout(60)
  q.evaluate('oldSnapshot=structuredClone(snap);holdPresent=true')
  q.keyboard.press('Home');q.wait_for_timeout(30);q.keyboard.press('End');q.wait_for_timeout(60)
  assert q.evaluate('snap.version>oldSnapshot.version'), 'selection-only replacement reused the old observation version'
  q.evaluate("reply({type:'cancel',payload:{targetId:oldSnapshot.targetId,version:oldSnapshot.version}});reply(presentations.at(-1))")
  q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#a').input_value()=='Review app-repo-complete';q.close()
 def current_cancel():
  q=page();rich_session(q)
  q.evaluate("sent=[];reply({type:'cancel',payload:{targetId:snap.targetId,version:snap.version}})")
  q.keyboard.press('Shift+Space');q.keyboard.press('Tab')
  assert q.locator('#rich').inner_text().rstrip('\n')[-1].isspace()
  assert not q.evaluate("sent.some(m=>m.type==='cycle'||m.type==='accept')")
  assert q.evaluate("__typingDiagnostics.read().some(e=>e.event==='remote-cancel'&&e.decision==='accepted')")
  q.close()
 def no_candidate_cancel():
  q=page();q.evaluate('holdPresent=true');rich_session(q)
  q.evaluate("sent=[];reply({type:'cancel',payload:{targetId:snap.targetId,version:snap.version}});reply(presentations.at(-1))")
  q.keyboard.press('Tab');assert not q.evaluate("sent.some(m=>m.type==='accept')")
  assert q.evaluate("__typingDiagnostics.read().some(e=>e.event==='present'&&e.reason==='no-snapshot')")
  q.close()
 def other_target_cancel():
  q=page();rich_session(q)
  q.evaluate("reply({type:'cancel',payload:{targetId:'other-editor',version:snap.version}})")
  q.keyboard.press('Tab');q.wait_for_timeout(80);assert q.locator('#rich').inner_text()=='Review app-repo-complete';q.close()
 def context_cancel():
  q=page();rich_session(q);q.evaluate("sent=[];reply({type:'cancel',payload:{scope:'context',reason:'tab-switch'}})")
  q.keyboard.press('Tab');assert not q.evaluate("sent.some(m=>m.type==='accept')");q.close()
 for name,fn in [('exact textarea replacement',completion),('one-step textarea undo',undo),('rapid forward/backward/accept',cycle),('dismissal sticks for token',escape),('stale target refusal',stale),('rich editor replacement and undo',rich),('password exclusion',secret),('no candidate DOM preview',no_preview),('prompt trigger cancellation preservation',trigger),('Unicode prefix preservation',unicode),('mid-token pass-through',midtoken),('duplicate operation suppression',duplicate),('forged keyboard event refusal',forged_key),('unapproved apply refusal',unauthorized_apply),('delayed edit after typing refused',delayed_edit),('read-only field exclusion',readonly),('IME composition pass-through',composition),('multiline private-picker insertion and undo',multiline_picker),('surrogate-safe context boundary',context_unicode)]:run(name,fn)
 for name,fn in [('lifecycle: unchanged mutation preserves cycle gate',mutation_cycle),('lifecycle: unchanged mutation preserves Tab and undo',mutation_accept),('lifecycle: delayed present survives unchanged mutation churn',mutation_delayed_present),('lifecycle: invalidating mutation cancels orphaned host suggestion',mutation_cancel),('lifecycle: stale present after changed mutation is refused',mutation_stale_present),('lifecycle: reordered present cannot roll revision backward',reordered_present),('lifecycle: keys pass through with no suggestion',no_suggestion_keys)]:run(name,fn)
 for name,fn in [('lifecycle: keys pass through before first present',pending_first_present),('lifecycle: distant text mutation still invalidates',distant_mutation),('lifecycle: duplicate present cannot release queued accept',duplicate_present_pending),('lifecycle: diagnostic bounds privacy and no key authority',diagnostics_bounds)]:run(name,fn)
 run('lifecycle: host cancel echo cannot clear replacement input',cancel_echo)
 for name,fn in [('remote cancel: exact real ordering with unscoped old echo',lambda:delayed_cancel_race(False)),('remote cancel: exact real ordering with scoped stale cancel',lambda:delayed_cancel_race(True)),('remote cancel: selection-only observation has a fresh version',selection_cancel_race),('remote cancel: current observation clears gate and keys pass through',current_cancel),('remote cancel: no candidates clears pending observation',no_candidate_cancel),('remote cancel: another target cannot cancel current gate',other_target_cancel),('remote cancel: browser context invalidation still clears gate',context_cancel)]:run(name,fn)
 browser.close()
out=args.output;out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(json.dumps({'environment':platform.platform(),'scope':'Synthetic DOM and mocked bridge; not installed Edge/native messaging acceptance','scriptSha256':hashlib.sha256(args.script.read_bytes()).hexdigest(),'browserVersion':browser_version,'channel':None if args.executable else args.channel,'executable':args.executable,'playwrightVersion':version('playwright'),'chromiumSandbox':True,'results':results},indent=2)+'\n',encoding='utf-8')
print(json.dumps([{k:v for k,v in result.items() if k!='trace'} for result in results],indent=2));raise SystemExit(any(x['status']=='FAIL' for x in results))
