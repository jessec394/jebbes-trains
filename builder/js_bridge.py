"""Writes the map data into the script block that starts the Leaflet frontend"""

from __future__ import annotations

import json
from core.types import StationDict, ProjectsDict, BasemapNames

class JsBridge:
    def __init__(
        self,
        datasets:            dict[str, dict],   # map name -> Fantasy / Present registries, Stations, Nodes (stations included), Modes, Destinations and that map's extras; the first is the one the page opens with
        map_name:            str,
        basemap_layer_names: BasemapNames,
        info_points:         ProjectsDict,
    ) -> None:
        self.datasets:            dict[str, dict] = datasets
        self.map_name:            str             = map_name
        self.basemap_layer_names: BasemapNames    = basemap_layer_names
        self.info_points:         ProjectsDict    = info_points

    @staticmethod
    def _extra_nodes(named: StationDict, all_nodes: StationDict) -> StationDict:
        """What all_nodes has beyond the named stations (the page puts the two back together, so the stations are not sent twice)"""
        return {k: v for k, v in all_nodes.items() if k not in named or named[k] != v}

    def generate(self) -> str:
        sets = {name: d | {'Nodes': self._extra_nodes(d['Stations'], d['Nodes'])} for name, d in self.datasets.items()}
        bl: BasemapNames = self.basemap_layer_names
        return f"""<script>
window.addEventListener('load', function() {{
    initializeMap(
        {json.dumps(self.map_name)},
        {json.dumps(sets)},
        {{
            Light:     {bl.get('Light',     'null')},
            Satellite: {bl.get('Satellite', 'null')}
        }},
        {json.dumps(self.info_points)}
    );
}});
</script>"""