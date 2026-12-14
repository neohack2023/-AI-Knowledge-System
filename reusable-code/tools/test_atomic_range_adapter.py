"""Synthetic end-to-end verification, never live data."""
import io,sqlite3,tempfile,unittest
from pathlib import Path
import atomic_range_adapter as a
SCHEMA="""
create table blob(digest text primary key,body blob not null);
create table unit(id text primary key,kind text,scope text,summary text,digest text references blob,dependencies text,source text,source_revision text,status text);
create table recipe(id text primary key,scope text,units text,expected_sha text,mode text);
"""
class Roundtrip(unittest.TestCase):
    def setUp(self):
        self.db=sqlite3.connect(":memory:")
        self.db.executescript(SCHEMA);self.db.execute("begin")
        self.data=b"A"*65536+bytes(65536)+b"A"*65536+b"tail"
        self.pin=a.sha(self.data)
    def tearDown(self):self.db.close()
    def ingest(self,key="object",data=None,pin=None,**kw):
        data=self.data if data is None else data
        return a.atomize(self.db,"demo",key,io.BytesIO(data),pin or a.sha(data),**kw)
    def counts(self):
        return tuple(self.db.execute("select count(*) from "+t).fetchone()[0] for t in ("blob","unit","recipe"))
    def test_roundtrip_dedup(self):
        r=self.ingest();self.assertEqual(r["ranges"],4);self.assertEqual(self.counts(),(3,3,1))
        self.assertLess(r["new_blob_bytes"],len(self.data))
        self.assertEqual(self.ingest()["new_blob_bytes"],0)
        self.assertEqual(self.ingest(key="second")["new_blob_bytes"],0)
        out=[];a.stream_recipe(self.db,"demo","second",out.append);self.assertEqual(b"".join(out),self.data)
        self.assertEqual(self.counts(),(3,3,2))
    def test_empty(self):
        self.ingest(data=b"");self.assertEqual(a.stream_recipe(self.db,"demo","object")["bytes"],0)
    def test_wrong_source_rollback(self):
        with self.assertRaisesRegex(ValueError,"HOLD_SOURCE_DIGEST"):self.ingest(pin="0"*64)
        self.assertEqual(self.counts(),(0,0,0))
    def test_budget_rollback(self):
        with self.assertRaisesRegex(ValueError,"HOLD_BUDGET"):self.ingest(max_bytes=65536)
        self.assertEqual(self.counts(),(0,0,0))
    def test_conflict_rollback(self):
        self.ingest();before=self.counts()
        with self.assertRaisesRegex(ValueError,"HOLD_RECIPE_COLLISION"):self.ingest(data=b"new")
        self.assertEqual(before,self.counts())
    def test_wrong_scope(self):
        self.ingest()
        with self.assertRaisesRegex(ValueError,"HOLD_RECIPE_SCOPE"):a.stream_recipe(self.db,"other","object")
    def test_dependency_hold(self):
        self.ingest();self.db.execute("update unit set dependencies='[\"missing\"]'")
        with self.assertRaisesRegex(ValueError,"HOLD_DEPENDENCIES"):a.stream_recipe(self.db,"demo","object")
    def publish(self,p,pin=None,reserve=0):
        return a.materialize(self.db,"demo","object",p,pin or self.pin,max_bytes=len(self.data),minimum_free_bytes=reserve)
    def test_materialize_no_overwrite(self):
        self.ingest()
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/"restored";self.publish(p);self.assertEqual(p.read_bytes(),self.data)
            with self.assertRaisesRegex(ValueError,"HOLD_DESTINATION"):self.publish(p)
            self.assertEqual(list(Path(d).iterdir()),[p])
    def test_tampered_final_digest_no_publish(self):
        self.ingest();self.db.execute("update recipe set expected_sha=?",("0"*64,))
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,"HOLD_OUTPUT_DIGEST"):self.publish(Path(d)/"output")
            self.assertEqual(list(Path(d).iterdir()),[])
    def test_external_pin_no_publish(self):
        self.ingest()
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,"HOLD_OUTPUT_BINDING"):self.publish(Path(d)/"output","0"*64)
            self.assertEqual(list(Path(d).iterdir()),[])
    def test_tampered_blob_no_publish(self):
        self.ingest();self.db.execute("update blob set body=? where digest=?",(b"bad",a.sha(b"tail")))
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,"HOLD_UNIT_DIGEST"):self.publish(Path(d)/"output")
            self.assertEqual(list(Path(d).iterdir()),[])
    def test_storage_gate(self):
        self.ingest()
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,"HOLD_STORAGE"):self.publish(Path(d)/"output",reserve=10**30)
    def test_chunk_delta(self):
        import random
        self.assertEqual(b"".join(a.cdc(self.data)),self.data)
        base=random.Random(7).randbytes(65536);target=base[:300]+b"changed"+base[307:]
        patch=a.delta(base,target);self.assertIsNotNone(patch)
        self.assertEqual(a.undelta(base,a.sha(base),patch,a.sha(target)),target)
        with self.assertRaisesRegex(ValueError,"HOLD_BASE"):a.undelta(base,"0"*64,patch,a.sha(target))
    def snapshot(self):
        return tuple(self.db.iterdump())
    def test_short_reads_both_orders(self):
        class Short(io.BytesIO):
            def read(self,n):return super().read(min(n,997))
        for key,first,second in [("a",io.BytesIO,Short),("b",Short,io.BytesIO)]:
            a.atomize(self.db,"demo",key,first(self.data),self.pin)
            before=self.snapshot()
            r=a.atomize(self.db,"demo",key,second(self.data),self.pin)
            self.assertEqual(r["ranges"],4);self.assertEqual(r["new_blob_bytes"],0)
            self.assertEqual(self.snapshot(),before)
        rows=self.db.execute("select units from recipe order by id").fetchall()
        self.assertEqual(rows[0],rows[1])
    def test_scopes_same_logical_key(self):
        self.ingest()
        other=b"other project"
        a.atomize(self.db,"other","object",io.BytesIO(other),a.sha(other))
        self.assertEqual(a.stream_recipe(self.db,"other","object")["sha256"],a.sha(other))
        self.assertEqual(a.stream_recipe(self.db,"demo","object")["sha256"],self.pin)
    def test_legacy_binding_preserved(self):
        self.ingest()
        self.db.execute("update recipe set id='object'")
        before=self.snapshot()
        self.assertEqual(a.stream_recipe(self.db,"demo","object")["sha256"],self.pin)
        self.assertEqual(self.ingest(size=4096)["new_blob_bytes"],0)
        self.assertEqual(before,self.snapshot())
        a.atomize(self.db,"other","object",io.BytesIO(b"x"),a.sha(b"x"))
        self.assertEqual(a.stream_recipe(self.db,"other","object")["bytes"],1)
    def test_dual_binding_holds(self):
        self.ingest()
        self.db.execute("insert into recipe select 'object',scope,units,expected_sha,mode from recipe")
        before=self.snapshot()
        with self.assertRaisesRegex(ValueError,"HOLD_RECIPE_AMBIGUOUS"):self.ingest()
        self.assertEqual(before,self.snapshot())
        with self.assertRaisesRegex(ValueError,"HOLD_RECIPE_AMBIGUOUS"):a.stream_recipe(self.db,"demo","object")
    def test_reserved_key(self):
        with self.assertRaisesRegex(ValueError,"HOLD_IDENTITY"):self.ingest(key="scoped:v1:bad")
    def test_ingestion_limits(self):
        for kw,reason in [({"size":1},"HOLD_CHUNK_SIZE"),({"max_refs":2},"HOLD_REFERENCE_BUDGET"),({"max_manifest_bytes":147},"HOLD_MANIFEST_BUDGET"),({"max_read_calls":2},"HOLD_READ_BUDGET")]:
            before=self.snapshot()
            with self.assertRaisesRegex(ValueError,reason):self.ingest(**kw)
            self.assertEqual(before,self.snapshot())
    def test_retrieval_limits_before_publish(self):
        self.ingest()
        for kw,reason in [({"max_refs":2},"HOLD_REFERENCE_BUDGET"),({"max_manifest_bytes":147},"HOLD_MANIFEST_BUDGET"),({"max_bytes":65536},"HOLD_BUDGET")]:
            with self.assertRaisesRegex(ValueError,reason):a.stream_recipe(self.db,"demo","object",**kw)
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,"HOLD_REFERENCE_BUDGET"):
                a.materialize(self.db,"demo","object",Path(d)/"out",self.pin,max_bytes=len(self.data),minimum_free_bytes=0,max_refs=2)
            self.assertEqual(list(Path(d).iterdir()),[])
    def test_malformed_recipe(self):
        self.ingest()
        for body in ["{}",'["ok",42]',"["]:
            self.db.execute("update recipe set units=?",(body,))
            with self.assertRaisesRegex(ValueError,"HOLD_MANIFEST"):a.stream_recipe(self.db,"demo","object")
    def test_nonblocking_and_read_budget(self):
        class Nonblocking:
            def read(self,n):return None
        class OneByte(io.BytesIO):
            def read(self,n):return super().read(min(n,1))
        before=self.snapshot()
        for stream,reason in [(Nonblocking(),"HOLD_SOURCE"),(OneByte(self.data),"HOLD_READ_BUDGET")]:
            with self.assertRaisesRegex(ValueError,reason):a.atomize(self.db,"demo","object",stream,self.pin,max_read_calls=8)
            self.assertEqual(before,self.snapshot())
    def test_wrong_scope_physical_binding(self):
        self.ingest()
        self.db.execute("update recipe set scope='other'")
        with self.assertRaisesRegex(ValueError,"HOLD_RECIPE_SCOPE"):self.ingest()
if __name__=="__main__":unittest.main()
