namespace TypingContent {
  type Wire = {v:number;type:string;channel?:string;epoch?:string;seq:number;session?:string;revision?:number;payload:Record<string,unknown>};
  type Snapshot = {targetId:string;version:number;start:number;end:number;selectionStart:number;selectionEnd:number;expected:string;before:string;after:string;site:string;kind:string;x:number;y:number;scale:number};
  type Gate = {session:string;revision:number;version:number;keys:KeyMap};
  type KeyMap = {next:string;previous:string;accept:string;lookup:string};
  type Intent = {type:'cycle';delta:number}|{type:'accept'};
  type Position = {node:Node;offset:number};
  type Chunk = {node:Text;start:number;end:number};
  type Linear = {text:string;chunks:Chunk[]};
  type Diagnostics = {start():void;stop():void;read():Record<string,unknown>[];markNativePopup(visible:boolean):void};
  const host = globalThis as typeof globalThis & {__typingInstalled?:boolean;__typingDiagnostics?:Diagnostics};
  if (!host.__typingInstalled) { host.__typingInstalled = true; start(); }
  function object(value:unknown):value is Record<string,unknown> { return typeof value==='object' && value!==null && !Array.isArray(value); }
  function isTextField(el:Element):el is HTMLInputElement|HTMLTextAreaElement { return el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement; }
  function eligible(node:Element|null):HTMLElement|null {
    if (!(node instanceof HTMLElement)) return null;
    if (node instanceof HTMLInputElement) return ['text','search'].includes(node.type) && !node.disabled && !node.readOnly && node.autocomplete!=='one-time-code' ? node : null;
    if (node instanceof HTMLTextAreaElement) return !node.disabled && !node.readOnly ? node : null;
    const root=node.closest<HTMLElement>('[contenteditable="true"],[contenteditable="plaintext-only"]');
    if (!root || root.getAttribute('aria-disabled')==='true' || root.querySelector('[contenteditable="false"],input,textarea,iframe,img,button')) return null;
    return root;
  }
  // This only traverses the eligible editor, never the conversation or surrounding page.
  function linear(root:Node):Linear {
    let text=''; const chunks:Chunk[]=[];
    function visit(n:Node):void {
      if(n.nodeType===Node.TEXT_NODE){const t=n as Text;chunks.push({node:t,start:text.length,end:text.length+t.data.length});text+=t.data;return;}
      if(n instanceof Element && n.tagName==='BR'){text+='\n';return;}
      if(n!==root && n instanceof Element && ['P','DIV','LI','PRE'].includes(n.tagName) && text.length>0 && !text.endsWith('\n')) text+='\n';
      n.childNodes.forEach(visit);
    }
    visit(root); return {text,chunks};
  }
  function offset(root:HTMLElement,node:Node,n:number,l:Linear):number|null {
    if(node.nodeType===Node.TEXT_NODE){const c=l.chunks.find(c=>c.node===node);return c?c.start+n:null;}
    if(node!==root && !root.contains(node)) return null;
    try {const r=document.createRange();r.selectNodeContents(root);r.setEnd(node,n);return linear(r.cloneContents()).text.length;} catch{return null;}
  }
  function position(root:HTMLElement,l:Linear,index:number):Position|null {
    // Prefer the following text chunk at a boundary; synthetic block separators are never token text.
    for(const c of l.chunks) if(index>=c.start && index<=c.end) return {node:c.node,offset:index-c.start};
    return index===0 && l.text.length===0?{node:root,offset:0}:null;
  }
  function state(root:HTMLElement):{text:string;start:number;end:number;linear?:Linear}|null {
    if(!root.isConnected || !eligible(root)) return null;
    if(isTextField(root)) {
      if(root.value.length>65536 || root.selectionStart===null || root.selectionEnd===null)return null;
      return {text:root.value,start:root.selectionStart,end:root.selectionEnd};
    }
    const l=linear(root); if(l.text.length>65536)return null;
    const selection=getSelection();if(!selection || selection.rangeCount!==1)return null;
    const r=selection.getRangeAt(0),start=offset(root,r.startContainer,r.startOffset,l),end=offset(root,r.endContainer,r.endOffset,l);
    return start===null || end===null?null:{text:l.text,start,end,linear:l};
  }
  function select(root:HTMLElement,start:number,end:number):boolean {
    if(isTextField(root)){root.setSelectionRange(start,end);return true;}
    const l=linear(root),a=position(root,l,start),b=position(root,l,end);if(!a||!b)return false;
    const r=document.createRange();r.setStart(a.node,a.offset);r.setEnd(b.node,b.offset);const s=getSelection();s?.removeAllRanges();s?.addRange(r);return Boolean(s);
  }
  function chord(e:KeyboardEvent,text:string):boolean {
    const p=text.toLowerCase().split('+');const key=p[p.length-1];
    const match=key==='space'?e.code==='Space':key==='tab'?e.code==='Tab':key==='tilde'?e.code==='Backquote':e.key.toLowerCase()===key;
    return match && e.ctrlKey===p.includes('ctrl') && e.shiftKey===p.includes('shift') && e.altKey===p.includes('alt') && !e.metaKey;
  }
  function before(text:string,index:number):string{let from=Math.max(0,index-32);if(from>0 && /[\uDC00-\uDFFF]/.test(text[from]) && /[\uD800-\uDBFF]/.test(text[from-1]))from--;return text.slice(from,index);}
  function after(text:string,index:number):string{let to=Math.min(text.length,index+32);if(to<text.length && /[\uD800-\uDBFF]/.test(text[to-1]) && /[\uDC00-\uDFFF]/.test(text[to]))to++;return text.slice(index,to);}
  function token(c:string|undefined):boolean{return Boolean(c && /[a-zA-Z0-9_.-]/.test(c));}
  function start():void {
    let port:chrome.Port|null=null,root:HTMLElement|null=null,gate:Gate|null=null,snapshot:Snapshot|null=null;
    let version=0,seq=0,ready=false,composing=false,picker=false,applying=false,pending=false,acceptRequested=false;
    let keys:KeyMap={next:'Shift+Space',previous:'Ctrl+Shift+Space',accept:'Tab',lookup:'Ctrl+Alt+Space'};
    let targetId='',suppressedStart:number|null=null,lastObserved='',snapshotText:string|null=null,queue:Intent[]=[];
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const operations=new Set<string>();
    // Opt-in, bounded, isolated-world diagnostics. Never retain draft/preview text or DOM nodes.
    let tracing=false;const events:Record<string,unknown>[]=[];
    function trace(event:string,detail:Record<string,unknown>={}):void {
      if(!tracing)return;
      events.push({at:Date.now(),elapsed:performance.now(),event,seq,version,ready,pending,acceptRequested,picker,applying,composing,
        focused:document.hasFocus(),targetFocused:Boolean(root && eligible(document.activeElement)===root),hidden:document.hidden,
        targetId,gate:gate?{session:gate.session,revision:gate.revision,version:gate.version}:null,
        snapshot:snapshot?{targetId:snapshot.targetId,version:snapshot.version,start:snapshot.start,end:snapshot.end,selectionStart:snapshot.selectionStart,selectionEnd:snapshot.selectionEnd}:null,
        queued:queue.length,...detail});
      if(events.length>256)events.shift();
    }
    host.__typingDiagnostics={
      start(){events.length=0;tracing=true;trace('start',{nativePopupVisibility:'unknown'});},
      stop(){trace('stop');tracing=false;},read(){return structuredClone(events);},
      markNativePopup(visible){if(typeof visible==='boolean')trace('native-popup-observation',{reportedVisible:visible,source:'owner',nativeSession:'unobserved'});}
    };
    const observer=new MutationObserver(records=>{
      if(applying)return;
      const kinds=[...new Set(records.map(r=>r.type))];
      // Framework render churn (including mutations already captured by input) is not a new target.
      // Keep both a live gate and an in-flight observation only after revalidating the complete text.
      if(snapshot && root && valid(snapshot,picker) && state(root)?.text===snapshotText){trace('mutation',{kinds,count:records.length,outcome:'preserved'});return;}
      const oldGate=gate,hadSnapshot=Boolean(snapshot);
      version++;invalidate('mutation',false);observe();
      // A replacement observe resets the host's old session. If no eligible observation can be
      // sent, explicitly cancel it instead of leaving a native popup with no local gate.
      if(!snapshot && (oldGate || hadSnapshot))send('cancel',{reason:'mutation'},oldGate?.session??'',oldGate?.revision??0);
      trace('mutation',{kinds,count:records.length,outcome:snapshot?'reobserved':'cancelled'});
    });
    function send(type:string,payload:Record<string,unknown>={},session=gate?.session??'',revision=gate?.revision??0):void {
      trace('send',{messageType:type,messageSession:session,messageRevision:revision,nextSeq:seq+1});
      try{port?.postMessage({v:1,type,seq:++seq,session,revision,payload});}catch{disconnect();}
    }
    function disconnect():void {ready=false;invalidate('disconnect',false);port=null;}
    function connect():void {
      if(port)return;
      try {port=chrome.runtime.connect({name:'typing-editor-v1'});port.onMessage.addListener(receive);port.onDisconnect.addListener(disconnect);} catch {disconnect();}
    }
    function invalidate(reason:string,notify=true):void {
      trace('cancel',{reason,notify});
      if(notify && (gate||snapshot))send('cancel',{reason});
      gate=null;snapshot=null;snapshotText=null;queue=[];pending=false;acceptRequested=false;picker=false;clearTimeout(timeout);lastObserved='';
    }
    function bind(el:HTMLElement|null):void {
      if(el===root)return;
      invalidate('focus');observer.disconnect();root=el;targetId=crypto.randomUUID();version++;suppressedStart=null;
      if(root && !isTextField(root))observer.observe(root,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['contenteditable','aria-disabled']});
    }
    function capture(kind='token'):Snapshot|null {
      if(!root || composing || !document.hasFocus())return null;
      const s=state(root);if(!s)return null;
      let start=s.start,end=s.end;
      if(kind==='token'){
        if(start!==end || token(s.text[end]))return null;
        while(start>0 && token(s.text[start-1]))start--;
        if(start===end || end-start>256)return null;
      }
      const rect=root.getBoundingClientRect();
      let x=rect.left,y=Math.min(rect.bottom,rect.top+32);
      if(!isTextField(root)) {const selection=getSelection();if(selection?.rangeCount){const r=selection.getRangeAt(0).cloneRange();r.collapse(false);const cr=r.getBoundingClientRect();if(cr.height>0){x=cr.left;y=cr.bottom;}}}
      return {targetId,version,start,end,selectionStart:s.start,selectionEnd:s.end,expected:s.text.slice(start,end),before:before(s.text,start),after:after(s.text,end),site:location.origin,kind,x:window.screenX+x,y:window.screenY+(window.outerHeight-window.innerHeight)+y,scale:window.devicePixelRatio};
    }
    function openPicker(scope:'repos'|'prompts',trigger=false):void {
      const s=capture(scope);if(!s)return;
      const current=root?state(root):null;
      if(trigger && current){s.start-=3;s.expected=current.text.slice(s.start,s.end);s.before=before(current.text,s.start);}
      invalidate('picker');s.version=++version;snapshot=s;snapshotText=current?.text??null;picker=true;send('picker',{snapshot:s,scope});
    }
    function observe():void {
      if(!ready || picker || composing || applying || document.hidden || !document.hasFocus())return;
      bind(eligible(document.activeElement));if(!root)return;
      const current=state(root);if(!current)return;
      const prefix=current.text.slice(0,current.end);
      if(current.start===current.end && /(?:^|\s)~[rp] $/.test(prefix)) {openPicker(prefix.endsWith('~p ')?'prompts':'repos',true);return;}
      const s=capture();
      if(!s){if(gate)invalidate('range');suppressedStart=null;return;}
      if(suppressedStart===s.start)return;
      if(suppressedStart!==s.start)suppressedStart=null;
      const identity=JSON.stringify(s);
      if(identity===lastObserved)return;
      // Each emitted observation has its own version, including selection-only recaptures.
      // A delayed cancel for an earlier observation must not target this one.
      s.version=++version;
      gate=null;queue=[];pending=false;snapshot=s;snapshotText=current.text;lastObserved=JSON.stringify(s);trace('observe');send('observe',{snapshot:s});
    }
    function pump():void {
      if(pending || !gate || !snapshot || queue.length===0)return;
      const intent=queue.shift()!;pending=true;if(intent.type==='accept')acceptRequested=true;
      send(intent.type,intent.type==='cycle'?{direction:intent.delta}:{});
      timeout=setTimeout(()=>invalidate('timeout'),1500);
    }
    function valid(s:Snapshot,fromPicker:boolean):boolean {
      if(!root || s.targetId!==targetId || s.version!==version || composing || !document.hasFocus() || document.hidden || eligible(document.activeElement)!==root)return false;
      if(!fromPicker && picker)return false;
      const current=state(root);return Boolean(current && current.start===s.selectionStart && current.end===s.selectionEnd && current.text.slice(s.start,s.end)===s.expected && before(current.text,s.start)===s.before && after(current.text,s.end)===s.after);
    }
    async function apply(m:Wire):Promise<void> {
      const p=m.payload,op=p.operationId,s=p.snapshot,text=p.text;
      if(typeof op!=='string' || operations.has(op) || !object(s) || typeof text!=='string' || new TextEncoder().encode(text).length>65536)return;
      operations.add(op);if(operations.size>256)operations.delete(operations.values().next().value!);
      let result='RejectedBeforeEdit';
      const expected=s as unknown as Snapshot;
      const authorized=p.fromPicker===true?picker:Boolean(acceptRequested && gate && m.session===gate.session);
      if(authorized && snapshot && ['targetId','version','start','end','selectionStart','selectionEnd','expected','before','after'].every(k => (expected as unknown as Record<string,unknown>)[k] === (snapshot as unknown as Record<string,unknown>)[k]) && valid(expected,p.fromPicker===true) && root){
        const target=root, originalTarget=targetId, before=state(target)!;
        const wanted=before.text.slice(0,expected.start)+text+before.text.slice(expected.end);
        if(wanted.length>65536){send('editResult',{operationId:op,status:'RejectedBeforeEdit'},m.session??'',m.revision??0);invalidate('field-limit',false);return;}
        applying=true;
        try {
          if(select(target,expected.start,expected.end)){
            // No value/innerHTML overwrite fallback. This compatibility operation must preserve editor undo.
            const success=document.execCommand('insertText',false,text);
            observer.takeRecords();version++;
            // Confirm across two render opportunities, without retrying or undoing an uncertain edit.
            await new Promise<void>(resolve=>{let finished=false;const done=()=>{if(!finished){finished=true;resolve();}};setTimeout(done,100);requestAnimationFrame(()=>requestAnimationFrame(done));});
            const after=state(target);
            result=success && target===root && originalTarget===targetId && document.hasFocus() && eligible(document.activeElement)===target && after?.text===wanted && after.start===expected.start+text.length && after.end===after.start?'AppliedConfirmed':'OutcomeUnknown';
          }
        }catch{result='OutcomeUnknown';}
        finally{applying=false;}
      }
      send('editResult',{operationId:op,status:result},m.session??'',m.revision??0);
      trace('edit-result',{status:result});
      invalidate('finished',false);
    }
    function receive(raw:unknown):void {
      if(!object(raw) || raw.v!==1 || typeof raw.type!=='string' || !object(raw.payload))return;
      const m=raw as unknown as Wire;
      if(m.type==='ready'){
        ready=m.payload.enabled===true;
        if(object(m.payload.keys) && ['next','previous','accept','lookup'].every(k=>typeof (m.payload.keys as Record<string,unknown>)[k]==='string'))keys=m.payload.keys as unknown as KeyMap;
        if(!ready)invalidate('paused',false);else observe();return;
      }
      if(m.type==='cancel'){
        // Only worker-owned context changes are document-wide. Host cancellations identify
        // the observation, even before its first present (when there is no session gate).
        const context=m.payload.scope==='context';
        const reason=context?null:!snapshot?'no-snapshot':m.payload.targetId!==snapshot.targetId?'target':m.payload.version!==snapshot.version?'version':null;
        trace('remote-cancel',{decision:reason?'ignored':'accepted',reason,scope:context?'context':'observation',
          messageTargetId:typeof m.payload.targetId==='string'?m.payload.targetId.slice(0,128):null,
          messageVersion:typeof m.payload.version==='number'?m.payload.version:null,messageSession:m.session?.slice(0,128),messageRevision:m.revision});
        if(!reason)invalidate('remote',false);return;
      }
      if(m.type==='present'){
        const reason=!snapshot?'no-snapshot':m.payload.version!==version?'version':!m.session || !Number.isSafeInteger(m.revision) || m.revision!<1?'identity':picker?'picker':!valid(snapshot,false)?'target':gate && (m.session!==gate.session || m.revision!<=gate.revision)?'stale-presentation':null;
        trace('present',{decision:reason?'ignored':'accepted',reason,messageSession:m.session?.slice(0,128),messageRevision:m.revision,messageVersion:m.payload.version});
        if(reason)return;
        gate={session:m.session!,revision:m.revision!,version,keys};pending=false;clearTimeout(timeout);pump();return;
      }
      if(m.type==='apply'){void apply(m);return;}
      if(m.type==='pickerOpen'){picker=true;return;}
      if(m.type==='captureRequest'){
        const s=root?state(root):null;
        if(s && s.start!==s.end)send('capture',{text:s.text.slice(s.start,s.end)});
      }
    }
    document.addEventListener('focusin',()=>{connect();bind(eligible(document.activeElement));observe();},true);
    document.addEventListener('input',()=>{if(applying)return;version++;invalidate('input');observe();},true);
    document.addEventListener('compositionstart',()=>{composing=true;invalidate('composition');},true);
    document.addEventListener('compositionend',()=>{composing=false;version++;observe();},true);
    document.addEventListener('selectionchange',()=>{if(applying)return;queueMicrotask(()=>{
      if(picker){const s=root?state(root):null;if(!s || !snapshot || s.start!==snapshot.selectionStart || s.end!==snapshot.selectionEnd)invalidate('selection');return;}
      if(snapshot){const s=capture();if(!s || s.start!==snapshot.start || s.end!==snapshot.end || s.selectionStart!==snapshot.selectionStart){invalidate('selection');}}
      observe();
    });},true);
    document.addEventListener('visibilitychange',()=>{if(document.hidden)invalidate('hidden');},true);
    window.addEventListener('blur',()=>{if(!picker)invalidate('blur');});
    window.addEventListener('focus',()=>{connect();if(!picker)observe();});
    window.addEventListener('pagehide',()=>{invalidate('navigation');port?.disconnect();observer.disconnect();});
    document.addEventListener('keydown',(e:KeyboardEvent)=>{
      const action=chord(e,keys.next)?'next':chord(e,keys.previous)?'previous':chord(e,keys.accept)?'accept':chord(e,keys.lookup)?'lookup':e.key==='Escape'?'dismiss':null;
      if(!action)return;
      const blocked=!e.isTrusted?'untrusted':!ready?'not-ready':composing || e.isComposing?'composition':e.getModifierState('AltGraph')?'alt-graph':!root || eligible(document.activeElement)!==root?'focus':null;
      if(blocked){trace('key',{action,decision:'passed-through',reason:blocked,repeat:e.repeat});return;}
      if(action==='lookup'){e.preventDefault();e.stopImmediatePropagation();trace('key',{action,decision:'intercepted',reason:'explicit-lookup',repeat:e.repeat});if(!e.repeat)openPicker('repos');return;}
      if(e.key==='Escape' && (gate || picker)){
        e.preventDefault();e.stopImmediatePropagation();trace('key',{action,decision:'intercepted',reason:'dismiss'});suppressedStart=snapshot?.start??null;invalidate('dismiss');return;
      }
      if(!gate || !snapshot || !valid(snapshot,false)){trace('key',{action,decision:'passed-through',reason:!gate?'no-gate':!snapshot?'no-snapshot':'invalid-target',repeat:e.repeat});return;}
      let intent:Intent|null=null;
      if(chord(e,keys.next))intent={type:'cycle',delta:1};
      else if(chord(e,keys.previous))intent={type:'cycle',delta:-1};
      else if(chord(e,keys.accept))intent={type:'accept'};
      if(!intent)return;
      e.preventDefault();e.stopImmediatePropagation();
      trace('key',{action,decision:'intercepted',reason:'valid-suggestion',repeat:e.repeat});
      if(intent.type==='accept' && (e.repeat || queue.some(q=>q.type==='accept')))return;
      if(queue.length<50)queue.push(intent);pump();
    },true);
    connect();bind(eligible(document.activeElement));
  }
}
