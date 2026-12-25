#!/usr/bin/env python3
"""Consistent, offline staging backup; restore only to a freshly bootstrapped target."""
import fcntl, argparse, datetime, json, os, re, shutil, subprocess as sp, sys, tempfile, time
from pathlib import Path
from archive import digest, seal, verify
ROOT=Path(__file__).resolve().parents[2];os.chdir(ROOT);os.umask(0o077)
PROJECT=os.environ.get('PULSEFLOW_STAGE_PROJECT','pulseflow-staging')
if not re.fullmatch(r'pulseflow-staging(?:-ci-[0-9]+)?',PROJECT):sys.exit('Refusing non-staging project')
STATE=ROOT/'.local'/('staging' if PROJECT=='pulseflow-staging' else PROJECT)
ENV=(ROOT/'.env.staging') if PROJECT=='pulseflow-staging' else STATE/'env'
COMPOSE=['sh','scripts/staging-compose.sh']
def run(cmd,**kw): return sp.run(cmd,check=True,**kw)
def cc(*args,**kw):return run(COMPOSE+list(args),**kw)
def output(*args):return cc(*args,stdout=sp.PIPE).stdout.decode().strip()
def db(name,sql):
    return output('exec','-T','postgres','psql','-XAt','-v','ON_ERROR_STOP=1','-U','pulseflow_setup','-d',name,'-c',sql)
def mongo_count():
    return int(output('exec','-T','mongo','sh','-ec','mongosh --quiet --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin pulseflow --eval "db.processing_traces.countDocuments({})"'))
def hash_config(root):
    return {f.name:digest(f) for f in (root/'keys').glob('*') if f.is_file()}
def object_op(op,root=None):
    cmd=['run','--rm','--no-deps','-T']
    if root:cmd+=['-v',str(root.absolute())+':/snapshot'+(':ro' if op=='restore' else '')]
    cc(*cmd,'--entrypoint','node','api-gateway','dist/packages/runtime/s3-snapshot.js',op)
def pgdump(file,name):
    with file.open('xb') as f:cc('exec','-T','postgres','pg_dump','--format=custom','--no-owner','--no-acl','-U','pulseflow_setup','-d',name,stdout=f)
def pgrestore(file,name):
    with file.open('rb') as f:cc('exec','-T','postgres','pg_restore','--exit-on-error','--single-transaction','--clean','--if-exists','--no-acl','-U','pulseflow_setup','-d',name,stdin=f)
def stopwriters():cc('stop','api-gateway','media-worker','keycloak')
def start():cc('up','-d','--wait','--wait-timeout','420','keycloak','redis','api-gateway','media-worker')
def redis_container():
    cid=output('ps','--all','-q','redis')
    if not re.fullmatch('[0-9a-f]{12,64}',cid):raise ValueError('Redis container not found')
    return cid
def backup():
    if not ENV.exists():raise ValueError('Staging is not initialized')
    out=ROOT/'.local'/'backups';out.mkdir(parents=True,exist_ok=True,mode=0o700)
    stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S-%f')
    target=out/f'pulseflow-backup-{stamp}.tar.gz';part=target.with_suffix('.partial')
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        d=Path(tmp);(d/'s3').mkdir();(d/'config').mkdir()
        # Compose runtime runs under the host installation UID (1000 in root-run CI).
        if os.getuid()==0:os.chown(d/'s3',1000,1000)
        stopwriters()
        try:
            cc('stop','redis') # durable AOF snapshot, including replay TTLs and queue/DLQ state
            pgdump(d/'postgres.dump','pulseflow');pgdump(d/'keycloak.dump','keycloak')
            with (d/'mongo.archive.gz').open('xb') as f:
                cc('exec','-T','mongo','sh','-ec','exec mongodump --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --db pulseflow --archive --gzip',stdout=f)
            object_op('save',d/'s3')
            run(['docker','--context','default','cp',redis_container()+':/data/appendonlydir',str(d/'redis')])
            shutil.copyfile(ENV,d/'config/env')
            shutil.copytree(STATE/'keys',d/'config/keys',symlinks=True)
            m={'format':1,'appVersion':json.loads((ROOT/'package.json').read_text())['version'],'createdAt':stamp,'project':PROJECT,'tasks':int(db('pulseflow','SELECT count(*) FROM tasks')),'audits':int(db('pulseflow','SELECT count(*) FROM audit_logs')),'traces':mongo_count(),'identities':int(db('keycloak',"SELECT count(*) FROM user_entity u JOIN realm r ON r.id=u.realm_id WHERE r.name='pulseflow'")),'objects':{role:len(json.loads((d/'s3'/role/'index.json').read_text())) for role in ['raw','processed']}}
            (d/'manifest.json').write_text(json.dumps(m));seal(d,part);part.rename(target)
        finally:start()
    print('Private archive:',target);print('Trusted SHA256 (retain separately):',digest(target))
