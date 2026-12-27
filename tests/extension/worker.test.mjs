import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
const source=readFileSync(new URL('../../extension/edge/dist/worker.js',import.meta.url),'utf8');
class Event {listeners=[];addListener(fn){this.listeners.push(fn);}removeListener(fn){this.listeners=this.listeners.filter(x=>x!==fn);}emit(...args){for(const fn of [...this.listeners])fn(...args);}}
class Port {constructor(name,sender){this.name=name;this.sender=sender;this.onMessage=new Event();this.onDisconnect=new Event();this.sent=[];this.closed=false;}postMessage(m){if(this.closed)throw new Error('closed');this.sent.push(m);}disconnect(){if(this.closed)return;this.closed=true;this.onDisconnect.emit();}}
const flush=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));};
async function setup(overrides={}){
 const native=new Port('native');const env={allowed:true,active:true,focused:true,origin:'https://example.com',...overrides};
 const state={origins:['https://example.com'],scripts:[],injections:[]};
 const chrome={runtime:{id:'a'.repeat(32),lastError:undefined,onConnect:new Event(),onInstalled:new Event(),onMessage:new Event(),connectNative:()=>native},
 permissions:{contains:async()=>env.allowed,onAdded:new Event(),onRemoved:new Event()},storage:{local:{get:async()=>({origins:[...state.origins]}),set:async value=>{if(Array.isArray(value.origins))state.origins=[...value.origins];}}},
 scripting:{getRegisteredContentScripts:async()=>state.scripts,unregisterContentScripts:async()=>{state.scripts=[];},registerContentScripts:async scripts=>{state.scripts=scripts;},executeScript:async args=>{state.injections.push(args);return[];}},
 tabs:{get:async id=>({id,url:env.origin+'/chat',windowId:7,active:env.active}),query:async()=>[{id:1,url:env.origin+'/chat',windowId:7,active:env.active},{id:2,url:'https://other.example/chat',windowId:7,active:false}],onActivated:new Event(),onRemoved:new Event()},
 windows:{get:async()=>({focused:env.focused})},contextMenus:{removeAll:async()=>{},create(){},onClicked:new Event()}};
 vm.runInNewContext(source,{chrome,crypto:webcrypto,TextEncoder,URL,Map,Set,Date,Promise,console});
 const port=new Port('typing-editor-v1',{id:chrome.runtime.id,tab:{id:1,windowId:7},documentId:'document-a',frameId:0,url:'https://example.com/chat'});
 chrome.runtime.onConnect.emit(port);await flush();
 let epoch=native.sent.find(m=>m.type==='hello')?.epoch;
 function ready(){native.onMessage.emit({v:1,type:'ready',channel:'',epoch,seq:0,payload:{enabled:true,keys:{next:'Shift+Space',previous:'Ctrl+Shift+Space',accept:'Tab',lookup:'Ctrl+Alt+Space'}}});}
 function send(type='observe',seq=1,payload={snapshot:{site:'https://forged.invalid'}}){port.onMessage.emit({v:1,type,seq,payload});}
 if(epoch)ready();
 return {native,port,env,state,chrome,send,epoch,ready};
}
await test('worker derives origin and document channel, not content-supplied identity',async()=>{const h=await setup();h.send();const m=h.native.sent.find(x=>x.type==='observe');assert.equal(m.payload.snapshot.site,'https://example.com');assert.ok(m.channel.startsWith('1/document-a/'));assert.equal(m.epoch,h.epoch);});
await test('ungranted sites cannot connect',async()=>{const h=await setup({allowed:false});assert.equal(h.port.closed,true);assert.equal(h.native.sent.length,0);});
await test('foreign extension senders are rejected',async()=>{const h=await setup();const p=new Port('typing-editor-v1',{id:'b'.repeat(32),tab:{id:1,windowId:7},documentId:'x',frameId:0,url:'https://example.com'});h.chrome.runtime.onConnect.emit(p);assert.equal(p.closed,true);});
await test('subframes are not silently granted access',async()=>{const h=await setup();const p=new Port('typing-editor-v1',{id:h.chrome.runtime.id,tab:{id:1,windowId:7},documentId:'x',frameId:4,url:'https://example.com'});h.chrome.runtime.onConnect.emit(p);assert.equal(p.closed,true);});
await test('unsupported page message type is refused',async()=>{const h=await setup();h.send('execute');assert.equal(h.native.sent.filter(m=>m.type==='execute').length,0);});
await test('replayed source sequence is refused',async()=>{const h=await setup();h.send('observe',2);h.send('observe',2);h.send('observe',1);assert.equal(h.native.sent.filter(m=>m.type==='observe').length,1);});
await test('context capture revalidates the top-frame grant without consuming editor source sequence',async()=>{
 const h=await setup();h.send('observe',1);
 h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',frameId:0,selectionText:'app-example'}, {id:1,windowId:7});
 await flush();h.send('observe',2);
 const messages=h.native.sent.filter(m=>m.channel);
 assert.deepEqual(messages.map(m=>m.seq),[1,2,3]);assert.equal(messages[1].type,'capture');
 assert.equal(messages[1].payload.text,'app-example');
});
await test('a stale document binding cannot capture selection after cross-origin navigation',async()=>{
 const h=await setup();h.env.origin='https://ungranted.example';
 h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',selectionText:'private-text'}, {id:1,windowId:7});
 await flush();assert.equal(h.native.sent.filter(m=>m.type==='capture').length,0);
});
await test('revoked permissions prevent context capture despite a retained port',async()=>{
 const h=await setup();h.env.allowed=false;
 h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',selectionText:'private-text'}, {id:1,windowId:7});
 await flush();assert.equal(h.native.sent.filter(m=>m.type==='capture').length,0);
});
await test('background or unfocused tabs cannot capture selection',async()=>{
 for(const option of [{active:false},{focused:false}]){
  const h=await setup(option);
  h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',selectionText:'private-text'}, {id:1,windowId:7});
  await flush();assert.equal(h.native.sent.filter(m=>m.type==='capture').length,0);
 }
});
await test('capture does not forward subframe selections or excessive UTF-8 bytes',async()=>{
 const h=await setup();
 h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',frameId:2,selectionText:'private-text'}, {id:1,windowId:7});
 h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',selectionText:'😀'.repeat(20000)}, {id:1,windowId:7});
 await flush();assert.equal(h.native.sent.filter(m=>m.type==='capture').length,0);
});
await test('disconnected document cannot complete pending context capture',async()=>{
 const h=await setup();
 h.chrome.contextMenus.onClicked.emit({menuItemId:'typing-add',selectionText:'private-text'}, {id:1,windowId:7});
 h.port.disconnect();
 await flush();assert.equal(h.native.sent.filter(m=>m.type==='capture').length,0);
});
await test('valid active document receives one apply',async()=>{const h=await setup();h.send();const target=h.native.sent.find(m=>m.type==='observe');h.native.onMessage.emit({...target,type:'apply',payload:{operationId:'op',text:'chosen'}});await flush();assert.equal(h.port.sent.filter(m=>m.type==='apply').length,1);});
await test('background tab never receives an apply',async()=>{const h=await setup({active:false});h.send();const target=h.native.sent.find(m=>m.type==='observe');h.native.onMessage.emit({...target,type:'apply',payload:{operationId:'op',text:'chosen'}});await flush();assert.equal(h.port.sent.filter(m=>m.type==='apply').length,0);assert.equal(h.native.sent.at(-1).payload.status,'RejectedBeforeEdit');});
await test('inactive browser window never receives an apply',async()=>{const h=await setup({focused:false});h.send();const target=h.native.sent.find(m=>m.type==='observe');h.native.onMessage.emit({...target,type:'apply',payload:{operationId:'op'}});await flush();assert.equal(h.port.sent.filter(m=>m.type==='apply').length,0);});
await test('origin navigation rejects pending insertion',async()=>{const h=await setup();h.send();const target=h.native.sent.find(m=>m.type==='observe');h.env.origin='https://other.example';h.native.onMessage.emit({...target,type:'apply',payload:{operationId:'op'}});await flush();assert.equal(h.port.sent.filter(m=>m.type==='apply').length,0);});
await test('revoked permission is checked at apply',async()=>{const h=await setup();h.send();const target=h.native.sent.find(m=>m.type==='observe');h.env.allowed=false;h.native.onMessage.emit({...target,type:'apply',payload:{operationId:'op'}});await flush();assert.equal(h.port.sent.filter(m=>m.type==='apply').length,0);});
await test('permission removal immediately closes the document connection',async()=>{const h=await setup();h.send();h.env.allowed=false;h.chrome.permissions.onRemoved.emit({origins:['https://example.com/*']});await flush();assert.equal(h.port.closed,true);assert.ok(h.native.sent.some(m=>m.type==='cancel'));});
await test('permission addition survives popup loss by reconciling storage registration and the live matching tab',async()=>{
 const h=await setup({origin:'http://127.0.0.1:64545'});h.state.origins=[];h.state.scripts=[];h.state.injections=[];
 h.chrome.permissions.onAdded.emit({origins:['http://127.0.0.1:64545/*']});await flush();
 assert.deepEqual(h.state.origins,['http://127.0.0.1:64545']);
 assert.equal(h.state.scripts.length,1);assert.equal(h.state.scripts[0].id,'typing-enabled');
 assert.deepEqual(Array.from(h.state.scripts[0].matches),['http://127.0.0.1:64545/*']);assert.deepEqual(Array.from(h.state.scripts[0].js),['content.js']);
 assert.equal(h.state.injections.length,1);assert.equal(h.state.injections[0].target.tabId,1);assert.deepEqual(Array.from(h.state.injections[0].files),['content.js']);
});
await test('permission addition ignores wildcard or non-web patterns when reconstructing saved origins',async()=>{
 const h=await setup();h.state.origins=[];h.state.scripts=[];h.state.injections=[];
 h.chrome.permissions.onAdded.emit({origins:['https://*/*','file:///*']});await flush();
 assert.deepEqual(h.state.origins,[]);assert.equal(h.state.scripts.length,0);assert.equal(h.state.injections.length,0);
});
await test('old native connection epochs are ignored',async()=>{const h=await setup();h.send();const target=h.native.sent.find(m=>m.type==='observe');h.native.onMessage.emit({...target,epoch:'old',type:'apply',payload:{operationId:'op'}});await flush();assert.equal(h.port.sent.filter(m=>m.type==='apply').length,0);});
await test('oversized content messages do not reach native runtime',async()=>{const h=await setup();h.send('capture',1,{text:'x'.repeat(250000)});assert.equal(h.native.sent.filter(m=>m.type==='capture').length,0);});
await test('native disconnect disables the adapter and clears live state',async()=>{const h=await setup();h.native.disconnect();assert.ok(h.port.sent.some(m=>m.type==='cancel'));assert.equal(h.port.sent.at(-1).payload.enabled,false);});
await test('host cancellation preserves observation identity on its document channel',async()=>{const h=await setup();h.send('observe',1,{snapshot:{targetId:'target-a',version:17}});const target=h.native.sent.find(m=>m.type==='observe');const cancel={...target,type:'cancel',payload:{targetId:'target-a',version:17}};h.native.onMessage.emit(cancel);assert.equal(h.port.sent.at(-1),cancel);h.native.onMessage.emit({...cancel,channel:'other-document'});assert.equal(h.port.sent.filter(m=>m.type==='cancel').length,1);});
await test('browser context invalidations have explicit document-wide scope',async()=>{const h=await setup();h.chrome.tabs.onActivated.emit({tabId:2});h.chrome.runtime.onMessage.emit({type:'groups',tab:1,groups:[]},{id:h.chrome.runtime.id},()=>{});h.native.disconnect();const cancels=h.port.sent.filter(m=>m.type==='cancel');assert.deepEqual(cancels.map(m=>m.payload.reason),['tab-switch','profile-change','disconnect']);assert.ok(cancels.every(m=>m.payload.scope==='context'));});
