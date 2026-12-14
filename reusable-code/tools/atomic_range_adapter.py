"""Candidate streaming adapter over the existing blob/unit/recipe schema.
No dispatch, deletion, implicit scope routing or new dependencies.
"""
import hashlib,json,zlib
sha=lambda b:hashlib.sha256(b).hexdigest()
def require(ok,reason):
    if not ok: raise ValueError(reason)
def chunks(data,size=65536):
    require(0<size<=4*1024*1024,"HOLD_CHUNK_SIZE")
    for i in range(0,len(data),size): yield data[i:i+size]
def cdc(data,minimum=4096,average=16384,maximum=65536):
    """Bounded Gear-style content-defined chunking; not a FastCDC implementation."""
    require(0<minimum<=average<=maximum<=4*1024*1024 and average&(average-1)==0,"HOLD_CDC")
    table=[int.from_bytes(hashlib.sha256(bytes([i])).digest()[:8],"little") for i in range(256)]
    start=h=0
    for i,b in enumerate(data):
        h=((h<<1)+table[b])&0xffffffffffffffff
        n=i+1-start
        if n>=minimum and ((h&(average-1))==0 or n>=maximum):
            yield data[start:i+1];start=i+1;h=0
    if start<len(data):yield data[start:]
def delta(base,target):
    """Bounded same-position XOR delta; use only if measured smaller."""
    if len(base)!=len(target) or len(base)>4*1024*1024:return None
    d=zlib.compress(bytes(a^b for a,b in zip(base,target)))
    return d if len(d)+64<len(zlib.compress(target)) else None
def undelta(base,digest,patch,expected):
    require(sha(base)==digest and len(base)<=4*1024*1024,"HOLD_BASE")
    obj=zlib.decompressobj();x=obj.decompress(patch,len(base)+1)
    require(obj.eof and not obj.unused_data and len(x)==len(base),"HOLD_DELTA")
    out=bytes(a^b for a,b in zip(base,x));require(sha(out)==expected,"HOLD_TARGET");return out
def descriptor(data):
    if data.count(0)==len(data):
        return "virtual_zero",json.dumps({"length":len(data),"sha256":sha(data)},sort_keys=True,separators=(",",":")).encode()
    return "opaque_range",data
def stream_recipe(db,scope,key,sink=None):
    """Low-level stream; callback must stage privately until digest verification."""
    r=db.execute("select units,expected_sha,mode from recipe where id=? and scope=?",(key,scope)).fetchone()
    require(r and r[2]=="range_exact_v1","HOLD_RECIPE_SCOPE")
    hs=hashlib.sha256();total=0
    for uid in json.loads(r[0]):
        u=db.execute("select kind,unit.digest,blob.body,unit.dependencies from unit join blob on unit.digest=blob.digest where id=? and scope=?",(uid,scope)).fetchone()
        require(u and sha(u[2])==u[1],"HOLD_UNIT_DIGEST")
        kind,_,b,deps=u
        require(json.loads(deps)==[],"HOLD_DEPENDENCIES")
        if kind=="virtual_zero":
            m=json.loads(b);require(type(m["length"]) is int and 0<m["length"]<=4*1024*1024,"HOLD_ZERO_LENGTH")
            b=bytes(m["length"]);require(sha(b)==m["sha256"],"HOLD_ZERO_DIGEST")
        else:require(kind=="opaque_range" and 0<len(b)<=4*1024*1024,"HOLD_KIND")
        hs.update(b);total+=len(b)
        if sink is not None:sink(b)
    require(hs.hexdigest()==r[1],"HOLD_OUTPUT_DIGEST")
    return {"bytes":total,"sha256":hs.hexdigest()}


import os,tempfile,shutil
from pathlib import Path
MAX_CHUNK=4*1024*1024

def valid_digest(s):
    return isinstance(s,str) and len(s)==64 and all(c in "0123456789abcdef" for c in s)

