import gc, os, sys

sys.path.insert(0, os.path.abspath(os.path.dirname(__file__)))

from core import paths
from core.datafile import load_namespace
from builder.map_builder import MapBuilder
from builder import images

gc.disable()

simplified = load_namespace(paths.SIMPLE_FILE)
detailed = load_namespace(paths.DETAILED_FILE)
destinations, projects = images.resolve(detailed.get('Destinations') or {}, detailed.get('Projects') or {})

builder = MapBuilder(
    projects     = projects,
    destinations = destinations,
    simple       = {k: simplified[k] for k in ('Lines', 'Stations', 'Nodes', 'Segments', 'Modes')},
)

builder.build()
builder.save(paths.OUTPUT_HTML)