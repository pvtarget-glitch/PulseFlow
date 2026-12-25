from pathlib import Path
import tempfile,sys,json,tarfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts/dr'))
from archive import valid,verify,seal,digest
assert not valid('../outside') and not valid('/dev/null') and not valid('config/keys/../../env')
with tempfile.TemporaryDirectory() as folder:
    root=Path(folder);d=root/'data';d.mkdir()
    for n in ['postgres.dump','keycloak.dump','mongo.archive.gz','redis/appendonly.aof.manifest','config/env','config/keys/current','s3/raw/index.json','s3/processed/index.json']:
        p=d/n;p.parent.mkdir(parents=True,exist_ok=True);p.write_text('[]')
    (d/'manifest.json').write_text(json.dumps({'format':1,'tasks':1,'objects':{'raw':0,'processed':0}}))
    import archive
    for limit in ['MAX_FILES','MAX_BYTES']:
        original=getattr(archive,limit);setattr(archive,limit,1)
        try:seal(d,root/'oversize.tar.gz')
        except ValueError:pass
        else:raise AssertionError('Cannot create a snapshot which restore would reject')
        finally:setattr(archive,limit,original)
        assert not (root/'oversize.tar.gz').exists() and not (d/'SHA256SUMS').exists()
    tar=root/'backup.tar.gz';seal(d,tar)
    target=root/'success';target.mkdir();verify(tar,target,digest(tar))
    try:verify(tar,root/'wrong','0'*64)
    except ValueError:pass
    else:raise AssertionError('Expected invalid overall checksum')
    assert not (root/'wrong').exists()
    (d/'postgres.dump').write_text('changed')
    broken=root/'invalid.tar.gz'
    with tarfile.open(broken,'w:gz') as t:
        for p in d.rglob('*'):
            if p.is_file():t.add(p,arcname=p.relative_to(d),recursive=False)
    fresh=root/'fresh';fresh.mkdir()
    try:verify(broken,fresh,digest(broken))
    except ValueError:pass
    else:raise AssertionError('Expected invalid inner checksum')
