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
import os,tempfile,shutil
from pathlib import Path
MAX_CHUNK=4*1024*1024
MIN_CHUNK=4096
MAX_OUTPUT=64*1024**3
DEFAULT_OUTPUT=8*1024**3
DEFAULT_REFS=65536
DEFAULT_MANIFEST=8*1024**2
DEFAULT_READ_CALLS=1048576
PREFIX="scoped:v1:"

def valid_digest(s):
    return isinstance(s,str) and len(s)==64 and all(c in "0123456789abcdef" for c in s)

def bounded_text(s):
    return isinstance(s,str) and 0<len(s)<=1024 and bool(s.strip()) and "\0" not in s and len(s.encode("utf-8","surrogatepass"))<=4096 and not any(0xd800<=ord(c)<=0xdfff for c in s)

def limits(max_bytes,max_refs,max_manifest_bytes):
    require(type(max_bytes) is int and 0<=max_bytes<=MAX_OUTPUT and
            type(max_refs) is int and 1<=max_refs<=1048576 and
            type(max_manifest_bytes) is int and 2<=max_manifest_bytes<=64*1024**2,"HOLD_BUDGET")

def physical_key(scope,key):
    require(bounded_text(scope) and bounded_text(key) and not key.startswith(PREFIX),"HOLD_IDENTITY")
    return PREFIX+sha(json.dumps([scope,key],separators=(",",":")).encode())

def recipe_row(db,scope,key,max_manifest_bytes):
    """Resolve scoped or legacy binding without schema migration or fallback across scopes."""
    pid=physical_key(scope,key)
    query="select id,scope,case when length(cast(units as blob))<=? then units end,expected_sha,mode from recipe where id=?"
    modern=db.execute(query,(max_manifest_bytes,pid)).fetchone()
    legacy=db.execute(query+" and scope=?",(max_manifest_bytes,key,scope)).fetchone()
    require(modern is None or modern[1]==scope,"HOLD_RECIPE_SCOPE")
    require(not (modern and legacy),"HOLD_RECIPE_AMBIGUOUS")
    return modern or legacy

def parse_json(value,reason):
    try:return json.loads(value)
    except (ValueError,TypeError,RecursionError) as e:raise ValueError(reason) from e

def manifest(row,max_refs):
    require(row and row[4]=="range_exact_v1","HOLD_RECIPE_SCOPE")
    require(isinstance(row[2],str),"HOLD_MANIFEST_BUDGET")
    require(valid_digest(row[3]),"HOLD_EXPECTED_DIGEST")
    ids=parse_json(row[2],"HOLD_MANIFEST")
    require(isinstance(ids,list),"HOLD_MANIFEST")
    require(len(ids)<=max_refs,"HOLD_REFERENCE_BUDGET")
    require(all(bounded_text(uid) for uid in ids),"HOLD_MANIFEST")
    return ids

def stream_recipe(db,scope,key,sink=None,*,max_bytes=DEFAULT_OUTPUT,max_refs=DEFAULT_REFS,max_manifest_bytes=DEFAULT_MANIFEST):
    """Bounded low-level stream; callback must stage privately until digest verification."""
    limits(max_bytes,max_refs,max_manifest_bytes)
    r=recipe_row(db,scope,key,max_manifest_bytes)
    ids=manifest(r,max_refs)
    hs=hashlib.sha256();total=0
    for uid in ids:
        u=db.execute("select kind,unit.digest,case when length(blob.body)<=? then blob.body end,case when length(cast(unit.dependencies as blob))<=4096 then unit.dependencies end from unit join blob on unit.digest=blob.digest where id=? and scope=?",(MAX_CHUNK,uid,scope)).fetchone()
        require(u and isinstance(u[2],bytes) and sha(u[2])==u[1],"HOLD_UNIT_DIGEST")
        kind,_,b,deps=u
        require(parse_json(deps,"HOLD_DEPENDENCIES")==[],"HOLD_DEPENDENCIES")
        if kind=="virtual_zero":
            require(len(b)<=4096,"HOLD_ZERO_LENGTH")
            m=parse_json(b,"HOLD_ZERO_LENGTH")
            require(isinstance(m,dict) and type(m.get("length")) is int and 0<m["length"]<=MAX_CHUNK,"HOLD_ZERO_LENGTH")
            require(total+m["length"]<=max_bytes,"HOLD_BUDGET")
            b=bytes(m["length"]);require(sha(b)==m.get("sha256"),"HOLD_ZERO_DIGEST")
        else:require(kind=="opaque_range" and 0<len(b)<=MAX_CHUNK,"HOLD_KIND")
        require(total+len(b)<=max_bytes,"HOLD_BUDGET")
        hs.update(b);total+=len(b)
        if sink is not None:sink(b)
    require(hs.hexdigest()==r[3],"HOLD_OUTPUT_DIGEST")
    return {"bytes":total,"sha256":hs.hexdigest()}

