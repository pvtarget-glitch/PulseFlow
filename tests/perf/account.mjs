import {readFileSync,writeFileSync} from 'node:fs';import assert from 'node:assert/strict';
import {guard} from './guard.mjs';import {fixtureLogin} from '../fixture-login.mjs';
guard();
const accounts=new Map(readFileSync('.local/demo-accounts','utf8').trim().split('\n').map(l=>l.split(' ')));
const dev=await fixtureLogin('dev@pulseflow.io',accounts),admin=await fixtureLogin('admin@pulseflow.io',accounts);
const h=t=>({authorization:'Bearer '+t.accessToken}),base='http://localhost:3000/api/v1';
const me=await(await fetch(base+'/users/me',{headers:h(dev)})).json();
const r=await fetch(base+'/admin/users/'+me.id+'/quota',{method:'PATCH',headers:{...h(admin),'content-type':'application/json'},body:JSON.stringify({quota_limit:1000,reset:true})});assert.equal(r.status,200);
writeFileSync('.local/perf-token',dev.accessToken,{mode:0o600});
