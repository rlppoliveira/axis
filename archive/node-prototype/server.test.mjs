import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from './server.mjs';

async function start(dbPath=':memory:') {
 const server=createApp({dbPath});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base=`http://127.0.0.1:${server.address().port}`;
 const config=await (await fetch(base+'/api/config')).json();
 const get=async path=>{const r=await fetch(base+path);return {status:r.status,body:await r.json()};};
 const change=async(path,method,body,headers={})=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json','X-CSRF-Token':config.csrfToken,...headers},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
 return {server,get,change,close:()=>new Promise(r=>server.close(r)),base};
}
test('offline workspace persists notes and tracking across restart; rejects stale writes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'tracker-test-'));let a=await start(join(dir,'demo.sqlite'));
 try{
  let s=(await a.get('/api/state')).body;assert.equal(s.issues.length,15);
  const r=await a.change('/api/issues/ORBIT-102/notes','POST',{version:s.version,body:'Teste de persistência'});assert.equal(r.status,200);
  const stale=await a.change('/api/issues/ORBIT-102/notes','POST',{version:s.version,body:'Não deve guardar'});assert.equal(stale.status,409);
  s=r.body;
  const noteId=s.issues.find(i=>i.key==='ORBIT-102').notes.at(-1).id;
  const edited=await a.change(`/api/issues/ORBIT-102/notes/${noteId}`,'PUT',{version:s.version,body:'Teste de persistência revisto'});assert.equal(edited.status,200);s=edited.body;
  const tracking=await a.change('/api/issues/ORBIT-102/tracking','PUT',{version:s.version,watched:true,next_step:'Rever cenários',follow_up_date:'2026-11-25'});assert.equal(tracking.status,200);
  await a.close();a=await start(join(dir,'demo.sqlite'));
  s=(await a.get('/api/state')).body;const issue=s.issues.find(i=>i.key==='ORBIT-102');assert.equal(issue.notes.at(-1).body,'Teste de persistência revisto');assert.equal(issue.notes.at(-1).version,2);assert.equal(issue.tracking.next_step,'Rever cenários');assert.equal(issue.notes.length,2);
  const deleted=await a.change(`/api/issues/ORBIT-102/notes/${noteId}`,'DELETE',{version:s.version});assert.equal(deleted.status,200);assert.equal(deleted.body.issues.find(i=>i.key==='ORBIT-102').notes.length,1);
 }finally{await a.close();rmSync(dir,{recursive:true,force:true});}
});
test('simulation requires exact reviewed version; applies comment and status once',async()=>{
 const a=await start();try{
  let s=(await a.get('/api/state')).body;
  s=(await a.change('/api/issues/ORBIT-102/drafts','POST',{version:s.version,body:'Validado em QA.',target_status:'Ready for UAT'})).body;
  const draft=s.issues.find(i=>i.key==='ORBIT-102').drafts[0],path=`/api/issues/ORBIT-102/drafts/${draft.id}`;
  assert.equal((await a.change(path+'/publish','POST',{version:s.version,confirmed:true})).status,409);
  const oldReview=(await a.change(path+'/review','POST',{version:s.version})).body;
  s=(await a.change('/api/issues/ORBIT-102/notes','POST',{version:s.version,body:'Nova evidência'})).body;
  assert.equal((await a.change(path+'/publish','POST',{version:s.version,confirmed:true,reviewToken:oldReview.reviewToken})).status,409);
  const review=(await a.change(path+'/review','POST',{version:s.version})).body;
  const published=await a.change(path+'/publish','POST',{version:s.version,confirmed:true,reviewToken:review.reviewToken});assert.equal(published.status,200);
  s=published.body;const issue=s.issues.find(i=>i.key==='ORBIT-102');assert.equal(issue.status,'Ready for UAT');assert.equal(issue.comments.length,2);assert.equal(issue.history.at(-1).from,'In QA Testing');assert.equal(issue.drafts[0].state,'simulated');
  assert.equal((await a.change(path+'/publish','POST',{version:s.version,confirmed:true,reviewToken:review.reviewToken})).status,409);
  assert.equal((await a.get('/api/state')).body.issues.find(i=>i.key==='ORBIT-102').comments.length,2);
 }finally{await a.close();}
});
test('documentation eligibility, manual workflow, input and origin validation',async()=>{
 const a=await start();try{
  let s=(await a.get('/api/state')).body;
  assert.equal((await a.change('/api/issues/ORBIT-105/documentation','POST',{version:s.version})).status,400);
  assert.equal((await a.change('/api/issues/ORBIT-106/documentation','POST',{version:s.version})).status,400);
  assert.equal((await a.change('/api/issues/ORBIT-102/documentation','POST',{version:s.version})).status,400);
  assert.equal((await a.change('/api/issues/ORBIT-102/notes','POST',{version:s.version,body:'X'},{'X-CSRF-Token':'bad'})).status,403);
  assert.equal((await a.change('/api/issues/ORBIT-102/notes','POST',{version:s.version,body:'X'},{Origin:'https://example.com'})).status,403);
  assert.equal((await a.change('/api/issues/ORBIT-102/tracking','PUT',{version:s.version,watched:true,next_step:'',follow_up_date:'2026-02-30'})).status,400);
  assert.equal((await a.change('/api/issues/ORBIT-102/notes','POST',{version:s.version,body:'  '})).status,400);
  const queued=await a.change('/api/issues/NOVA-206/documentation','POST',{version:s.version});assert.equal(queued.status,200);s=queued.body;
  assert.equal((await a.change('/api/issues/NOVA-206/documentation','POST',{version:s.version})).status,409);
  assert.equal((await a.change('/api/issues/NOVA-206/documentation','PUT',{version:s.version,state:'done',document_ref:''})).status,400);
  const updated=await a.change('/api/issues/NOVA-206/documentation','PUT',{version:s.version,state:'done',document_ref:'Manual, secção 3'});assert.equal(updated.status,200);assert.equal(updated.body.documentation.find(d=>d.issueKey==='NOVA-206').document_ref,'Manual, secção 3');
  assert.equal((await a.get('/api/export')).body.mode,'demo');
  const page=await fetch(a.base);assert.equal(page.status,200);assert.match(await page.text(),/MODO DEMONSTRAÇÃO/);
 }finally{await a.close();}
});
