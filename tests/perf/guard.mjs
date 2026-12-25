import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {execFileSync} from 'node:child_process';
export function guard(){
 const n=process.env.GITHUB_RUN_ID||'';assert.match(n,/^\d+$/);assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');const name='pulseflow-perf-ci-'+n;assert.equal(process.env.COMPOSE_PROJECT_NAME,name);
 assert.equal(readFileSync('.local/perf-approved','utf8').trim(),name);
 const dc=(...args)=>execFileSync('docker',['--context','default','compose','--project-name',name,...args],{encoding:'utf8'}).trim();
 const id=dc('ps','-q','media-worker');assert.match(id,/^[a-f0-9]{12,64}$/);assert.equal(execFileSync('docker',['--context','default','inspect','--format','{{index .Config.Labels "com.docker.compose.project"}}',id],{encoding:'utf8'}).trim(),name);
 return dc;
}
