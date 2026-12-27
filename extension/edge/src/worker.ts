namespace TypingWorker {
  type Wire={v:number;type:string;channel:string;epoch:string;seq:number;session:string;revision:number;payload:Record<string,unknown>};
  type Binding={port:chrome.Port;tab:number;document:string;origin:string;lastSeq:number;outSeq:number};
  const clients=new Map<string,Binding>();let native:chrome.Port|null=null,epoch=crypto.randomUUID(),nativeReady=false;
  let lastAttempt=0;let nativeKeys:Record<string,unknown>={};let lastStatus='Open the Windows companion, then press Reconnect.';
  const tabGroups=new Map<number,string[]>();
  function object(x:unknown):x is Record<string,unknown>{return typeof x==='object' && x!==null && !Array.isArray(x);}
  function post(p:chrome.Port,m:unknown):void{try{p.postMessage(m);}catch{/* A disconnected document cannot receive future edits. */}}
  function broadcast(m:unknown):void{for(const c of clients.values())post(c.port,m);}
  function cancelAll(reason:string):void{broadcast({v:1,type:'cancel',seq:0,payload:{scope:'context',reason}});}
  function connect(force=false):void {
    if(native || (!force && Date.now()-lastAttempt<10000))return;lastAttempt=Date.now();epoch=crypto.randomUUID();
    try{
      native=chrome.runtime.connectNative('com.nobodyworld.typing_assistant');
      native.onMessage.addListener(receive);
      native.onDisconnect.addListener(()=>{void chrome.runtime.lastError;native=null;nativeReady=false;lastStatus='Companion disconnected. Start it, then reconnect.';cancelAll('disconnect');broadcast({v:1,type:'ready',seq:0,payload:{enabled:false}});});
      native.postMessage({v:1,type:'hello',channel:'',epoch,seq:0,payload:{client:'edge',protocol:1}});
    }catch{native=null;nativeReady=false;lastStatus='Native host registration is missing.';}
  }
  function receive(raw:unknown):void {
    if(!object(raw) || raw.v!==1 || raw.epoch!==epoch || !object(raw.payload) || typeof raw.type!=='string')return;
    const m=raw as unknown as Wire;
    if(m.type==='ready' && !m.channel){nativeReady=m.payload.enabled===true;nativeKeys=object(m.payload.keys)?m.payload.keys:{};lastStatus=nativeReady?'Connected. Completion is enabled on granted sites.':'Companion is paused.';broadcast(m);return;}
    const c=clients.get(m.channel);if(!c)return;
    if(m.type==='apply'){
      // Recheck the browser-owned document binding immediately before forwarding any edit.
      void chrome.tabs.get(c.tab).then(async tab=>{
        const win=await chrome.windows.get(tab.windowId); const allowed=await chrome.permissions.contains({origins:[c.origin+'/*']});
        if(!allowed || !tab.active || !win.focused || !tab.url || new URL(tab.url).origin!==c.origin || clients.get(m.channel)!==c){native?.postMessage({...m,type:'editResult',seq:++c.outSeq,payload:{operationId:m.payload.operationId,status:'RejectedBeforeEdit'}});return;}
        post(c.port,m);
      }).catch(()=>{ /* disconnected target: host times out to unknown, never retries */ });
    }else post(c.port,m);
  }
  chrome.runtime.onConnect.addListener(port=>{
    const s=port.sender;
    if(port.name!=='typing-editor-v1' || s?.id!==chrome.runtime.id || s.tab?.id===undefined || !s.documentId || s.frameId!==0 || !s.url){port.disconnect();return;}
    let origin:string;try{origin=new URL(s.url).origin;}catch{port.disconnect();return;}
    if(!/^https?:\/\//.test(origin)){port.disconnect();return;}
    const channel=`${s.tab.id}/${s.documentId}/${crypto.randomUUID()}`;
    void chrome.permissions.contains({origins:[origin+'/*']}).then(allowed=>{
      if(!allowed){port.disconnect();return;}
      clients.get(channel)?.port.disconnect();const binding:Binding={port,tab:s.tab!.id!,document:s.documentId!,origin,lastSeq:0,outSeq:0};clients.set(channel,binding);
      connect();
      if(nativeReady)post(port,{v:1,type:'ready',seq:0,payload:{enabled:true,keys:nativeKeys}});
      port.onMessage.addListener(raw=>{
        if(!object(raw) || raw.v!==1 || !Number.isSafeInteger(raw.seq) || Number(raw.seq)<=binding.lastSeq || !object(raw.payload) || !['observe','cycle','accept','cancel','picker','editResult','capture'].includes(String(raw.type)))return;
        binding.lastSeq=Number(raw.seq);
        if(new TextEncoder().encode(JSON.stringify(raw)).length>240000)return;
        if(!nativeReady){connect();return;}
        const payload={...raw.payload};
        if(object(payload.snapshot))payload.snapshot={...payload.snapshot,site:origin,groupIds:tabGroups.get(binding.tab)??null};
        native?.postMessage({...raw,seq:++binding.outSeq,channel,epoch,payload});
      });
      port.onDisconnect.addListener(()=>{
        if(clients.get(channel)!==binding)return;clients.delete(channel);
        native?.postMessage({v:1,type:'cancel',channel,epoch,seq:++binding.outSeq,payload:{reason:'document-disconnected'}});
      });
    }).catch(()=>port.disconnect());
  });
  async function refreshScripts():Promise<void>{
    const settings=await chrome.storage.local.get(['origins']);const origins=Array.isArray(settings.origins)?settings.origins.filter((x):x is string=>typeof x==='string'):[];
    const allowed:string[]=[];for(const origin of origins)if(await chrome.permissions.contains({origins:[origin+'/*']}))allowed.push(origin+'/*');
    for(const [channel,c] of [...clients]) { if(!allowed.includes(c.origin+'/*')){
      native?.postMessage({v:1,type:'cancel',channel,epoch,seq:++c.outSeq,payload:{reason:'document-disconnected'}});
      post(c.port,{v:1,type:'ready',seq:0,payload:{enabled:false}});c.port.disconnect();clients.delete(channel);
    }}
    const old=await chrome.scripting.getRegisteredContentScripts();if(old.some(s=>s.id==='typing-enabled'))await chrome.scripting.unregisterContentScripts({ids:['typing-enabled']});
    if(allowed.length)await chrome.scripting.registerContentScripts([{id:'typing-enabled',matches:allowed,js:['content.js'],runAt:'document_idle',allFrames:false,persistAcrossSessions:true}]);
  }
  function grantedOrigin(pattern:string):string|null {
    if(!pattern.endsWith('/*'))return null;
    const raw=pattern.slice(0,-2);if(raw.includes('*'))return null;
    try{const url=new URL(raw);return ['http:','https:'].includes(url.protocol) && url.pathname==='/' ? url.origin : null;}catch{return null;}
  }
  async function reconcileAddedPermissions(permission:chrome.permissions.Permissions):Promise<void>{
    const added=[...new Set((permission.origins??[]).map(grantedOrigin).filter((x):x is string=>x!==null))];
    if(!added.length)return;
    const saved=await chrome.storage.local.get(['origins']);
    const origins=Array.isArray(saved.origins)?saved.origins.filter((x):x is string=>typeof x==='string'):[];
    await chrome.storage.local.set({origins:[...new Set([...origins,...added])]});
    await refreshScripts();
    for(const tab of await chrome.tabs.query({})){
      if(tab.id===undefined || !tab.url)continue;
      let origin:string;try{origin=new URL(tab.url).origin;}catch{continue;}
      if(!added.includes(origin))continue;
      try{await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});}
      catch{/* A matching tab can navigate while permission reconciliation is running. */}
    }
  }
  chrome.permissions.onAdded.addListener(permission=>{void reconcileAddedPermissions(permission);});
  chrome.permissions.onRemoved.addListener(()=>{void refreshScripts();});
  chrome.runtime.onInstalled.addListener(()=>{void refreshScripts();void chrome.contextMenus.removeAll().then(()=>chrome.contextMenus.create({id:'typing-add',title:'Add to Typing Assistant…',contexts:['selection']}));});
  chrome.runtime.onMessage.addListener((raw,sender,respond)=>{
    if(sender.id!==chrome.runtime.id || sender.tab || !object(raw))return false;
    if(raw.type==='status'){respond({connected:nativeReady,status:lastStatus,extensionId:chrome.runtime.id});return false;}
    if(raw.type==='reconnect'){connect(true);respond({ok:true});return false;}
    if(raw.type==='refresh'){void refreshScripts().then(()=>respond({ok:true})).catch(()=>respond({ok:false}));return true;}
    if(raw.type==='groups' && typeof raw.tab==='number' && Array.isArray(raw.groups)){
      cancelAll('profile-change');native?.postMessage({v:1,type:'cancelAll',channel:'',epoch,seq:0,payload:{reason:'profile-change'}});
      tabGroups.set(raw.tab,raw.groups.filter((x):x is string=>typeof x==='string' && x.length<=128).slice(0,20));respond({ok:true});return false;
    }
    return false;
  });
  chrome.tabs.onActivated.addListener(()=>{cancelAll('tab-switch');native?.postMessage({v:1,type:'cancelAll',channel:'',epoch,seq:0,payload:{reason:'tab-switch'}});});
  chrome.tabs.onRemoved.addListener(id=>tabGroups.delete(id));
  chrome.contextMenus.onClicked.addListener((info,tab)=>{
    const tabId=tab?.id, windowId=tab?.windowId, selection=info.selectionText;
    // A top-frame selection is an explicit user action, not permission to use a
    // stale channel after navigation or a selection from an ungranted subframe.
    if(info.menuItemId!=='typing-add' || (info.frameId!==undefined && info.frameId!==0) ||
       !nativeReady || tabId===undefined || windowId===undefined || !selection || new TextEncoder().encode(selection).length>65536)return;
    const binding=[...clients.entries()].find(([,c])=>c.tab===tabId);if(!binding)return;
    const [channel,client]=binding;
    void (async()=>{
      try{
        const current=await chrome.tabs.get(tabId);
        if(!current.active || !current.url || current.windowId!==windowId || new URL(current.url).origin!==client.origin)return;
        const window=await chrome.windows.get(current.windowId);
        if(!window.focused || !await chrome.permissions.contains({origins:[client.origin+'/*']}))return;
        if(!nativeReady || !native || clients.get(channel)!==client)return;
        native.postMessage({v:1,type:'capture',channel,epoch,seq:++client.outSeq,payload:{text:selection}});
      }catch{/* Navigation, permission change or target loss: do not capture. */}
    })();
  });
}
