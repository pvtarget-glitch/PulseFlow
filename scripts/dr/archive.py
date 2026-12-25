"""Private, bounded, regular-file-only snapshots; never extract untrusted tar paths."""
import hashlib, json, os, re, shutil, tarfile
from pathlib import Path
MAX_BYTES = 16 * 1024**3
MAX_FILES = 100000
def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''): h.update(chunk)
    return h.hexdigest()
def valid(name):
    return bool(re.fullmatch(r'(?:postgres\.dump|keycloak\.dump|mongo\.archive\.gz|manifest\.json|SHA256SUMS|config/env|config/keys/(?:current|[a-f0-9]{32}\.(?:key|pub))|redis/appendonly\.aof(?:\.manifest|\.[0-9]+\.(?:base\.rdb|base\.aof|incr\.aof))|s3/(?:raw|processed)/(?:index\.json|0|[1-9][0-9]*))',name))
def files(root):
    for p in sorted(root.rglob('*')):
        if p.is_symlink(): raise ValueError('Snapshot cannot include links')
        if p.is_file():
            n=p.relative_to(root).as_posix()
            if not valid(n): raise ValueError('Unexpected snapshot member')
            yield n,p
def seal(root,target):
    parts=dict(files(root))
    # Refuse a snapshot we could not ourselves restore. Include its checksum file.
    sum_length=sum(67+len(n.encode('ascii')) for n in parts)
    if len(parts)+1>MAX_FILES or sum(p.stat().st_size for p in parts.values())+sum_length>MAX_BYTES:
        raise ValueError('Snapshot exceeds restore limits')
    with (root/'SHA256SUMS').open('x') as out:
        for n,p in parts.items():out.write(digest(p)+'  '+n+'\n')
    with tarfile.open(target,'x:gz') as t:
        for n,p in files(root):t.add(p,arcname=n,recursive=False)
def verify(src,target,expected):
    if not re.fullmatch('[a-f0-9]{64}',expected) or digest(src)!=expected: raise ValueError('Archive identity mismatch')
    names=set(); total=0
    with tarfile.open(src,'r|gz') as t:
        for m in t:
            if not m.isfile() or not valid(m.name) or m.name in names or m.size < 0: raise ValueError('Unsafe or duplicate archive member')
            names.add(m.name); total+=m.size
            if len(names)>MAX_FILES or total>MAX_BYTES: raise ValueError('Archive exceeds limits')
            dest=target/m.name;dest.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
            with dest.open('xb') as f:shutil.copyfileobj(t.extractfile(m),f)
            if dest.stat().st_size!=m.size:raise ValueError('Short member')
    required={'SHA256SUMS','manifest.json','postgres.dump','keycloak.dump','mongo.archive.gz','s3/raw/index.json','s3/processed/index.json','config/env','config/keys/current','redis/appendonly.aof.manifest'}
    if not required<=names:raise ValueError('Missing backup component')
    checks={}
    with (target/'SHA256SUMS').open() as f:
        for line in f:
            h,sep,n=line.rstrip('\n').partition('  ')
            if not sep or not valid(n) or not re.fullmatch('[a-f0-9]{64}',h) or n in checks:raise ValueError('Invalid member manifest')
            checks[n]=h
    if checks.keys()!=names-{'SHA256SUMS'}:raise ValueError('Manifest membership mismatch')
    for n,h in checks.items():
        if digest(target/n)!=h:raise ValueError('Member checksum mismatch')
    m=json.loads((target/'manifest.json').read_text())
    if m.get('format')!=1 or type(m.get('tasks'))!=int or m['tasks']<0:raise ValueError('Invalid manifest')
    for role in ['raw','processed']:
        records=json.loads((target/'s3'/role/'index.json').read_text())
        if not isinstance(records,list) or len(records)!=m['objects'][role]:raise ValueError('Invalid object count')
        keys=set()
        for i,r in enumerate(records):
            k=r.get('key')
            if not isinstance(k,str) or not k or len(k.encode())>1024 or k in keys or type(r.get('size'))!=int:raise ValueError('Invalid object metadata')
            if (target/'s3'/role/str(i)).stat().st_size!=r['size']:raise ValueError('Object size mismatch')
            keys.add(k)
    return m
