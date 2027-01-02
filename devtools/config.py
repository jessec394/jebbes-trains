"""Tunables for the track tool. File locations are shared with the website build: see core/paths.py."""
from __future__ import annotations
import os

from core.paths import (CACHE_DIR, STATIC_DIR, TRACK_DIR, DETAILED_FILE,
                        WAYPOINTS_FILE, EDITS_FILE, GEOMETRY_DIR, DIRECTIONS_FILE)

GRAPH_DB    = os.path.join(CACHE_DIR, 'rail.sqlite')
REGIONS     = ('north-america', 'central-america')          # Geofabrik's extracts the track comes from: the second is all of Central America and the Caribbean
EDIT_REPORT = os.path.join(CACHE_DIR, 'edit_report.json')

# railway=* values that become routable track.
RAIL_KINDS = {'rail', 'light_rail', 'subway', 'tram', 'narrow_gauge',
              'monorail', 'funicular', 'preserved', 'construction', 'proposed'}
# Track mapped in OSM / OpenRailwayMap as not yet built: part of the Future map's graph only (traceable, editable, parallel-able there).
FUTURE_KINDS = {'construction', 'proposed'}

# Routing is purely geometric: the shortest path between waypoints. No weights, penalties or prices of any kind.

EDIT_ATTACH_M      = 3.0     # a drawn end connects to existing track only if it actually touches it (the editor snaps ends exactly); no invented stubs
BRIDGE_M           = 10.0    # a track END that does not quite touch other track still connects if the track lies within this distance roughly in line with it (a gap, or an overshoot);
                             # track alongside (parallel lanes) is never bridged to
REMOVE_TOLERANCE_M = 12.0    # a remove-line captures base edges lying within this
MAX_SNAP_M         = 2000.0  # waypoint further than this from any track = unroutable
OUTPUT_SIMPLIFY_M  = 0.4     # Douglas-Peucker tolerance for exported geometry
OUTPUT_DECIMALS    = 6

# A database the running tracer has open can't be replaced: the new one waits beside it, and is put in place at the next start

def swap(new: str, path: str) -> bool:
    """-> whether it is in place now"""
    try: os.replace(new, path)
    except PermissionError: os.replace(new, path + '.next'); return False
    if os.path.exists(path + '.next'): os.remove(path + '.next')
    return True

def adopt() -> None:
    for path in (GRAPH_DB, os.path.join(CACHE_DIR, 'osm_platforms.sqlite')):
        if os.path.exists(path + '.next'):
            try: os.replace(path + '.next', path)
            except PermissionError: pass          # another tracer has it open
