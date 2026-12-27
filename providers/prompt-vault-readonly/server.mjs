/** A narrow MCP stdio view. No writes, migrations, extensions, shell, or arbitrary SQL. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, isAbsolute, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { StringDecoder } from 'node:string_decoder';
import { once } from 'node:events';

const MAX_FRAME=256*1024, MAX_BODY=64*1024;
export class ProviderError extends Error { constructor(code){super(code);this.code=code;} }
function requireValue(ok,code){if(!ok)throw new ProviderError(code);}
function string(value,max=256,empty=false){requireValue(typeof value==='string' && value.isWellFormed() && (empty||value.length>0) && !value.includes('\0') && Buffer.byteLength(value,'utf8')<=max,'INVALID_ARGUMENT');return value;}
function args(value,allowed){requireValue(value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).every(k=>allowed.includes(k)),'INVALID_ARGUMENT');return value;}
const digest=s=>createHash('sha256').update(s).digest('hex');
export async function openVault(filename){
  requireValue(isAbsolute(filename) && existsSync(filename),'VAULT_NOT_FOUND');
  const path=realpathSync(filename), stat=statSync(path);
  requireValue(stat.isFile() && stat.size>0 && stat.size<512*1024*1024,'VAULT_SIZE_OR_TYPE');
  const physical=statSync(path,{bigint:true});
  const identity=digest(path+'|'+physical.dev+'|'+physical.ino+'|'+physical.birthtimeNs);
  function assertSameFile(){const current=statSync(path,{bigint:true});requireValue(current.dev===physical.dev && current.ino===physical.ino && current.birthtimeNs===physical.birthtimeNs,'VAULT_FILE_CHANGED');}
  let db=null, fixture=null;
  if(extname(path).toLowerCase()==='.json'){
    requireValue(stat.size<=16*1024*1024,'VAULT_SIZE_OR_TYPE');
    fixture=JSON.parse(readFileSync(path,'utf8'));
    requireValue(fixture.schemaVersion===1 && Array.isArray(fixture.prompts) && fixture.prompts.length<=10000,'UNSUPPORTED_SNAPSHOT_SCHEMA');
    const seen=new Set();
    for(const p of fixture.prompts){string(p.id);string(p.title);string(p.body,MAX_BODY,true);requireValue(!seen.has(p.id),'DUPLICATE_PROMPT');seen.add(p.id);}
  }else{
    const {DatabaseSync}=await import('node:sqlite');
    db=new DatabaseSync(path,{readOnly:true,allowExtension:false,timeout:250});
    try{
      db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF;');
      const tables=db.prepare("SELECT name,type FROM sqlite_schema WHERE name IN ('prompts','prompt_versions')").all();
      requireValue(tables.length===2 && tables.every(t=>t.type==='table'),'UNSUPPORTED_VAULT_SCHEMA');
      const p=db.prepare('PRAGMA table_info(prompts)').all().map(x=>x.name), v=db.prepare('PRAGMA table_info(prompt_versions)').all().map(x=>x.name);
      requireValue(['id','title','deleted_at'].every(x=>p.includes(x)) && ['id','prompt_id','body','created_at'].every(x=>v.includes(x)),'UNSUPPORTED_VAULT_SCHEMA');
      requireValue(db.prepare('SELECT count(*) AS total FROM prompts').get().total<=100000,'VAULT_TOO_LARGE');
    }catch(e){db.close();throw e;}
  }
  const versionSql="SELECT id, body, created_at FROM prompt_versions WHERE prompt_id=? ORDER BY created_at DESC, id DESC LIMIT 2";
  function latest(id){
    if(fixture){const p=fixture.prompts.find(p=>p.id===id);requireValue(p,'PROMPT_NOT_FOUND');return {id:p.id,title:p.title,body:p.body,revision:digest(p.body)};}
    const p=db.prepare('SELECT id,title FROM prompts WHERE id=? AND deleted_at IS NULL').get(id);requireValue(p,'PROMPT_NOT_FOUND');
    const rows=db.prepare(versionSql).all(id);requireValue(rows.length>0,'PROMPT_HAS_NO_VERSION');
    requireValue(rows.length<2 || rows[0].created_at!==rows[1].created_at || rows[0].body===rows[1].body,'AMBIGUOUS_LATEST_VERSION');
    const body=string(rows[0].body,MAX_BODY,true);return {id:p.id,title:p.title??p.id,body,revision:rows[0].id+':'+digest(body)};
  }
  return {
    identity(){assertSameFile();return {contract:'typing-vault-readonly-v1',vaultId:identity,mode:'read-only',format:fixture?'snapshot-json':'prompt-vault-sqlite'};},
    search(query,cursor='0',limit=50){
      assertSameFile();
      string(query,512,true);requireValue(/^\d{1,5}$/.test(cursor),'INVALID_CURSOR');requireValue(Number.isInteger(limit)&&limit>=1&&limit<=50,'INVALID_LIMIT');
      const offset=Number(cursor);requireValue(offset<=10000,'INVALID_CURSOR');
      let found;
      if(fixture){const q=query.toLocaleLowerCase('en-US');found=fixture.prompts.filter(p=>p.title.toLocaleLowerCase('en-US').includes(q)||p.body.toLocaleLowerCase('en-US').includes(q)).sort((a,b)=>a.title.localeCompare(b.title)||a.id.localeCompare(b.id)).slice(offset,offset+limit+1).map(p=>({id:p.id,title:p.title}));}
      else{
        // instr treats percent, underscore, quotes and regex syntax literally. No user SQL.
        found=db.prepare(`SELECT p.id, COALESCE(p.title,p.id) AS title FROM prompts p
          WHERE p.deleted_at IS NULL AND (instr(lower(COALESCE(p.title,'')),lower(?))>0 OR EXISTS
          (SELECT 1 FROM prompt_versions v WHERE v.id=(SELECT x.id FROM prompt_versions x WHERE x.prompt_id=p.id ORDER BY x.created_at DESC,x.id DESC LIMIT 1) AND instr(lower(v.body),lower(?))>0))
          ORDER BY lower(COALESCE(p.title,p.id)),p.id LIMIT ? OFFSET ?`).all(query,query,limit+1,offset);
      }
      return {items:found.slice(0,limit).map(p=>({id:string(p.id),title:string(p.title)})),nextCursor:found.length>limit?String(offset+limit):null};
    },
    read(id){assertSameFile();string(id);if(!db)return latest(id);db.exec('BEGIN');try{return latest(id);}finally{db.exec('ROLLBACK');}},
    close(){db?.close();fixture=null;}
  };
}
export const tools=[
  {name:'vault_identity',description:'Identify the explicitly selected read-only vault.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
  {name:'search_prompts',description:'Literal, bounded prompt search. Returns metadata only.',inputSchema:{type:'object',properties:{query:{type:'string',maxLength:512},cursor:{type:'string'},limit:{type:'integer',minimum:1,maximum:50}},required:['query'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
  {name:'read_prompt',description:'Read one exact current prompt snapshot.',inputSchema:{type:'object',properties:{id:{type:'string',maxLength:256}},required:['id'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}}
];
export function dispatcher(vault){
  let initialized=false,ready=false;
  return function dispatch(request){
    requireValue(request && typeof request==='object' && !Array.isArray(request) && request.jsonrpc==='2.0' && typeof request.method==='string','INVALID_REQUEST');
    if(request.method==='initialize'){
      requireValue(!initialized,'ALREADY_INITIALIZED');initialized=true;
      return {protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:false}},serverInfo:{name:'typing-vault-readonly',version:'0.1.0'}};
    }
    if(request.method==='notifications/initialized'){requireValue(initialized,'NOT_INITIALIZED');ready=true;return undefined;}
    if(request.method==='notifications/cancelled')return undefined;
    requireValue(ready,'NOT_INITIALIZED');
    if(request.method==='ping')return {};
    if(request.method==='tools/list')return {tools};
    requireValue(request.method==='tools/call','METHOD_NOT_ALLOWED');
    const p=args(request.params,['name','arguments']);let result;
    switch(p.name){
      case 'vault_identity': args(p.arguments??{},[]);result=vault.identity();break;
      case 'search_prompts':{const a=args(p.arguments,['query','cursor','limit']);result=vault.search(a.query,a.cursor??'0',a.limit??50);break;}
      case 'read_prompt':{const a=args(p.arguments,['id']);result=vault.read(a.id);break;}
      default:throw new ProviderError('TOOL_NOT_ALLOWED');
    }
    return {content:[{type:'text',text:JSON.stringify(result)}],isError:false};
  };
}
export async function serve(vault,input=process.stdin,output=process.stdout){
  const dispatch=dispatcher(vault),decoder=new StringDecoder('utf8');let pending='';
  async function write(value){const line=JSON.stringify(value)+'\n';requireValue(Buffer.byteLength(line)<=MAX_FRAME,'RESULT_TOO_LARGE');if(!output.write(line))await once(output,'drain');}
  try{
    for await(const chunk of input){
      pending+=decoder.write(chunk);
      let at;
      while((at=pending.indexOf('\n'))>=0){
        const line=pending.slice(0,at);pending=pending.slice(at+1);
        requireValue(Buffer.byteLength(line)<=MAX_FRAME,'FRAME_TOO_LARGE');if(!line.trim())continue;
        let request;
        try{
          request=JSON.parse(line);
          const result=dispatch(request);
          if(request.id!==undefined && result!==undefined)await write({jsonrpc:'2.0',id:request.id,result});
        }catch(error){
          const id=request && (typeof request.id==='number'||typeof request.id==='string')?request.id:null;
          if(request?.id===undefined && request?.method?.startsWith('notifications/'))continue;
          await write({jsonrpc:'2.0',id,error:{code:error instanceof SyntaxError?-32700:-32602,message:error instanceof ProviderError?error.code:'PROVIDER_ERROR'}});
        }
      }
      requireValue(Buffer.byteLength(pending)<=MAX_FRAME,'FRAME_TOO_LARGE');
    }
  }finally{vault.close();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const i=process.argv.indexOf('--vault');
  if(i<0 || !process.argv[i+1]){process.stderr.write('VAULT_PATH_REQUIRED\n');process.exitCode=2;}
  else{try{await serve(await openVault(process.argv[i+1]));}catch(error){process.stderr.write((error instanceof ProviderError?error.code:'PROVIDER_START_FAILED')+'\n');process.exitCode=1;}}
}
