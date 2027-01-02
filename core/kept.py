"""Slow results kept between builds, used again for as long as what they were made from stays the same"""

from __future__ import annotations

import hashlib
import json
import marshal
import os
import pickle
from typing import Any

from core.paths import CACHE_DIR

def data_print(v: Any) -> str:
    """A fingerprint of plain data"""
    try: data = marshal.dumps(v, 2)          # (that version writes equal data as equal bytes; ten times faster than as text)
    except ValueError: data = json.dumps(v, default=repr).encode()
    return hashlib.sha1(data).hexdigest()

def kept(name: str, key: str, make) -> Any:
    """make(), or what it gave the last time when the key is the same; without a readable file it is simply worked out"""
    path = os.path.join(CACHE_DIR, name + '.pickle')
    try:
        with open(path, 'rb') as f:
            if pickle.load(f) == key: return pickle.load(f)
    except Exception: pass

    out = make(); tmp = f'{path}.{os.getpid()}.tmp'
    try:
        os.makedirs(CACHE_DIR, exist_ok=True)
        with open(tmp, 'wb') as f: pickle.dump(key, f, 5); pickle.dump(out, f, 5)
        os.replace(tmp, path)
    except OSError:
        try: os.remove(tmp)
        except OSError: pass

    return out
