// The map and its first tiles, started before the map data has arrived (BASEMAPS and DATA_CREDIT come from builder/map_builder.py)
var PageMap = L.map('TransitMap', {center: [39, -101], zoom: 5, zoomControl: false, preferCanvas: true});
PageMap.attributionControl.addAttribution(DATA_CREDIT);
var PageBasemaps = {};
Object.keys(BASEMAPS).forEach(function(n) { PageBasemaps[n] = L.tileLayer(BASEMAPS[n][0], {attribution: BASEMAPS[n][1], maxZoom: 18, maxNativeZoom: 18}); });
PageBasemaps[Object.keys(BASEMAPS)[0]].addTo(PageMap);
