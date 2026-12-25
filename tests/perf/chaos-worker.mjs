import {guard} from './guard.mjs';import {readFileSync} from 'node:fs';import {randomBytes,randomUUID,createHash} from 'node:crypto';import {gunzipSync} from 'node:zlib';import assert from 'node:assert/strict';
const dc=guard(),base='http://localhost:3000/api/v1',token=readFileSync('.local/perf-token','utf8').trim(),headers={authorization:'Bearer '+token};
const sql=s=>dc('exec','-T','postgres','psql','-XAt','-v','ON_ERROR_STOP=1','-U','pulseflow','-d','pulseflow','-c',s);
const me=async()=>await(await fetch(base+'/users/me',{headers})).json();
const initial=(await me()).quota_used, data=randomBytes(4*1024*1024),hash=createHash('sha256').update(data).digest('hex'), ids=[];
// Disposable DB only: record actual terminal transitions, without a UNIQUE constraint
// that could conceal double completion. This observer is not a production migration.
sql(`CREATE TABLE pf_chaos_completed (task_id uuid NOT NULL);
CREATE FUNCTION pf_chaos_observe_completed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO pf_chaos_completed(task_id) VALUES(NEW.id); RETURN NEW; END $$;
CREATE TRIGGER pf_chaos_completion AFTER UPDATE OF status ON tasks FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status='COMPLETED')
EXECUTE FUNCTION pf_chaos_observe_completed()`);
dc('stop','media-worker');
try{for(let batch=0;batch<4;batch++){
 await Promise.all(Array.from({length:5},async()=>{const f=new FormData();f.append('file',new Blob([data],{type:'application/octet-stream'}),'fixture.bin');const r=await fetch(base+'/tasks',{method:'POST',headers:{...headers,'idempotency-key':'chaos-'+randomUUID()},body:f});assert.equal(r.status,201);const {id}=await r.json();assert.match(id,/^[a-f0-9-]{36}$/);ids.push(id);}));
}}finally{dc('start','media-worker');}
const list=ids.map(x=>"'"+x+"'").join(','),count=s=>Number(sql("SELECT count(*) FROM tasks WHERE id IN ("+list+") AND status='"+s+"'"));
let inflight=0;for(let i=0;i<100&&!inflight;i++){inflight=count('PROCESSING');if(!inflight)await new Promise(r=>setTimeout(r,50));}assert.ok(inflight,'Must observe a genuinely running job before kill');
const t=Date.now();dc('kill','-s','SIGKILL','media-worker');dc('start','media-worker');
for(let i=0;i<150&&count('COMPLETED')!==20;i++) {
 if(i%30===0)process.stdout.write('PF_CHAOS_PROGRESS '+JSON.stringify({elapsed_s:Math.round((Date.now()-t)/1000),states:sql('SELECT status,count(*) FROM tasks WHERE id IN ('+list+') GROUP BY status ORDER BY status')})+'\n');
 await new Promise(r=>setTimeout(r,1000));
}
if(count('COMPLETED')!==20){
 const events=dc('logs','--no-log-prefix','--no-color','--tail','300','media-worker').split('\n').flatMap(line=>{try{const e=JSON.parse(line);return [{msg:['processing started','processing finished','processing attempt failed','worker ready','worker startup failed','queue worker error','media stage'].includes(e.msg)?e.msg:'other',stage:e.stage,reason:e.reason,attempt:e.attempt}]}catch{return []}});
 const groups={};for(const e of events){const key=JSON.stringify(e);groups[key]=(groups[key]||0)+1;}
 process.stdout.write('PF_CHAOS_DIAG '+JSON.stringify(groups)+'\n');
}
assert.equal(count('COMPLETED'),20);
assert.equal((await me()).quota_used-initial,20);
assert.equal(Number(sql("SELECT count(*) FROM (SELECT resource_id FROM audit_logs WHERE action='task.created' AND resource_id IN ("+list+") GROUP BY resource_id HAVING count(*)=1) once_per_task")),20);
assert.equal(sql("SELECT count(*) || ':' || count(DISTINCT task_id) FROM pf_chaos_completed WHERE task_id IN ("+list+")"),'20:20');
for(const id of ids){const task=await(await fetch(base+'/tasks/'+id,{headers})).json();assert.equal(task.metrics.sha256,hash);const u=new URL(task.resultUrl);assert.equal(u.origin,'http://localhost:9000');const r=await fetch(u);assert.equal(r.status,200);const obj=JSON.parse(gunzipSync(Buffer.from(await r.arrayBuffer())));assert.deepEqual(Buffer.from(obj.payloadBase64,'base64'),data);}
process.stdout.write('PF_CHAOS '+JSON.stringify({submitted:20,completed:20,quota_charges:20,observed_terminal_transitions:20,verified_artifacts:20,processing_at_kill:inflight,recovery_and_verification_seconds:(Date.now()-t)/1000})+'\n');