def atomize(db,scope,key,source,expected_sha,*,size=65536,max_bytes=64*1024*1024):
    """Caller-authorized binary stream into existing schema; caller commits.
    No schema creation, scope admission, dispatch or executable promotion.
    """
    require(all(isinstance(s,str) and s.strip() for s in (scope,key)),"HOLD_IDENTITY")
    require(valid_digest(expected_sha),"HOLD_EXPECTED_DIGEST")
    require(type(size) is int and 0<size<=MAX_CHUNK and type(max_bytes) is int and 0<=max_bytes<=1024**3,"HOLD_BUDGET")
    require(db.in_transaction,"HOLD_CALLER_TRANSACTION")
    db.execute("SAVEPOINT atomic_range_ingest")
    try:
        h=hashlib.sha256();ids=[];total=new_bytes=0
        while True:
            data=source.read(size)
            require(isinstance(data,bytes) and len(data)<=size,"HOLD_SOURCE")
            if not data:break
            total+=len(data);require(total<=max_bytes,"HOLD_BUDGET");h.update(data)
            kind,body=descriptor(data);digest=sha(body)
            uid="range:"+sha(json.dumps([scope,kind,digest],separators=(",",":")).encode())
            prior=db.execute("select body from blob where digest=?",(digest,)).fetchone()
            if prior is None:
                db.execute("insert into blob(digest,body) values(?,?)",(digest,body));new_bytes+=len(body)
            else:require(prior[0]==body,"HOLD_BLOB_COLLISION")
            prior=db.execute("select scope,kind,digest,dependencies from unit where id=?",(uid,)).fetchone()
            if prior is None:
                db.execute("insert into unit(id,kind,scope,summary,digest,dependencies,source,source_revision,status) values(?,?,?,?,?,?,?,?,?)",
                           (uid,kind,scope,"exact binary range",digest,"[]","caller-supplied-stream",expected_sha,"candidate"))
            else:require(prior[:3]==(scope,kind,digest) and json.loads(prior[3])==[],"HOLD_UNIT_COLLISION")
            ids.append(uid)
        require(h.hexdigest()==expected_sha,"HOLD_SOURCE_DIGEST")
        recipe=(json.dumps(ids,separators=(",",":")),expected_sha,"range_exact_v1")
        prior=db.execute("select units,expected_sha,mode from recipe where scope=? and id=?",(scope,key)).fetchone()
        if prior is None:
            db.execute("insert into recipe(id,scope,units,expected_sha,mode) values(?,?,?,?,?)",(key,scope,*recipe))
        else:require(prior==recipe,"HOLD_RECIPE_COLLISION")
        result=stream_recipe(db,scope,key)
        require(result=={"bytes":total,"sha256":expected_sha},"HOLD_ROUNDTRIP")
        db.execute("RELEASE atomic_range_ingest")
        return {**result,"ranges":len(ids),"new_blob_bytes":new_bytes,"authority_effect":"NONE"}
    except BaseException:
        db.execute("ROLLBACK TO atomic_range_ingest");db.execute("RELEASE atomic_range_ingest");raise

def materialize(db,scope,key,destination,expected_sha,*,max_bytes,minimum_free_bytes):
    """Exact verified publication, no overwrite. Caller owns directory exclusively.
    Low-level streaming is private until digest checks complete. No GC or execution.
    """
    require(valid_digest(expected_sha),"HOLD_EXPECTED_DIGEST")
    require(type(max_bytes) is int and 0<=max_bytes<=1024**3 and type(minimum_free_bytes) is int and minimum_free_bytes>=0,"HOLD_BUDGET")
    dest=Path(destination).absolute()
    require(dest.parent.is_dir() and not dest.exists() and not dest.is_symlink(),"HOLD_DESTINATION")
    for p in (dest.parent,*dest.parent.parents):
        require(not p.is_symlink() and not getattr(p.lstat(),"st_file_attributes",0)&1024,"HOLD_REPARSE")
    require(shutil.disk_usage(dest.parent).free>=minimum_free_bytes+max_bytes,"HOLD_STORAGE")
    total=0;temp=None
    try:
        with tempfile.NamedTemporaryFile(mode="wb",dir=dest.parent,prefix=".atomic-stage-",delete=False) as f:
            temp=Path(f.name)
            def sink(b):
                nonlocal total
                total+=len(b);require(total<=max_bytes,"HOLD_BUDGET")
                require(shutil.disk_usage(dest.parent).free>=minimum_free_bytes+len(b),"HOLD_STORAGE")
                f.write(b)
            result=stream_recipe(db,scope,key,sink)
            require(result["sha256"]==expected_sha and result["bytes"]==total,"HOLD_OUTPUT_BINDING")
            f.flush();os.fsync(f.fileno())
        h=hashlib.sha256()
        with temp.open("rb") as f:
            for b in iter(lambda:f.read(MAX_CHUNK),b""):h.update(b)
        require(h.hexdigest()==expected_sha and temp.stat().st_size==total,"HOLD_STAGE_DIGEST")
        require(shutil.disk_usage(dest.parent).free>=minimum_free_bytes,"HOLD_STORAGE")
        os.link(temp,dest) # atomic no-overwrite publication on supported filesystems
        return {**result,"published":True,"authority_effect":"NONE"}
    finally:
        if temp is not None:temp.unlink()
