'use strict';

// Test-only responder installed by DevTools in the isolated acceptance worker.
// The shipped worker/content bytes and their binding/authorization logic run unchanged.
// No native host is called, registered, or configured. No production test entrypoint.
function installProvider(origin) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || globalThis.__typingSynthetic) throw Error('Synthetic provider scope/ownership mismatch.');
  const original = chrome.runtime.connectNative;
  const channels = new Map(), ports = new Set();
  const counters = {connections:0,observations:0,presentations:0,forward:0,backward:0,accepts:0,cancels:0,confirmed:0,rejected:0,unknown:0,violations:0};
  const candidates = ['app-example-alpha', 'app-example-beta', 'app-example-gamma'];
  let hold = false, held = null, latest = null, messages = 0, permissionAttempt = null;
  const permissionObserver = (message,sender,respond) => {
    if(message?.type!=='typing-acceptance-permission'||sender.id!==chrome.runtime.id||sender.tab)return false;
    const data=message.payload;
    permissionAttempt={clicked:data.clicked===true,trusted:data.trusted===true,settled:data.settled===true,
      granted:typeof data.granted==='boolean'?data.granted:null,error:['gesture','pattern','other'].includes(data.error)?data.error:null};
    respond({ok:true});return false;
  };
  chrome.runtime.onMessage.addListener(permissionObserver);
  chrome.runtime.connectNative = function(name) {
    if (name !== 'com.nobodyworld.typing_assistant') throw Error('Unexpected synthetic host.');
    counters.connections++;
    const listeners = [], disconnects = [];
    let epoch, disconnected = false;
    const reply = message => queueMicrotask(() => { if (!disconnected) for (const listener of listeners) listener({v:1,seq:0,epoch,...message}); });
    const present = state => { counters.presentations++; reply({type:'present',channel:state.channel,session:state.session,revision:state.revision,payload:{version:state.snapshot.version}}); };
    const port = {
      onMessage:{addListener:fn=>listeners.push(fn)}, onDisconnect:{addListener:fn=>disconnects.push(fn)},
      disconnect() { disconnected=true; ports.delete(port); for(const fn of disconnects) fn(); },
      postMessage(message) {
        if (++messages > 512) { counters.violations++; return; }
        if (message.type === 'hello') {
          epoch=message.epoch;
          reply({type:'ready',channel:'',payload:{enabled:true,keys:{next:'Shift+Space',previous:'Ctrl+Shift+Space',accept:'Tab',lookup:'Ctrl+Alt+Space'}}}); return;
        }
        if (message.epoch !== epoch) { counters.violations++; return; }
        const state=channels.get(message.channel);
        if (message.type === 'observe') {
          const snapshot=message.payload.snapshot;
          if (snapshot?.site !== origin || typeof snapshot.expected !== 'string' || channels.size>16) { counters.violations++; return; }
          // Trusted typing observes intermediate tokens too. No match is not a protocol violation.
          if (!/^app-example(?:-[a-z]+)?$/.test(snapshot.expected)) { channels.delete(message.channel); return; }
          counters.observations++;
          latest={channel:message.channel,snapshot:structuredClone(snapshot),session:crypto.randomUUID(),revision:1,index:0};
          channels.set(message.channel,latest); present(latest);
        } else if (message.type === 'cycle' || message.type === 'accept') {
          if (!state || message.session!==state.session || message.revision!==state.revision) { counters.violations++; return; }
          if (message.type === 'cycle') {
            const direction=message.payload.direction;
            if (direction!==1 && direction!==-1) { counters.violations++; return; }
            counters[direction===1?'forward':'backward']++; state.index=(state.index+direction+candidates.length)%candidates.length; state.revision++; present(state);
          } else {
            counters.accepts++;
            const apply={type:'apply',channel:state.channel,session:state.session,revision:state.revision,
              payload:{operationId:crypto.randomUUID(),snapshot:structuredClone(state.snapshot),text:candidates[state.index],fromPicker:false}};
            if (hold) held=()=>reply(apply); else reply(apply);
          }
        } else if (message.type === 'cancel' || message.type === 'cancelAll') {
          counters.cancels++;
          if(message.type==='cancelAll') channels.clear(); else channels.delete(message.channel);
        } else if (message.type === 'editResult') {
          const key={AppliedConfirmed:'confirmed',RejectedBeforeEdit:'rejected',OutcomeUnknown:'unknown'}[message.payload.status];
          if(key)counters[key]++;else counters.violations++;
        }
      }
    };
    ports.add(port); return port;
  };
  const read = () => ({...counters,held:Boolean(held),index:latest?.index??null,revision:latest?.revision??null,
    session:latest?.session??null,observedFixtureToken:latest?.snapshot.expected==='app-example',
    provider:'synthetic-native-port',nativeCalls:0,permissionAttempt});
  globalThis.__typingSynthetic={origin,read,
    hold(){hold=true;}, release(){hold=false; const send=held; held=null; if(send)send(); return Boolean(send);},
    dispose(){for(const port of [...ports])port.disconnect();chrome.runtime.onMessage.removeListener(permissionObserver);
      chrome.runtime.connectNative=original;delete globalThis.__typingSynthetic;return {restored:chrome.runtime.connectNative===original};}
  };
  return {installed:true,origin,provider:'synthetic-native-port'};
}

// Explicit allowlist: even a future diagnostic field cannot export editor text.
function adapterProbe() {
  const trace=globalThis.__typingDiagnostics?.read()??[];
  const fields=['event','decision','reason','action','status','messageType','scope'];
  const words=new Set(['start','send','cancel','observe','present','key','edit-result','remote-cancel','mutation','stop',
    'accepted','ignored','intercepted','passed-through','valid-suggestion','no-gate','no-snapshot','target','version',
    'stale-presentation','focus','blur','hidden','navigation','input','selection','dismiss','remote','disconnect','finished',
    'next','previous','accept','cycle','cancel','observe','editResult','context','observation','AppliedConfirmed','RejectedBeforeEdit','OutcomeUnknown']);
  const events=trace.slice(-64).map(event=>{
    const safe={};
    for(const key of fields)if(typeof event[key]==='string')safe[key]=words.has(event[key])?event[key]:'other';
    for(const key of ['version','seq','queued','messageRevision'])if(Number.isSafeInteger(event[key]))safe[key]=event[key];
    for(const key of ['ready','pending','acceptRequested','focused','targetFocused','hidden'])if(typeof event[key]==='boolean')safe[key]=event[key];
    return safe;
  });
  return {installed:globalThis.__typingInstalled===true,diagnostics:typeof globalThis.__typingDiagnostics?.read==='function',
    frameTop:window===top,extensionId:chrome.runtime.id,events,truncated:trace.length>64};
}

module.exports={installProvider,adapterProbe};
