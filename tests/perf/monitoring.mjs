import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {execFileSync} from 'node:child_process';import {guard} from './guard.mjs';
guard();assert.equal((await fetch('http://localhost:3000/metrics')).status,401);
const raw=await fetch('http://localhost:3000/metrics',{headers:{authorization:'Bearer '+readFileSync('.local/metrics-token','utf8').trim()}});assert.equal(raw.status,200);const text=await raw.text();assert.match(text,/pulseflow_http_request_duration_seconds_bucket/);assert.match(text,/pulseflow_tasks_created_total/);
const pass=readFileSync('.local/grafana-password','utf8').trim(),h={authorization:'Basic '+Buffer.from('admin:'+pass).toString('base64')};
const dash=await fetch('http://localhost:3003/api/dashboards/uid/pulseflow-ops',{headers:h});assert.equal(dash.status,200);assert.ok((await dash.json()).dashboard.panels.length>=8);
const args=['--context','default','compose','-p',process.env.COMPOSE_PROJECT_NAME,'-f','docker-compose.yml','-f','compose.observability.yml','exec','-T','prometheus','wget','-qO-','http://127.0.0.1:9090/api/v1/targets'];
const result=JSON.parse(execFileSync('docker',args,{encoding:'utf8'}));assert.equal(result.data.activeTargets.length,2);assert.ok(result.data.activeTargets.every(x=>x.health==='up'));
process.stdout.write('PASS both authenticated scrape targets and provisioned operator dashboard\n');
