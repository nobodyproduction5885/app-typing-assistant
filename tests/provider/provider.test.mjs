import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {Readable,Writable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import {openVault,dispatcher,serve,tools} from '../../providers/prompt-vault-readonly/server.mjs';
const root=mkdtempSync(join(tmpdir(),'typing-provider-tests-'));
const cleanup=()=>rmSync(root,{recursive:true,force:true});
process.on('exit',cleanup);
const fixture=join(root,'approved.json');
const prompts=[{id:'a',title:'Alpha',body:'Review a repository\nDo not submit.'},{id:'b',title:'Beta',body:'A literal %_ regex (.*) example'},{id:'c',title:'Gamma 😀',body:'Unicode café 😀'}];
writeFileSync(fixture,JSON.stringify({schemaVersion:1,prompts}));
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
async function withVault(path,fn){const v=await openVault(path);try{return await fn(v);}finally{v.close();}}
function initialized(v){const d=dispatcher(v);d({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25'}});d({jsonrpc:'2.0',method:'notifications/initialized'});return d;}
const req=(name,args={})=>({jsonrpc:'2.0',id:4,method:'tools/call',params:{name,arguments:args}});
const bad=(fn,code)=>assert.throws(fn,e=>e.message===code);
await test('identity is stable and read-only',()=>withVault(fixture,v=>{assert.equal(v.identity().mode,'read-only');assert.equal(v.identity().vaultId.length,64);}));
await test('snapshot search returns metadata, not prompt bodies',()=>withVault(fixture,v=>{assert.equal(v.search('').items.length,3);assert.deepEqual(Object.keys(v.search('').items[0]),['id','title']);}));
await test('literal percent and underscore are not wildcards',()=>withVault(fixture,v=>assert.deepEqual(v.search('%_').items.map(x=>x.id),['b'])));
await test('literal regex metacharacters are not interpreted',()=>withVault(fixture,v=>assert.equal(v.search('(.*)').items[0].id,'b')));
await test('JSON snapshot query handles non-ASCII text',()=>withVault(fixture,v=>assert.equal(v.search('CAFÉ').items[0].id,'c')));
await test('snapshot pagination is bounded and stable',()=>withVault(fixture,v=>{const a=v.search('','0',2),b=v.search('',a.nextCursor,2);assert.equal(a.items.length,2);assert.equal(b.items.length,1);assert.equal(b.nextCursor,null);}));
await test('frozen read returns exact multiline text with identity',()=>withVault(fixture,v=>{const p=v.read('a');assert.equal(p.body,prompts[0].body);assert.equal(p.revision.length,64);assert.equal(p.id,'a');}));
await test('missing ID is rejected',()=>withVault(fixture,v=>bad(()=>v.read('absent'),'PROMPT_NOT_FOUND')));
await test('invalid search limit is rejected',()=>withVault(fixture,v=>{for(const n of [0,51,2.3,-1])bad(()=>v.search('','0',n),'INVALID_LIMIT');}));
await test('invalid cursor is rejected',()=>withVault(fixture,v=>{for(const c of ['-1','x','10001','1e2'])bad(()=>v.search('',c),'INVALID_CURSOR');}));
await test('query byte limit is enforced',()=>withVault(fixture,v=>bad(()=>v.search('a'.repeat(513)),'INVALID_ARGUMENT')));
await test('missing vault path never creates a database',async()=>{const path=join(root,'missing.db');await assert.rejects(openVault(path),/VAULT_NOT_FOUND/);assert.equal(existsSync(path),false);});
await test('relative vault paths are refused',async()=>assert.rejects(openVault('approved.json'),/VAULT_NOT_FOUND/));
await test('future snapshot schema is refused',async()=>{const p=join(root,'future.json');writeFileSync(p,JSON.stringify({schemaVersion:2,prompts:[]}));await assert.rejects(openVault(p),/UNSUPPORTED_SNAPSHOT_SCHEMA/);});
await test('duplicate prompt IDs are refused',async()=>{const p=join(root,'duplicate.json');writeFileSync(p,JSON.stringify({schemaVersion:1,prompts:[prompts[0],prompts[0]]}));await assert.rejects(openVault(p),/DUPLICATE_PROMPT/);});
await test('oversized prompt body is refused',async()=>{const p=join(root,'oversize.json');writeFileSync(p,JSON.stringify({schemaVersion:1,prompts:[{id:'a',title:'A',body:'x'.repeat(65537)}]}));await assert.rejects(openVault(p),/INVALID_ARGUMENT/);});
await test('RPC lookup requires initialized lifecycle',()=>withVault(fixture,v=>bad(()=>dispatcher(v)(req('read_prompt',{id:'a'})),'NOT_INITIALIZED')));
await test('RPC initializes once',()=>withVault(fixture,v=>{const d=initialized(v);bad(()=>d({jsonrpc:'2.0',id:2,method:'initialize'}),'ALREADY_INITIALIZED');}));
await test('only three read-only tools are exposed',()=>withVault(fixture,v=>{const d=initialized(v);const list=d({jsonrpc:'2.0',id:3,method:'tools/list'});assert.deepEqual(list.tools.map(t=>t.name),['vault_identity','search_prompts','read_prompt']);assert.ok(tools.every(t=>t.annotations.readOnlyHint));}));
await test('hidden mutation tool calls are actually denied',()=>withVault(fixture,v=>{const d=initialized(v);for(const n of ['writePrompt','deletePrompt','importPrompts','openInVSCode','execute','read_file'])bad(()=>d(req(n)),'TOOL_NOT_ALLOWED');}));
await test('arbitrary extra arguments cannot widen tool access',()=>withVault(fixture,v=>bad(()=>initialized(v)(req('read_prompt',{id:'a',path:'other.db'})),'INVALID_ARGUMENT')));
await test('successful MCP payload contains one validated text block',()=>withVault(fixture,v=>{const r=initialized(v)(req('read_prompt',{id:'a'}));assert.equal(r.isError,false);assert.equal(r.content.length,1);assert.equal(JSON.parse(r.content[0].text).body,prompts[0].body);}));
await test('snapshot bytes are unchanged by all lookup operations',async()=>{const before=hash(fixture);await withVault(fixture,v=>{v.search('');v.read('a');initialized(v)(req('search_prompts',{query:'%'}));});assert.equal(hash(fixture),before);});
const dbPath=join(root,'vault.db');
{
 const db=new DatabaseSync(dbPath);
 db.exec(`CREATE TABLE prompts(id TEXT PRIMARY KEY,title TEXT,deleted_at TEXT);CREATE TABLE prompt_versions(id TEXT PRIMARY KEY,prompt_id TEXT,body TEXT,created_at TEXT);`);
 const p=db.prepare('INSERT INTO prompts VALUES(?,?,?)'),v=db.prepare('INSERT INTO prompt_versions VALUES(?,?,?,?)');
 p.run('a','Example',null);p.run('b','Deleted','2026-01-01');p.run('amb','Ambiguous',null);p.run('z','No version',null);
 v.run('v1','a','Old body','2026-01-01');v.run('v2','a','Latest %_ body\nSecond line','2026-02-01');v.run('vd','b','Do not return','2026-02-01');
 v.run('va1','amb','one','2026-02-01');v.run('va2','amb','two','2026-02-01');db.close();
}
await test('real read-only SQLite returns the current exact version',()=>withVault(dbPath,v=>{const p=v.read('a');assert.equal(p.body,'Latest %_ body\nSecond line');assert.ok(p.revision.startsWith('v2:'));}));
await test('SQLite search treats SQL injection strings literally',()=>withVault(dbPath,v=>assert.deepEqual(v.search("' OR 1=1 --").items,[])));
await test('SQLite search treats percent and underscore literally',()=>withVault(dbPath,v=>assert.equal(v.search('%_').items[0].id,'a')));
await test('deleted prompts are not retrievable',()=>withVault(dbPath,v=>{bad(()=>v.read('b'),'PROMPT_NOT_FOUND');assert.ok(!v.search('').items.some(x=>x.id==='b'));}));
await test('ambiguous latest versions are rejected rather than guessed',()=>withVault(dbPath,v=>bad(()=>v.read('amb'),'AMBIGUOUS_LATEST_VERSION')));
await test('prompts without versions are not fabricated',()=>withVault(dbPath,v=>bad(()=>v.read('z'),'PROMPT_HAS_NO_VERSION')));
await test('SQLite database main bytes are preserved after lookup and mutation attempts',async()=>{const before=hash(dbPath);await withVault(dbPath,v=>{v.read('a');v.search('');const d=initialized(v);bad(()=>d(req('writePrompt')),'TOOL_NOT_ALLOWED');});assert.equal(hash(dbPath),before);});
await test('incompatible database schemas are rejected without migration',async()=>{const path=join(root,'unrelated.db');const d=new DatabaseSync(path);d.exec('CREATE TABLE unrelated(id TEXT)');d.close();const before=hash(path);await assert.rejects(openVault(path),/UNSUPPORTED_VAULT_SCHEMA/);assert.equal(hash(path),before);});
await test('stdio framing tolerates fragmented UTF-8',async()=>{
 const text=JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'})+'\n'+JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n'+JSON.stringify(req('search_prompts',{query:'😀'}))+'\n';
 const bytes=Buffer.from(text);let out='';const output=new Writable({write(chunk,_encoding,cb){out+=chunk.toString();cb();}});
 await serve(await openVault(fixture),Readable.from([...bytes].map(x=>Buffer.from([x]))),output);
 const lines=out.trim().split('\n').map(JSON.parse);assert.equal(lines.length,2);assert.equal(JSON.parse(lines[1].result.content[0].text).items[0].id,'c');
});
await test('malformed stdio JSON yields protocol error, not a crash or content log',async()=>{let out='';await serve(await openVault(fixture),Readable.from([Buffer.from('{broken\n')]),new Writable({write(c,_e,cb){out+=c.toString();cb();}}));assert.equal(JSON.parse(out).error.code,-32700);assert.ok(!out.includes('{broken'));});
await test('oversized stdio frames are rejected',async()=>assert.rejects(serve(await openVault(fixture),Readable.from([Buffer.from('x'.repeat(262145))]),new Writable({write(_c,_e,cb){cb();}})),/FRAME_TOO_LARGE/));
await test('real child-process MCP lifecycle works without external services',async()=>{
 const executable=fileURLToPath(new URL('../../providers/prompt-vault-readonly/server.mjs',import.meta.url));
 const result=await new Promise((resolve,reject)=>{
  const p=spawn(process.execPath,[executable,'--vault',fixture],{stdio:['pipe','pipe','pipe']});let out='',err='';const timer=setTimeout(()=>{p.kill();reject(new Error('Owned fixture provider did not stop'));},5000);
  p.stdout.on('data',c=>out+=c);p.stderr.on('data',c=>err+=c);p.on('error',reject);p.on('close',code=>{clearTimeout(timer);resolve({code,out,err});});
  p.stdin.end([JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'}),JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}),JSON.stringify(req('read_prompt',{id:'a'}))].join('\n')+'\n');
 });assert.equal(result.code,0);assert.equal(result.err,'');assert.equal(JSON.parse(JSON.parse(result.out.trim().split('\n')[1]).result.content[0].text).body,prompts[0].body);
});

await test('bundled prompt snapshot is valid, readable, and unchanged',async()=>{
 const path=fileURLToPath(new URL('../../fixtures/prompts.json',import.meta.url)),before=hash(path);
 await withVault(path,v=>{assert.equal(v.search('').items.length,2);assert.ok(v.read('test-plan').body.includes('\n\n'));});
 assert.equal(hash(path),before);
});
