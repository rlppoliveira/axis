import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { seed, statuses } from './fixtures.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const fail = (status, message) => { throw Object.assign(new Error(message), {status}); };
const clean = (value, max=10000) => typeof value === 'string' && value.length <= max ? value.trim() : fail(400,'Texto inválido ou demasiado longo.');
export function createApp({dbPath=join(root,'local-data','demo.sqlite')}={}) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), {recursive:true});
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS demo_state (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO demo_state VALUES (1, ?)').run(JSON.stringify(seed()));
  const token = randomBytes(32).toString('hex');
  const reviews = new Map();
  const load = () => JSON.parse(db.prepare('SELECT body FROM demo_state WHERE id=1').get().body);
  const server = createServer(async (req,res) => {
    const respond = (status,data,type='application/json; charset=utf-8') => {res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});res.end(type.startsWith('application/json')?JSON.stringify(data):data);};
    try {
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host||'')) fail(403,'Host não permitido.');
      const url = new URL(req.url,`http://${req.headers.host}`);
      if(req.method==='GET' && ['/', '/app.js', '/style.css'].includes(url.pathname)) {
        const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
        return respond(200,readFileSync(join(root,'public',file)),file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8');
      }
      if(req.method==='GET' && url.pathname==='/api/config') return respond(200,{mode:'demo',connected:false,canPublishComments:false,csrfToken:token,statuses});
      if(req.method==='GET' && url.pathname==='/api/state') return respond(200,load());
      if(req.method==='GET' && url.pathname==='/api/issues') return respond(200,{issues:load().issues});
      if(req.method==='GET' && url.pathname==='/api/export') {res.setHeader('Content-Disposition','attachment; filename="jira-tracker-demo.json"');return respond(200,{mode:'demo',...load()});}
      if(!['POST','PUT','DELETE'].includes(req.method)) fail(404,'Página não encontrada.');
      if(req.headers['x-csrf-token']!==token) fail(403,'Atualize a página antes de guardar.');
      if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}`) fail(403,'Origem não permitida.');
      if(!req.headers['content-type']?.startsWith('application/json')) fail(415,'Envie JSON.');
      const chunks=[];let length=0;
      for await(const chunk of req) {length+=chunk.length;if(length>65536) fail(413,'Pedido demasiado grande.');chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString()||'{}');}catch{fail(400,'JSON inválido.');}
      if(!body || typeof body!=='object' || Array.isArray(body)) fail(400,'Pedido inválido.');
      const state=load();
      if(body.version!==state.version) fail(409,'Os dados mudaram noutra janela. Atualize a página e tente novamente.');
      const match=url.pathname.match(/^\/api\/issues\/([A-Z][A-Z0-9_]*-\d+)\/(tracking|notes|drafts|documentation)(?:\/([\w-]+))?(?:\/(review|publish))?$/);
      if(!match) fail(404,'Operação não encontrada.');
      const [,key,area,id,action]=match;
      const issue=state.issues.find(i=>i.key===key);if(!issue) fail(404,'Ticket não encontrado.');
      const now=new Date().toISOString();
      if(area==='tracking' && req.method==='PUT' && !id) {
        const date=clean(body.follow_up_date,10);
        if(date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)) fail(400,'Data inválida.');
        if(typeof body.watched!=='boolean') fail(400,'Seguimento inválido.');
        issue.tracking={watched:body.watched,next_step:clean(body.next_step,2000),follow_up_date:date};
      } else if(area==='notes' && req.method==='POST' && !id) {
        const text=clean(body.body);if(!text) fail(400,'Escreva uma nota.');
        issue.notes.push({id:randomUUID(),body:text,version:1,created:now});
      } else if(area==='notes' && id && ['PUT','DELETE'].includes(req.method)) {
        const note=issue.notes.find(n=>n.id===id);if(!note) fail(404,'Nota não encontrada.');
        if(req.method==='DELETE') issue.notes=issue.notes.filter(n=>n.id!==id);
        else {const text=clean(body.body);if(!text) fail(400,'Escreva uma nota.');note.body=text;note.version++;note.updated=now;}
      } else if(area==='drafts' && req.method==='POST' && !id) {
        const text=clean(body.body);if(!text) fail(400,'Escreva o comentário.');
        const target=clean(body.target_status,80);if(target&&!statuses.includes(target)) fail(400,'Estado inválido.');
        issue.drafts.push({id:randomUUID(),body:text,target_status:target,state:'draft',created:now});
      } else if(area==='drafts' && id && req.method==='POST' && action) {
        const draft=issue.drafts.find(d=>d.id===id);if(!draft) fail(404,'Rascunho não encontrado.');
        if(draft.state!=='draft') fail(409,'Este rascunho já foi simulado.');
        if(action==='review') {
          for(const [key,value] of reviews) if(value.expires<Date.now()) reviews.delete(key);
          const reviewToken=randomBytes(24).toString('hex');
          reviews.set(reviewToken,{issueKey:key,draftId:id,version:state.version,expires:Date.now()+600000});
          return respond(200,{reviewToken,body:draft.body,currentStatus:issue.status,targetStatus:draft.target_status,mode:'demo'});
        }
        const review=reviews.get(body.reviewToken);
        if(body.confirmed!==true || !review || review.expires<Date.now() || review.version!==state.version || review.issueKey!==key || review.draftId!==id) fail(409,'Reveja o rascunho antes de confirmar a simulação.');
        issue.comments.push({id:randomUUID(),body:draft.body,author:state.viewer.name,created:now,simulated:true});
        if(draft.target_status && draft.target_status!==issue.status) {issue.history.push({from:issue.status,to:draft.target_status,date:now});issue.status=draft.target_status;}
        draft.state='simulated';draft.published_at=now;issue.updated=now;
        reviews.delete(body.reviewToken);
      } else if(area==='documentation' && req.method==='POST' && !id) {
        if(!issue.labels.includes('documentation') || issue.issueType==='Sub-task' || issue.status!=='Done') fail(400,'A fila recebe tickets Done com etiqueta documentation, exceto subtarefas.');
        if(state.documentation.some(d=>d.issueKey===key)) fail(409,'Este ticket já está na fila.');
        state.documentation.push({issueKey:key,state:'queued',document_ref:'',updated:now});
      } else if(area==='documentation' && req.method==='PUT' && !id) {
        const item=state.documentation.find(d=>d.issueKey===key);if(!item) fail(404,'Ticket fora da fila.');
        if(!['queued','in_progress','done'].includes(body.state)) fail(400,'Estado de documentação inválido.');
        const reference=clean(body.document_ref,500);
        if(body.state==='done' && !reference) fail(400,'Indique o documento ou secção antes de concluir a documentação.');
        item.state=body.state;item.document_ref=reference;item.updated=now;
      } else fail(404,'Operação não encontrada.');
      state.version++;
      db.prepare('UPDATE demo_state SET body=? WHERE id=1').run(JSON.stringify(state));
      return respond(200,state);
    } catch(error) {if(!res.headersSent) respond(error.status||500,{error:error.status?error.message:'Não foi possível concluir a operação.'});}
  });
  server.on('close',()=>db.close());
  return server;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.PORT||5055);
  createApp().listen(port,'127.0.0.1',()=>console.log(`Jira Tracker · demonstração local: http://127.0.0.1:${port}`));
}