def require_unallocated_project():
    # A running but apparently "empty" Keycloak realm may still have operator policy,
    # credentials or groups. Never infer that a used volume is disposable from row counts.
    docker=['docker','--context','default']
    for command in [['ps','-aq'],['volume','ls','-q']]:
        occupied=run(docker+command+['--filter','label=com.docker.compose.project='+PROJECT],stdout=sp.PIPE).stdout.strip()
        if occupied: raise ValueError('Refusing existing project containers or volumes; choose a NEW isolated restore target')
    cfg=json.loads(output('config','--format','json'))
    names=set(run(docker+['volume','ls','--format','{{.Name}}'],stdout=sp.PIPE).stdout.decode().splitlines())
    for name,v in cfg.get('volumes',{}).items():
        if v.get('external') or v.get('name',PROJECT+'_'+name) in names:raise ValueError('Destination volume already exists or is external')
def mongo_empty():
    return output('exec','-T','mongo','sh','-ec','mongosh --quiet --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin pulseflow --eval "db.getCollectionNames().some(n=>db.getCollection(n).findOne({})!==null)"')=='false'
def restore(args):
    if args.target!=PROJECT or not args.sha256:raise ValueError('Specify exact --target and a separately trusted --sha256')
    started=time.monotonic()
    with tempfile.TemporaryDirectory(dir=STATE) as tmp:
        d=Path(tmp);m=verify(Path(args.file),d,args.sha256)
        if digest(ENV)!=digest(d/'config/env') or hash_config(STATE)!=hash_config(d/'config'):raise ValueError('Restore the original private environment and signing keys first; credentials do not match')
        require_unallocated_project()
        # Only the restore process provisions these previously absent local volumes.
        run(['sh','scripts/staging-up.sh'])
        # Check again with all producers stopped, including archive-only webhook writes.
        def empty():
            if db('pulseflow','SELECT (SELECT count(*) FROM users)+(SELECT count(*) FROM tasks)+(SELECT count(*) FROM audit_logs)+(SELECT count(*) FROM staging)+(SELECT count(*) FROM outbox)+(SELECT count(*) FROM refresh_sessions)')!='0' or db('keycloak',"SELECT count(*) FROM user_entity u JOIN realm r ON r.id=u.realm_id WHERE r.name='pulseflow'")!='0' or not mongo_empty():raise ValueError('Use fresh volumes: target not empty')
            object_op('empty')
        empty();stopwriters()
        try:empty()
        except BaseException:start();raise
        cc('stop','redis')
        # Fail closed (writers remain stopped) after the first mutation. Restart on fresh volumes if a restore fails.
        pgrestore(d/'postgres.dump','pulseflow');pgrestore(d/'keycloak.dump','keycloak')
        with (d/'mongo.archive.gz').open('rb') as f:
            cc('exec','-T','mongo','sh','-ec','exec mongorestore --stopOnError --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --nsInclude="pulseflow.*" --archive --gzip --drop',stdin=f)
        # Replacing a brand-new appendonlydir: a stale increment must not override restored state.
        cc('run','--rm','--no-deps','-T','--entrypoint','sh','redis','-ec','test -d /data/appendonlydir && mv /data/appendonlydir /data/appendonlydir.before-restore')
        run(['docker','--context','default','cp',str(d/'redis'),redis_container()+':/data/appendonlydir'])
        if os.getuid()==0:
            for path in [d/'s3',*(d/'s3').rglob('*')]:os.chown(path,1000,1000)
        object_op('restore',d/'s3')
        if int(db('pulseflow','SELECT count(*) FROM tasks'))!=m['tasks'] or int(db('pulseflow','SELECT count(*) FROM audit_logs'))!=m['audits'] or mongo_count()!=m['traces'] or int(db('keycloak',"SELECT count(*) FROM user_entity u JOIN realm r ON r.id=u.realm_id WHERE r.name='pulseflow'"))!=m['identities']:raise ValueError('Restore count mismatch')
        start()
        print('Restore ready: %.2fs; tasks=%d identities=%d'%(time.monotonic()-started,m['tasks'],m['identities']))
if __name__=='__main__':
    ap=argparse.ArgumentParser();sub=ap.add_subparsers(dest='operation',required=True);sub.add_parser('backup');a=sub.add_parser('restore');a.add_argument('file');a.add_argument('--target',required=True);a.add_argument('--sha256',required=True);args=ap.parse_args()
    with (STATE/'.dr-operation.lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if args.operation=='backup':backup()
        else:restore(args)
