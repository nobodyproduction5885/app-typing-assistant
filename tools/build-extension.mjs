import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const local=resolve(root,'extension/edge/node_modules/typescript/bin/tsc');
const {existsSync}=await import('node:fs');
const compilerVersion=existsSync(local)?spawnSync(process.execPath,[local,'--version'],{encoding:'utf8'}):spawnSync(process.platform==='win32'?'tsc.cmd':'tsc',['--version'],{encoding:'utf8',shell:process.platform==='win32'});
if(compilerVersion.status!==0 || compilerVersion.stdout.trim()!=='Version 5.8.3'){console.error('The pinned TypeScript 5.8.3 compiler is required.');process.exit(1);}
const args=['-p',resolve(root,'extension/edge/tsconfig.json')];
const result=existsSync(local)?spawnSync(process.execPath,[local,...args],{stdio:'inherit'}):spawnSync(process.platform==='win32'?'tsc.cmd':'tsc',args,{stdio:'inherit',shell:process.platform==='win32'});
if(result.error || result.status!==0){console.error('TypeScript build failed. Install the pinned compiler in extension/edge first.');process.exit(1);}
const destination=resolve(root,'extension/edge/dist');mkdirSync(destination,{recursive:true});
for(const name of ['content.js','worker.js','popup.js'])copyFileSync(resolve(root,'extension/edge/build',name),resolve(destination,name));
for(const name of ['manifest.json','popup.html','popup.css'])copyFileSync(resolve(root,'extension/edge',name),resolve(destination,name));
console.log('Extension built: extension/edge/dist');
