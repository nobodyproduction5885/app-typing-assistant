namespace TypingPopup {
  const status=document.getElementById('status')!,originLabel=document.getElementById('origin')!,id=document.getElementById('extensionId')!;
  let tab:chrome.Tab|undefined,origin='';
  async function update():Promise<void>{
    const result=await chrome.runtime.sendMessage({type:'status'}) as {status:string;extensionId:string};status.textContent=result.status;id.textContent=result.extensionId;
    [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    try{origin=new URL(tab?.url??'').origin;}catch{origin='';}
    originLabel.textContent=/^https?:\/\//.test(origin)?origin:'This page does not permit the extension.';
  }
  document.getElementById('enable')!.addEventListener('click',async()=>{
    if(!/^https?:\/\//.test(origin) || tab?.id===undefined)return;
    try{
      if(!await chrome.permissions.request({origins:[origin+'/*']}))return;
      const saved=await chrome.storage.local.get(['origins']);const origins=Array.isArray(saved.origins)?saved.origins:[];
      await chrome.storage.local.set({origins:[...new Set([...origins,origin])]});await chrome.runtime.sendMessage({type:'refresh'});
      await chrome.scripting.executeScript({target:{tabId:tab.id},files:['content.js']});status.textContent='Site enabled. Focus your editor.';
    }catch{status.textContent='Could not enable this page. Refresh it and try again.';}
  });
  document.getElementById('disable')!.addEventListener('click',async()=>{
    if(!origin)return;await chrome.permissions.remove({origins:[origin+'/*']});const saved=await chrome.storage.local.get(['origins']);
    await chrome.storage.local.set({origins:(Array.isArray(saved.origins)?saved.origins:[]).filter(x=>x!==origin)});await chrome.runtime.sendMessage({type:'refresh'});status.textContent='Permission removed. Reload this tab to unload the adapter.';
  });
  document.getElementById('reconnect')!.addEventListener('click',async()=>{await chrome.runtime.sendMessage({type:'reconnect'});await update();});
  document.getElementById('setGroups')!.addEventListener('click',async()=>{if(tab?.id===undefined)return;const value=(document.getElementById('groups') as HTMLInputElement).value;await chrome.runtime.sendMessage({type:'groups',tab:tab.id,groups:value.split(',').map(x=>x.trim()).filter(Boolean)});status.textContent='Group override applies to this tab until it closes.';});
  void update().catch(()=>{status.textContent='Extension is not ready. Reload it from edge://extensions.';});
}
