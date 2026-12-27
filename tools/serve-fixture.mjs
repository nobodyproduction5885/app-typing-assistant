import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

// Imported by the acceptance owner; the interactive entrypoint retains port 9018.
export function createFixtureServer() {
 const content=readFileSync(new URL('../fixtures/browser-editor.html',import.meta.url));
 const script=readFileSync(new URL('../fixtures/browser-editor.js',import.meta.url));
 const counts={documents:0,scripts:0,nonGet:0};
 const server=createServer((req,res)=>{
  if(req.method!=='GET'){counts.nonGet++;res.writeHead(405);res.end();return;}
  if(req.url!=='/'&&req.url!=='/browser-editor.js'){res.writeHead(404);res.end();return;}
  const isScript=req.url==='/browser-editor.js'; counts[isScript?'scripts':'documents']++;
  res.writeHead(200,{'Content-Type':isScript?'text/javascript; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store',
   'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'"});
  res.end(isScript?script:content);
 });
 return {server,counts};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const {server}=createFixtureServer();
 server.on('error',()=>{console.error('Fixture port unavailable. No other process was stopped.');process.exitCode=1;});
 server.listen(9018,'127.0.0.1',()=>console.log('Synthetic fixture: http://127.0.0.1:9018/ — Ctrl+C stops only this server.'));
}
