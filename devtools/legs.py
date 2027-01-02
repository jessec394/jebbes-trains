"""The legs of each route as the page draws them, kept on disk with the route's fingerprint (TrackProject.route_sig): opened again, a route is shown without routing it again until its stops or the track near it change."""
from __future__ import annotations
import hashlib, json, os, queue, sqlite3, threading, zlib
from . import config

FILE = os.path.join(config.CACHE_DIR, 'route_legs2.sqlite')
MOST = 4000          # legs kept for one route

def leg_key(a, b) -> str: return f'{a[0]:.6f},{a[1]:.6f}|{b[0]:.6f},{b[1]:.6f}'

class LegStore:
    def __init__(self, P, path: str = FILE):
        self.P, self.path, self.last = P, path, (None, None, {})          # last: the route read last (route, fingerprint, its legs), as a page asks for one in several parts
        self.lock, self.jobs = threading.Lock(), queue.Queue()
        threading.Thread(target=self._keep, daemon=True).start()

    def _db(self) -> sqlite3.Connection:
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        db = sqlite3.connect(self.path, timeout=5); db.execute('CREATE TABLE IF NOT EXISTS legs (route TEXT PRIMARY KEY, sig TEXT, quick TEXT, data BLOB)')
        return db

    def _read(self, route: tuple, sig: str, by: str = 'sig') -> dict:
        if self.last[:2] == (route, sig): return self.last[2]
        db = self._db()
        try: row = db.execute(f'SELECT data FROM legs WHERE route=? AND {by}=?', ('|'.join(route), sig)).fetchone()
        finally: db.close()
        self.last = (route, sig, json.loads(zlib.decompress(row[0])) if row else {})
        return self.last[2]

    def _entry(self, route: tuple) -> dict:
        from core.traced import get_entry
        return get_entry(self.P.waypoints_doc(), *route) or {}

    def _sig(self, route: tuple) -> str: return self.P.route_sig(*route, self._entry(route))

    def _quick(self, route: tuple) -> str:
        """The route's stops and waypoints and the track as a whole: known at once, but any edit to the track changes it"""
        return hashlib.sha1(repr((config.OUTPUT_DECIMALS, self.P._net_key(route[3]), self.P._route_points(*route, self._entry(route)), *([self.P.RUNS_VERSION, sorted(w)] if (w := self.P.group_keys(*route)) else []))).encode()).hexdigest()

    def get(self, route: tuple) -> dict:
        """{leg_key: leg} of a route as it is now. READ ONLY."""
        try:
            quick = self._quick(route)
            with self.lock: hit = self._read(route, quick, 'quick')
            if hit: return hit
            with self.lock: return self._read(route, self._sig(route))
        except Exception: return {}          # routed instead

    def add(self, route: tuple, name: str, net, legs: dict) -> None:
        """Legs of a route just found on a network (P.net(name)): kept in the background, unless the track has changed since"""
        if legs: self.jobs.put((route, name, net, legs))

    def _keep(self) -> None:
        while True:
            route, name, net, legs = self.jobs.get()
            try:
                sig, quick = self._sig(route), self._quick(route)
                if self.P.net(name) is not net: continue
                with self.lock:
                    all_ = {**self._read(route, sig), **legs}
                    if len(all_) > MOST: all_ = legs
                    db = self._db()
                    try:
                        with db: db.execute('REPLACE INTO legs VALUES (?,?,?,?)', ('|'.join(route), sig, quick, zlib.compress(json.dumps(all_, separators=(',', ':')).encode(), 3)))
                    finally: db.close()
                    self.last = (route, quick, all_)
            except Exception: pass          # routed again next time
