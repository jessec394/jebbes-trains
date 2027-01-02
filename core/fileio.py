"""Small file helpers shared by the website build and the tracer: mtime-keyed caches, atomic writes, and JSON that diffs well."""
from __future__ import annotations
import atexit, copy, errno, json, math, os, re, shutil, threading, time
from typing import Any, Callable

_WAITS = (0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2, None)          # Windows refuses a file for a moment while another program (an editor, indexer, antivirus, sync, or our own write swapping it in) has it: try again shortly

def _retry(fn):
    for wait in _WAITS:
        try: return fn()
        except OSError as e:
            if wait is None or not (isinstance(e, PermissionError) or e.errno == errno.EINVAL): raise          # EINVAL: another program has the file mapped into memory
            time.sleep(wait)

def read_text(path: str, newline: str | None = None) -> str:
    """A text file's contents, waiting out a moment when it is being swapped for a new copy"""
    def go():
        with open(path, encoding='utf-8', newline=newline) as f: return f.read()

    return _retry(go)

# Caches that refresh when the file changes on disk

def file_sig(path: str) -> tuple[int, int]:
    st = _retry(lambda: os.stat(path))
    return st.st_mtime_ns, st.st_size

class FileCache:
    """path -> loader(path), recomputed only when the file's mtime / size change."""

    def __init__(self, loader: Callable[[str], Any]):
        self.loader = loader
        self._hits: dict[str, tuple[tuple[int, int], Any]] = {}

    def get(self, path: str) -> Any:
        sig = file_sig(path)
        hit = self._hits.get(path)
        if not hit or hit[0] != sig: hit = self._hits[path] = (sig, self.loader(path))
        return hit[1]

    def peek(self, path: str) -> Any:
        """What is kept for the file as it is now, or None: never loads it"""
        hit = self._hits.get(path)
        return hit[1] if hit and hit[0] == file_sig(path) else None

    def forget(self, path: str) -> None:
        self._hits.pop(path, None)

    def put(self, path: str, value: Any) -> None:
        self._hits[path] = (file_sig(path), value)

# Writing

def atomic_write(path: str, text: str, newline: str | None = None) -> tuple[int, int]:
    """Write via a temporary file, so a crash never leaves a half-written file. -> the new file's file_sig"""
    os.makedirs(os.path.dirname(path) or '.', exist_ok=True)
    tmp = path + '.tmp'
    def write():
        with open(tmp, 'w', encoding='utf-8', newline=newline) as f: f.write(text)

    _retry(write); sig = file_sig(tmp)
    try: _retry(lambda: os.replace(tmp, path))
    except OSError:
        try: os.remove(tmp)
        except OSError: pass
        raise

    return sig

def write_with_backup(path: str, text: str, backup_dir: str, backup_name: str | None = None) -> str:
    """Copy the current file to backup_dir, then write the new text atomically (newlines as given). -> the backup's path."""
    os.makedirs(backup_dir, exist_ok=True)
    backup = os.path.join(backup_dir, backup_name or os.path.basename(path).replace('.py', '.backup.py'))
    shutil.copyfile(path, backup)
    atomic_write(path, text, newline='')
    return backup

# JSON that diffs well: point lists stay on one line

_ODD = re.compile(r'["{}tfn]|\[\[\[|\[\]')          # anything but plain numbers in a list of points

def _points(v) -> list[str] | None:
    """Each point of a list of [lat, lon(, z)] points as JSON text (as json.dumps writes it), or None when v is not such a list"""
    if type(v) is not list or not v: return None
    if len(v) > 8 and set(map(type, v)) == {list} and set(map(len, v)) <= {2, 3}:          # a long one: written in one go, and taken apart at the points
        t = json.dumps(v)
        if not _ODD.search(t): return ['[' + p + ']' for p in t[2:-2].split('], [')]

    out = []
    for p in v:
        if type(p) is not list or len(p) not in (2, 3): return None
        s = []
        for x in p:
            if type(x) is float: s.append(repr(x) if math.isfinite(x) else json.dumps(x))
            elif type(x) is int: s.append(repr(x))
            else: return None

        out.append('[' + ', '.join(s) + ']')

    return out

