/* global __VU, __ITER */
import http from 'k6/http';import {check,sleep} from 'k6';import {Trend,Rate} from 'k6/metrics';
const token=open('/fixture/token').trim();
const admission=new Trend('admission_ms',true),replay=new Trend('replay_ms',true),serverErrors=new Rate('server_errors');
export const options={scenarios:{operators:{executor:'ramping-vus',startVUs:0,stages:[{duration:'30s',target:5},{duration:'45s',target:15},{duration:'45s',target:30},{duration:'65s',target:30},{duration:'10s',target:0}],gracefulRampDown:'3s'}},thresholds:{admission_ms:['p(95)<250'],replay_ms:['p(95)<250'],server_errors:['rate==0'],checks:['rate==1']},summaryTrendStats:['avg','p(50)','p(95)','p(99)','max']};
export default function(){
 const key='load-'+__VU+'-'+__ITER,params={headers:{Authorization:'Bearer '+token,'Idempotency-Key':key},redirects:0,timeout:'20s'};
 const body={file:http.file('PulseFlow bounded synthetic file. '.repeat(128),'fixture.txt','text/plain')};
 const a=http.post('http://127.0.0.1:3000/api/v1/tasks',body,params);admission.add(a.timings.duration);serverErrors.add(a.status>=500);
 const id=a.status===201?a.json('id'):null;
 const b=http.post('http://127.0.0.1:3000/api/v1/tasks',body,params);replay.add(b.timings.duration);serverErrors.add(b.status>=500);
 check(a,{'unique returns 201':()=>a.status===201&&!!id});check(b,{'duplicate returns original id, 200':()=>b.status===200&&!!id&&b.json('id')===id});
 // Interactive profile, not a saturation benchmark. 30 VUs share the normal 120/minute per-route limit.
 sleep(40);
}
export function handleSummary(d){
 const m=d.metrics,acc=m.admission_ms.values,dup=m.replay_ms.values;
 return {stdout:'PF_BENCH '+JSON.stringify({admission_p95_ms:acc['p(95)'],duplicate_p95_ms:dup['p(95)'],http_requests:m.http_reqs.values.count,peak_vus:m.vus_max.values.max,checks:m.checks.values.rate,server_error_rate:m.server_errors.values.rate})+'\n'};
}
