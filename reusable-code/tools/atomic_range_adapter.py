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
    r=db.execute("select units,expected_sha,mode from recipe where id=? and scope=?",(key,scope)).fetchone()
    require(r and r[2]=="range_exact_v1","HOLD_RECIPE_SCOPE")
    hs=hashlib.sha256();total=0
    for uid in json.loads(r[0]):
        u=db.execute("select kind,unit.digest,blob.body from unit join blob on unit.digest=blob.digest where id=? and scope=?",(uid,scope)).fetchone()
        require(u and sha(u[2])==u[1],"HOLD_UNIT_DIGEST")
        kind,_,b=u
        if kind=="virtual_zero":
            m=json.loads(b);require(type(m["length"]) is int and 0<m["length"]<=4*1024*1024,"HOLD_ZERO_LENGTH")
            b=bytes(m["length"]);require(sha(b)==m["sha256"],"HOLD_ZERO_DIGEST")
        else:require(kind=="opaque_range" and 0<len(b)<=4*1024*1024,"HOLD_KIND")
        hs.update(b);total+=len(b)
        if sink is not None:sink(b)
    require(hs.hexdigest()==r[1],"HOLD_OUTPUT_DIGEST")
    return {"bytes":total,"sha256":hs.hexdigest()}