def dumps(obj, level: int = 0, keep: dict | None = None) -> str:
    """keep: lists' texts from the last time ({id: (list, level, text)}), for a document whose lists are replaced and never changed in place: only new ones are written out"""
    pad = ' ' * (level + 1)
    if isinstance(obj, dict):
        if not obj: return '{}'
        items = [f'{pad}{json.dumps(k, ensure_ascii=False)}: {dumps(v, level + 1, keep)}' for k, v in obj.items()]
        return '{\n' + ',\n'.join(items) + '\n' + ' ' * level + '}'

    if keep is not None and type(obj) is list:
        hit = keep.get(id(obj))
        if hit is None or hit[0] is not obj or hit[1] != level: hit = (obj, level, dumps(obj, level))
        keep['new'][id(obj)] = hit
        return hit[2]

    pts = _points(obj)                  # point lists are most of a geometry file: written directly, not one json.dumps per point
    if pts is not None: return '[' + ', '.join(pts) + ']' if len(pts) < 4 else '[\n' + ',\n'.join(pad + p for p in pts) + '\n' + ' ' * level + ']'

    if isinstance(obj, list):
        if not obj: return '[]'
        return '[\n' + ',\n'.join(pad + dumps(v, level + 1) for v in obj) + '\n' + ' ' * level + ']'

    return json.dumps(obj, ensure_ascii=False)

def _load_json(path: str):
    return json.loads(read_text(path))

_JSON = FileCache(_load_json)      # the big JSON files are parsed once per change on disk, not once per request

def read_json(path: str, default, shared: bool = False):
    """Parsed JSON file (default when it does not exist). Callers get their own copy unless `shared` (read-only use of a big document)."""
    with _SOON_LOCK: doc = _SOON.get(path)                          # a document waiting to be written is the current one
    if doc is None:
        if not os.path.exists(path): return default
        doc = _JSON.get(path)

    return doc if shared else copy.deepcopy(doc)

def write_json(path: str, obj, keep: bool = False) -> None:
    """keep: obj is never changed in place afterwards, so reads share it instead of parsing the file again"""
    with _SOON_LOCK:
        _SOON.pop(path, None); t = _SOON_TIMER.pop(path, None)
        if t: t.cancel()

    with _WRITE_LOCK:
        atomic_write(path, dumps(obj) + '\n')
        _JSON.put(path, obj) if keep else _JSON.forget(path)

# Writes that can wait: reads see the new document at once, the file is written in the background a moment after the last change
_SOON: dict = {}
_TEXTS: dict = {}
_SOON_TIMER: dict = {}
_SOON_LOCK, _WRITE_LOCK = threading.Lock(), threading.Lock()

def write_json_soon(path: str, obj, delay: float = 0.6) -> None:
    """write_json, a moment later and off the caller's time. obj must not be changed in place afterwards (replace it instead)."""
    with _SOON_LOCK:
        _SOON[path] = obj; t = _SOON_TIMER.pop(path, None)
        if t: t.cancel()
        t = _SOON_TIMER[path] = threading.Timer(delay, flush_json, (path,)); t.daemon = True; t.start()

def flush_json(path: str | None = None) -> None:
    """Writes the waiting documents (path: only that one) now"""
    for p in ([path] if path else list(_SOON)):
        with _WRITE_LOCK:
            with _SOON_LOCK: obj = _SOON.get(p)
            if obj is None: continue
            old = _TEXTS.get(p) or {}; old['new'] = {}; text = dumps(obj, 0, old) + '\n'; _TEXTS[p] = old['new']          # a change to one route writes out one route's path
            atomic_write(p, text); _JSON.put(p, obj)          # what was written is what a read would parse: kept, not read back
            with _SOON_LOCK:
                if _SOON.get(p) is obj: del _SOON[p]

atexit.register(flush_json)                                             # nothing waiting is lost when the tracer stops