def fixed_reads(source,size,max_bytes,max_read_calls):
    """Blocking binary streams only. Coalesce short reads; empty bytes means EOF.
    The caller is responsible for timeouts on a blocking source.
    """
    total=calls=0;buf=bytearray()
    while True:
        n=min(size-len(buf),max_bytes-total+1)
        require(calls<max_read_calls,"HOLD_READ_BUDGET");calls+=1
        try:b=source.read(n)
        except (BlockingIOError,InterruptedError) as e:raise ValueError("HOLD_SOURCE") from e
        require(isinstance(b,bytes) and len(b)<=n,"HOLD_SOURCE")
        if not b:
            if buf:yield bytes(buf)
            return
        total+=len(b);require(total<=max_bytes,"HOLD_BUDGET")
        buf.extend(b)
        if len(buf)==size:
            yield bytes(buf);buf.clear()

def atomize(db,scope,key,source,expected_sha,*,size=65536,max_bytes=64*1024*1024,
            max_refs=DEFAULT_REFS,max_manifest_bytes=DEFAULT_MANIFEST,max_read_calls=DEFAULT_READ_CALLS):
    """Caller-authorized binary stream; caller commits. No schema creation or promotion."""
    pid=physical_key(scope,key)
    require(valid_digest(expected_sha),"HOLD_EXPECTED_DIGEST")
    limits(max_bytes,max_refs,max_manifest_bytes)
    require(type(size) is int and MIN_CHUNK<=size<=MAX_CHUNK,"HOLD_CHUNK_SIZE")
    require(type(max_read_calls) is int and 1<=max_read_calls<=16777216,"HOLD_READ_BUDGET")
    require(db.in_transaction,"HOLD_CALLER_TRANSACTION")
    db.execute("SAVEPOINT atomic_range_ingest")
    try:
        existing=recipe_row(db,scope,key,max_manifest_bytes)
        if existing:
            old_ids=manifest(existing,max_refs)
            require(existing[3]==expected_sha,"HOLD_RECIPE_COLLISION")
        h=hashlib.sha256();ids=[];total=new_bytes=0;manifest_bytes=2
        for data in fixed_reads(source,size,max_bytes,max_read_calls):
            total+=len(data);h.update(data)
            if existing:continue
            kind,body=descriptor(data);digest=sha(body)
            uid="range:"+sha(json.dumps([scope,kind,digest],separators=(",",":")).encode())
            next_bytes=manifest_bytes+len(uid)+2+bool(ids)
            require(len(ids)<max_refs,"HOLD_REFERENCE_BUDGET")
            require(next_bytes<=max_manifest_bytes,"HOLD_MANIFEST_BUDGET")
            prior=db.execute("select case when length(body)<=? then body end from blob where digest=?",(MAX_CHUNK,digest)).fetchone()
            if prior is None:
                db.execute("insert into blob(digest,body) values(?,?)",(digest,body));new_bytes+=len(body)
            else:require(prior[0]==body,"HOLD_BLOB_COLLISION")
            prior=db.execute("select scope,kind,digest,case when length(cast(dependencies as blob))<=4096 then dependencies end from unit where id=?",(uid,)).fetchone()
            if prior is None:
                db.execute("insert into unit(id,kind,scope,summary,digest,dependencies,source,source_revision,status) values(?,?,?,?,?,?,?,?,?)",
                           (uid,kind,scope,"exact binary range",digest,"[]","caller-supplied-stream",expected_sha,"candidate"))
            else:require(prior[:3]==(scope,kind,digest) and parse_json(prior[3],"HOLD_UNIT_COLLISION")==[],"HOLD_UNIT_COLLISION")
            ids.append(uid);manifest_bytes=next_bytes
        require(h.hexdigest()==expected_sha,"HOLD_SOURCE_DIGEST")
        if not existing:
            encoded=json.dumps(ids,separators=(",",":"))
            require(len(encoded)==manifest_bytes,"HOLD_MANIFEST")
            db.execute("insert into recipe(id,scope,units,expected_sha,mode) values(?,?,?,?,?)",(pid,scope,encoded,expected_sha,"range_exact_v1"))
        result=stream_recipe(db,scope,key,max_bytes=max_bytes,max_refs=max_refs,max_manifest_bytes=max_manifest_bytes)
        require(result=={"bytes":total,"sha256":expected_sha},"HOLD_ROUNDTRIP")
        db.execute("RELEASE atomic_range_ingest")
        return {**result,"ranges":len(old_ids if existing else ids),"new_blob_bytes":new_bytes,"authority_effect":"NONE"}
    except BaseException:
        db.execute("ROLLBACK TO atomic_range_ingest");db.execute("RELEASE atomic_range_ingest");raise

def materialize(db,scope,key,destination,expected_sha,*,max_bytes,minimum_free_bytes,max_refs=DEFAULT_REFS,max_manifest_bytes=DEFAULT_MANIFEST):
    """Exact verified publication, no overwrite. Caller owns directory exclusively.
    Low-level streaming is private until digest checks complete. No GC or execution.
    """
    require(valid_digest(expected_sha),"HOLD_EXPECTED_DIGEST")
    limits(max_bytes,max_refs,max_manifest_bytes)
    require(type(minimum_free_bytes) is int and minimum_free_bytes>=0,"HOLD_BUDGET")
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
            result=stream_recipe(db,scope,key,sink,max_bytes=max_bytes,max_refs=max_refs,max_manifest_bytes=max_manifest_bytes)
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
