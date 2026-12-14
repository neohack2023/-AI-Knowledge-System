"""Bounded Windows resource-control canary; never an arbitrary workload runner.

Run only from an authorized native diagnostic session with a measured storage
floor. No filesystem/network/credential isolation or CI admission is implied.
"""
import argparse
import ctypes as c
import ctypes.wintypes as w
import json
import shutil
import subprocess
import sys
import time

def run_probe(volume_root, floor):
    if sys.platform != "win32":
        return {"state": "UNAVAILABLE", "reason": "WINDOWS_REQUIRED"}
    before = shutil.disk_usage(volume_root).free
    if before < floor:
        return {"state": "HOLD", "reason": "STORAGE_RESERVE"}
    k = c.WinDLL("kernel32", use_last_error=True)
    H, D, P = w.HANDLE, w.DWORD, c.c_void_p
    def bind(name, types, ret):
        f = getattr(k, name)
        f.argtypes, f.restype = types, ret
        return f
    class Basic(c.Structure):
        _fields_ = [("pt", c.c_longlong), ("jt", c.c_longlong), ("flags", D),
                    ("min", c.c_size_t), ("max", c.c_size_t), ("active", D),
                    ("affinity", c.c_size_t), ("priority", D), ("sched", D)]
    class IO(c.Structure):
        _fields_ = [(n, c.c_ulonglong) for n in ("a","b","c","d","e","f")]
    class Ext(c.Structure):
        _fields_ = [("basic", Basic), ("io", IO), ("process_memory", c.c_size_t),
                    ("job_memory", c.c_size_t), ("peak_process", c.c_size_t),
                    ("peak_job", c.c_size_t)]
    class CPU(c.Structure):
        _fields_ = [("flags", D), ("rate", D)]
    new = bind("CreateJobObjectW", [P, w.LPCWSTR], H)
    setinfo = bind("SetInformationJobObject", [H, c.c_int, P, D], w.BOOL)
    query = bind("QueryInformationJobObject", [H, c.c_int, P, D, P], w.BOOL)
    assign = bind("AssignProcessToJobObject", [H, H], w.BOOL)
    close = bind("CloseHandle", [H], w.BOOL)
    def ck(ok):
        if not ok:
            raise c.WinError(c.get_last_error())
    out = {"state": "RESOURCE_DIAGNOSTIC", "authority": "NONE", "dispatch": False,
           "isolation": "NOT_ESTABLISHED", "before": before, "floor": floor, "trials": []}
    memory = ("import sys,json;sys.stdin.readline();\ntry:\n"
              " b=bytearray(96*1024*1024);print(json.dumps(dict(allocated=True)))\n"
              "except MemoryError:print(json.dumps(dict(allocated=False)))")
    for label, restricted, timeout in [("memory_baseline", False, False),
                                       ("memory_limited", True, False),
                                       ("timeout_limited", True, True)]:
        j = p = None
        r = {"trial": label}
        try:
            if restricted:
                j = new(None, None)
                ck(j)
                e = Ext()
                e.basic.flags = 0x2000 | 0x8 | 0x100
                e.basic.active = 1
                e.process_memory = 64 * 1024 * 1024
                ck(setinfo(j, 9, c.byref(e), c.sizeof(e)))
                cpu = CPU(5, 2000)
                r["cpu_set"] = bool(setinfo(j, 15, c.byref(cpu), c.sizeof(cpu)))
                actual = CPU()
                r["cpu_readback"] = bool(query(j, 15, c.byref(actual), c.sizeof(actual), None))
                r["cpu_rate"], r["cpu_flags"] = actual.rate, actual.flags
            child = "import sys,time;sys.stdin.readline();time.sleep(3)" if timeout else memory
            p = subprocess.Popen([sys.executable, "-B", "-c", child],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
            if j:
                ck(assign(j, int(p._handle)))
                actual = Ext()
                ck(query(j, 9, c.byref(actual), c.sizeof(actual), None))
                r["memory_limit"], r["active_limit"] = actual.process_memory, actual.basic.active
            start = time.monotonic()
            try:
                stdout, _ = p.communicate("go\n", timeout=0.4 if timeout else 2)
                r["exit"] = p.returncode
                if stdout:
                    r["result"] = json.loads(stdout)
            except subprocess.TimeoutExpired:
                r["timeout_detected"] = True
                if j:
                    ck(close(j))
                    j = None
                else:
                    p.kill()
                p.communicate(timeout=2)
                r["exit_after_close"] = p.returncode
            r["elapsed_ms"] = round((time.monotonic() - start) * 1000)
        except Exception as exc:
            r["error_type"] = type(exc).__name__
        finally:
            if p and p.poll() is None:
                p.kill()
                p.communicate(timeout=2)
            if j:
                close(j)
            r["child_exited"] = p is None or p.poll() is not None
            out["trials"].append(r)
    out["after"] = shutil.disk_usage(volume_root).free
    out["floor_preserved"] = out["after"] >= floor
    baseline, limited, timed = out["trials"]
    out["controls_pass"] = (
        all(t["child_exited"] and "error_type" not in t for t in out["trials"])
        and baseline.get("exit") == 0 and baseline.get("result", {}).get("allocated") is True
        and limited.get("exit") == 0 and limited.get("result", {}).get("allocated") is False
        and all(t.get("memory_limit") == 64*1024*1024 and t.get("active_limit") == 1
                and t.get("cpu_set") and t.get("cpu_readback")
                and t.get("cpu_rate") == 2000 and t.get("cpu_flags") == 5
                for t in (limited, timed))
        and timed.get("timeout_detected") is True and timed.get("elapsed_ms", 3000) < 2500
        and "exit_after_close" in timed and out["floor_preserved"]
    )
    return out

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--volume-root", required=True)
    parser.add_argument("--storage-floor-bytes", required=True, type=int)
    args = parser.parse_args()
    if args.storage_floor_bytes <= 0:
        parser.error("positive storage floor required")
    result = run_probe(args.volume_root, args.storage_floor_bytes)
    print(json.dumps(result))
    sys.exit(0 if result.get("controls_pass") else 1)
