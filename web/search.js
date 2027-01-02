// A project's popup, search, the places and projects bars, and the window that lists lines

var PROJECT_FOCUS_ZOOM = 14;

// Zoom used when a project is opened from a menu, by size code
var PROJECT_FOCUS_ZOOM_BY_RADIUS = {X: 7, L: 8, M: 11, S: 14};

function ShowInfoPopup(InfoKey, zoomIn) {
    var Info = InfoPoints[InfoKey];
    if (!Info) return;
    SetSheet('peek');

    SelectedInfoPoint = InfoKey;
    SetProjectSelected(InfoKey, true);

    document.getElementById('InfoPopupTitle').innerText = InfoKey;
    document.getElementById('InfoPopupSource').innerText = Info.Type;

    var Content = '';
    if (Info.Image) {
        var imgAttrs = ImageAttrs(PROJECT_IMAGE_BASE, Info.Image);
        Content += `<img src="${imgAttrs.src}" ${imgAttrs.extra} class="InfoPopupImage" ${Info.Link ? `onclick="window.open(${EscapeHtml(OmniJs(Info.Link))}, '_blank', 'noopener')" title="Click to visit link"` : ''} alt="${EscapeHtml(InfoKey)}">`;
        if (Info.ImageCredit) Content += Info.ImageSource ? `<a class="InfoPopupCredit" href="${EscapeHtml(Info.ImageSource)}" target="_blank" rel="noopener" title="Open where this picture comes from">Image: ${EscapeHtml(Info.ImageCredit)}</a>` : `<div class="InfoPopupCredit">Image: ${EscapeHtml(Info.ImageCredit)}</div>`;
    }

    Content += `<div class="InfoPopupDescription">${EscapeHtml(Info.Description)}</div>`;

    // Swap out a station or place panel without letting the globe zoom out in between
    if (CurrentStationPopup) { SplashStationFocus = false; CloseStationPopup(); }

    document.getElementById('InfoPopupContent').innerHTML = Content;
    document.getElementById('InfoPopupOverlay').style.display = 'flex';

    // Only move the map when opened from a menu
    if (zoomIn && Info.Location) FlyToVisibleCenter(Info.Location, PROJECT_FOCUS_ZOOM_BY_RADIUS[Info.Radius] || PROJECT_FOCUS_ZOOM);
    FocusSplashOnTarget(SplashTargetForPoint(Info.Location));
}

// Closes the project panel for another panel, keeping the globe focused
function HideProjectPanel() {
    if (document.getElementById('InfoPopupOverlay').style.display !== 'flex') return;
    SplashStationFocus = false;
    CloseInfoPopup();
}

function CloseInfoPopup() {
    if (SelectedInfoPoint) { SetProjectSelected(SelectedInfoPoint, false); SelectedInfoPoint = null; }

    document.getElementById('InfoPopupOverlay').style.display = 'none';
    document.getElementById('InfoPopupBackdrop').style.display = 'none';
    ReleaseSplashStationFocus();
}

var PROJECT_PIN_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="white"><path d="M6 2v20h2v-7.1l8.5-2.15c.97-.25.97-1.62 0-1.87L8 8.73V2z"/></svg>';

function MakeProjectMarkerIcon(key, info, selected) {
    var baseSize = GetProjectIconSize(info);
    var size = selected ? Math.round(baseSize * MARKER_SELECTED_SCALE) : baseSize;
    var badgeSize = Math.round(size * MARKER_BADGE_RATIO);
    var showBadge = size >= MARKER_BADGE_MIN_SIZE;
    var showLabel = size >= MARKER_LABEL_MIN_SIZE;
    var useImage = info.Image && size >= MARKER_IMAGE_MIN_SIZE;
    var ringColor = selected ? '#fbbf24' : '#3b82f6';
    var border = selected ? 7 : Math.max(2, Math.round(size * 0.015));

    var photoHtml;
    if (useImage) {
        var imgAttrs = ImageAttrs(PROJECT_IMAGE_BASE, info.Image);
        photoHtml = '<img src="' + imgAttrs.src + '" ' + imgAttrs.extra + ' alt="" loading="lazy" decoding="async" class="ProjectPulseRing" style="display:block;width:100%;height:100%;border-radius:50%;object-fit:cover;border:' + border + 'px solid ' + ringColor + ';box-shadow:0 2px 6px rgba(0,0,0,0.18);">';
    } else {
        photoHtml = '<div class="ProjectPulseRing" style="width:100%;height:100%;border-radius:50%;background:linear-gradient(135deg,#3b82f6,#1d4ed8);border:' + border + 'px solid ' + ringColor + ';box-shadow:0 2px 6px rgba(0,0,0,0.18);"></div>';
    }

    var badgeHtml = showBadge
        ? '<div style="position:absolute;bottom:0;right:0;width:' + badgeSize + 'px;height:' + badgeSize + 'px;border-radius:50%;background:linear-gradient(135deg,#3b82f6,#1d4ed8);border:3px solid #fff;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 3px rgba(0,0,0,0.2);">' + PROJECT_PIN_SVG + '</div>'
        : '';

    var labelHtml = showLabel
        ? '<div class="MarkerLabel project-label" style="border-color:#3b82f633;">' +
              EscapeHtml(key) +
              '<span class="MarkerLabelTag">' + EscapeHtml(info.Type || 'Proposal') + '</span>' +
          '</div>'
        : '';

    return WrapMarkerIcon(size, photoHtml, badgeHtml, labelHtml, 160, 44, 'ProjectMarkerIcon');
}

function BuildProjectMarker(key, info) {
    var trueLatLng = [info.Location[0], info.Location[1]];
    var iconSize = GetProjectIconSize(info);
    var marker = L.marker(trueLatLng, {icon: MakeProjectMarkerIcon(key, info, false), zIndexOffset: 500, pane: 'destMarkerPane'});
    marker.on('click', function(e) { L.DomEvent.stopPropagation(e); ShowInfoPopup(key); });
    BindHoverTooltip(marker, key + ' · ' + (info.Type || 'Proposal'), {direction: 'top', offset: [0, -iconSize / 2], className: 'ProjectTooltip', pane: 'hoverTooltipPane'});
    var dot = L.circleMarker(trueLatLng, {radius: 5, color: '#fff', weight: 2, fillColor: '#3b82f6', fillOpacity: 1, className: 'MarkerTrueDot', interactive: false});
    var layers = {marker: marker, dot: dot, selected: false, iconKey: iconSize + ''};
    var km = PROJECT_RADIUS_KM[info.Radius];
    if (km) {
        layers.circle = L.circle(trueLatLng, {
            radius: km * 1000, pane: 'overlayPane', interactive: false,
            color: '#3b82f6', weight: 1.5, opacity: 0.55, fillColor: '#3b82f6', fillOpacity: 0.12,
        });
    }

    return layers;
}

function SetProjectSelected(key, selected) {
    var layers = InfoMarkers[key];
    if (!layers) return;
    var info = InfoPoints[key];
    layers.selected = selected;
    SetMarkerIcon(layers, GetProjectIconSize(info) + (selected ? 'S' : ''), function() { return MakeProjectMarkerIcon(key, info, selected); });
}

function RenderInfoMarkers() {
    ClearInfoMarkers();
    Object.keys(InfoPoints).forEach(Key => {
        InfoMarkers[Key] = BuildProjectMarker(Key, InfoPoints[Key]);
    });
    ProjectPlaces = Object.keys(InfoPoints).map(function(k) { return BuildDestinationMarker(PROJECT_KIND, k, InfoPoints[k]); }); _placesVer++;

    UpdateProjectMarkersVisibility();
}

function ClearInfoMarkers() {
    Object.keys(InfoMarkers).forEach(function(key) {
        RemoveMarkerLayers(InfoMarkers[key]);
    });

    InfoMarkers = {};
}
// Omni-search: one box for lines, stations, places and projects, accent-insensitive

var OMNI_LIMIT = 4;                       // results per group until "Show all"
var OmniExpanded = {};                    // group -> true once "Show all" is clicked
var OmniIndex = null;                     // built on first search
var OmniFirstPick = null;                 // what Enter picks

function OmniNorm(s) {
    return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function PlaceCategoryConfig(cat) {
    return DEST_CATEGORY_CONFIG[cat] || null;
}

function OmniPlaceCategory(cat) {
    var cfg = PlaceCategoryConfig(cat);
    return { label: (cfg && cfg.label) || cat.replace(/s$/, ''), bg: (cfg && cfg.bg) || '#475569' };
}

// A search entry's lines that exist in the current view (matched by id)
var _viewIds = null, _viewIdsRegistry = null;
function LinesInView(entry) {
    if (_viewIdsRegistry !== Registry) { _viewIds = new Set((Registry || []).map(function(L) { return L.Id; })); _viewIdsRegistry = Registry; }
    return (entry.Lines || []).filter(function(l) { return _viewIds.has(l.Id); });
}

function BuildOmniIndex() {
    var idx = { stations: [], places: [], projects: [] };
    Object.keys(StationSearchIndex || {}).forEach(function(key) {
        var e = StationSearchIndex[key];
        var region = e.Region || [];
        idx.stations.push({ key: key, label: e.Label, norm: OmniNorm(e.Label), extra: OmniNorm(region.slice(0, 2).join(' ')), entry: e });
    });

    Object.keys(Destinations || {}).forEach(function(cat) {
        Object.keys(Destinations[cat]).forEach(function(name) {
            idx.places.push({ cat: cat, name: name, label: name, norm: OmniNorm(name) });
        });
    });

    Object.keys(InfoPoints || {}).forEach(function(key) {
        idx.projects.push({ key: key, label: key, norm: OmniNorm(key), extra: OmniNorm(InfoPoints[key].Type) });
    });

    return idx;
}

function OmniScore(item, q) {
    if (item.norm.indexOf(q) === 0) return 0;
    if (item.norm.indexOf(' ' + q) !== -1 || item.norm.indexOf('(' + q) !== -1) return 1;
    if (item.norm.indexOf(q) !== -1) return 2;
    if (item.extra && item.extra.indexOf(q) !== -1) return 3;   // e.g. a station's city
    return -1;
}

// A station with several platforms is one result, not one per platform.
function OmniOnePerStation(items) {
    var seen = {};
    return items.filter(function(it) {
        var id = StationGroupBase(it.key) + '|' + it.label + '|' + ((it.entry.Region || [])[0] || '');
        if (seen[id]) return false;
        return (seen[id] = true);
    });
}

function OmniMatch(list, q, keep) {
    var out = [];
    list.forEach(function(item) {
        var s = OmniScore(item, q);
        if (s >= 0 && (!keep || keep(item))) out.push({ s: s, item: item });
    });

    out.sort(function(a, b) { return a.s - b.s || a.item.label.length - b.item.label.length || a.item.label.localeCompare(b.item.label); });
    return out.map(function(o) { return o.item; });
}

// Bolds the matched part of a label (accent-insensitive).
function OmniHighlight(label, q) {
    var i = OmniNorm(label).indexOf(q);
    if (i < 0 || OmniNorm(label).length !== label.length) return EscapeHtml(label);
    return EscapeHtml(label.slice(0, i)) + '<b>' + EscapeHtml(label.slice(i, i + q.length)) + '</b>' + EscapeHtml(label.slice(i + q.length));
}

var OnOmniSearch = Debounce(RenderOmniResults, 90);

function RenderOmniResults() {
    var input = document.getElementById('SearchInput');
    var box = document.getElementById('OmniResults');
    if (!input || !box) return;
    var raw = input.value.trim();
    var q = OmniNorm(raw);
    document.getElementById('OmniSearch').classList.toggle('has-query', raw.length > 0);
    _DoFilterList();

    // Lines: tell the list header when nothing matches.
    var section = document.getElementById('LinesSection');
    if (section && q) section.open = true;
    var lines = document.getElementById('LinesView');
    var anyLine = !!document.querySelector('#ListContainer .Item:not([style*="display: none"])');
    lines.classList.toggle('no-match', !!q && !anyLine);
    var firstLine = q && anyLine ? document.querySelector('#ListContainer .Item:not([style*="display: none"])') : null;

    OmniFirstPick = null;
    if (q.length < 2) { box.innerHTML = ''; box.classList.remove('has-results'); OmniExpanded = {}; return; }
    OmniIndex = OmniIndex || BuildOmniIndex();

    var mode = CurrentMapMode;
    var visibleStations = ComputeVisibleStationKeys();   // stations of switched-on modes
    var groups = [
        { id: 'stations', title: 'Stations', items: OmniOnePerStation(OmniMatch(OmniIndex.stations, q, function(st) { return visibleStations.has(st.key) && LinesInView(st.entry).length > 0; })) },
        { id: 'places', title: 'Places', items: OmniMatch(OmniIndex.places, q, function(p) {
            return DestExists(Destinations[p.cat][p.name], mode);
        }) },
        { id: 'projects', title: 'Projects', items: mode === 'Fantasy' ? OmniMatch(OmniIndex.projects, q) : [] }
    ];

    var html = [];
    groups.forEach(function(g) {
        if (!g.items.length) return;
        var shown = OmniExpanded[g.id] ? g.items : g.items.slice(0, OMNI_LIMIT);
        html.push('<div class="OmniGroup"><div class="OmniGroupTitle">' + g.title + '<span class="OmniGroupCount">' + g.items.length + '</span></div>');
        shown.forEach(function(item, i) {
            var pick = OmniPickCall(g.id, item);
            if (!OmniFirstPick) OmniFirstPick = function() { box.querySelector('.OmniItem').click(); };
            html.push('<button class="OmniItem" onclick="' + EscapeHtml(pick) + '">' + OmniItemHtml(g.id, item, q) + '</button>');
        });

        if (g.items.length > shown.length) {
            html.push('<button class="OmniMore" onclick="OmniExpanded[\'' + g.id + '\']=true; RenderOmniResults()">Show all ' + g.items.length + '</button>');
        }

        html.push('</div>');
    });

    if (!OmniFirstPick && firstLine) OmniFirstPick = function() { SelectLine(firstLine.getAttribute('data-lineid')); };
    box.innerHTML = html.join('');
    box.classList.toggle('has-results', html.length > 0);
}

function OmniJs(s) { return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"; }

function OmniPickCall(group, item) {
    if (group === 'stations') return 'OmniPick(function(){ ShowStationPopupFromSearch(' + OmniJs(item.key) + '); })';
    if (group === 'places')   return 'OmniPick(function(){ ShowDestinationPopup(' + OmniJs(item.cat) + ', ' + OmniJs(item.name) + ', true); })';
    return 'OmniPick(function(){ ShowInfoPopup(' + OmniJs(item.key) + ', true); })';
}

function OmniItemHtml(group, item, q) {
    var icon = '', meta = '';
    if (group === 'stations') {
        var e = item.entry, region = e.Region || [];
        var where = [region[0], region[1]].filter(Boolean).join(', ');
        var dots = LinesInView(e).slice(0, 5).map(function(l) { return '<span class="OmniDot" style="background:' + l.Color + '"></span>'; }).join('');
        // Many stations share a name; the first serving line and a count tell them apart
        var lines = LinesInView(e);
        var served = lines.length ? EscapeHtml(lines[0].Name) + (lines.length > 1 ? ' +' + (lines.length - 1) : '') : '';
        icon = '<span class="OmniIcon omni-station"></span>';
        meta = (dots ? '<span class="OmniDots">' + dots + '</span>' : '') +
               '<span class="OmniMetaText">' + [where ? EscapeHtml(where) : '', served].filter(Boolean).join(' · ') + '</span>';
    } else if (group === 'places') {
        var cat = OmniPlaceCategory(item.cat);
        icon = '<span class="OmniIcon omni-place" style="background:' + cat.bg + '"></span>';
        meta = EscapeHtml(cat.label);
    } else {
        icon = '<span class="OmniIcon omni-project"></span>';
        meta = EscapeHtml(InfoPoints[item.key].Type || 'Project');
    }

    return icon + '<span class="OmniText"><span class="OmniName">' + OmniHighlight(item.label, q) + '</span><span class="OmniMeta">' + meta + '</span></span>';
}

function OmniPick(fn) {
    fn();
    // On phones the sidebar covers the map: get it out of the way.
    if (IsPhone()) SetSheet(SelectedId ? 'half' : 'peek');
}

function OnOmniSearchKey(e) {
    if (WalkResults(e, 'OmniResults')) return;
    if (e.key === 'Enter') {
        RenderOmniResults();
        if (OmniFirstPick) OmniFirstPick();
    } else if (e.key === 'Escape') ClearOmniSearch();
}

function ClearOmniSearch() {
    var input = document.getElementById('SearchInput');
    if (!input) return;
    input.value = '';
    OmniExpanded = {};
    RenderOmniResults();
    input.focus();
}

// Settings (the map's style, line colors, zoom and tools): opens from its button, closes by clicking outside or Escape
function ToggleLayersPanel(e, open) {
    if (e) e.stopPropagation();
    var ctl = document.getElementById('MapToolbar'), next = open === undefined ? !ctl.classList.contains('open') : open;
    if (next) { CloseExploreOverlays('style'); if (CurrentStationPopup) CloseStationPopup(); }
    ctl.classList.toggle('open', next);
    if (next) RenderSplitModes();
    document.getElementById('LayersToggle').setAttribute('aria-expanded', String(next));
}

document.addEventListener('click', function(e) {
    var ctl = document.getElementById('MapToolbar');
    if (ctl && ctl.classList.contains('open') && !ctl.contains(e.target)) ToggleLayersPanel(null, false);
});

document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') ToggleLayersPanel(null, false);
});

// Explore widgets: place chips and the projects drawer

var HiddenDestCategories = new Set();     // categories switched off while places are on
var ProjectsStripBuilt = false;

function InitExploreWidgets() {
    RenderPlacesChips();
    RenderStationsPreview();
    RenderProjectsCard();
    SyncProjectsDock();
}

// Places

function DestCategories() { return Object.keys(Destinations || {}); }

function PlaceCategoryOn(cat) { return !DestinationsHidden && !HiddenDestCategories.has(cat); }

function ToggleDestCategory(cat) {
    var all = DestCategories();
    if (DestinationsHidden) {
        // Places were off entirely: turn on just this category.
        DestinationsHidden = false;
        HiddenDestCategories = new Set(all.filter(function(c) { return c !== cat; }));
    } else if (HiddenDestCategories.has(cat)) {
        HiddenDestCategories.delete(cat);
    } else {
        HiddenDestCategories.add(cat);
        if (HiddenDestCategories.size >= all.length) {   // last one off: places off
            DestinationsHidden = true;
            HiddenDestCategories.clear();
        }
    }

    SyncDestinationToggleUI();
    UpdateDestinationMarkersVisibility();
}

// The bar of places: an eye for all of them, each category on or off the map (its tile as on the map), and the window listing them all
function RenderPlacesChips() {
    var host = document.getElementById('PlacesChips');
    if (!host || typeof Destinations === 'undefined') return;
    var anyOn = DestCategories().some(PlaceCategoryOn);
    host.innerHTML = '<button class="PlacesAll' + (anyOn ? ' on' : '') + '" onclick="ToggleAllPlaces()" aria-pressed="' + anyOn + '" title="' + (anyOn ? 'Hide' : 'Show') + ' all places on the map">' + Ico(anyOn ? 'eye' : 'eyeoff', 16) + '<span>Places</span></button><i></i>' +
        DestCategories().map(function(cat) {
            var full = PlaceCategoryConfig(cat), on = PlaceCategoryOn(cat), n = Object.keys(Destinations[cat]).filter(function(p) { return DestExists(Destinations[cat][p], CurrentMapMode); }).length;
            return '<button class="PlaceTab' + (on ? ' on' : '') + '" style="--c:' + OmniPlaceCategory(cat).bg + '" onclick="ToggleDestCategory(' + EscapeHtml(OmniJs(cat)) + ')" aria-pressed="' + on + '" aria-label="' + EscapeHtml(cat) + '" title="' + (on ? 'Hide ' : 'Show ') + n + ' ' + EscapeHtml(cat.toLowerCase()) + '">' +
                '<b><svg viewBox="0 0 24 24">' + (full ? full.icon : '') + '</svg></b><span>' + EscapeHtml(cat) + '</span></button>';
        }).join('') + '<i></i><button class="PlacesBrowse" onclick="OpenDestBrowseModal()" title="Browse every place" aria-label="Browse every place">' + Ico('search', 16) + '</button>';
}

// All place markers on (every category) or off.
function ToggleAllPlaces() { SetAllPlaces(!DestCategories().some(PlaceCategoryOn)); }

function SetAllPlaces(on) {
    DestinationsHidden = !on;
    HiddenDestCategories.clear();
    SyncDestinationToggleUI();
    UpdateDestinationMarkersVisibility();
}

// Stations preview: every station in the view, busiest first, loading more on scroll
var STATIONS_PREVIEW_PAGE = 15;   // rows added each time the list nears its end
var StationsPreviewRows = [];     // every station in the current view, busiest first
var StationsPreviewShown = 0;

function RenderStationsPreview() {
    var host = document.getElementById('StationsPreview');
    if (!host || typeof StationSearchIndex === 'undefined') return;
    // Only lines of switched-on modes in this view count
    var current = new Set(Registry.filter(function(L) { return !LineSwitchedOff(L); })
        .map(function(L) { return L.Id; }));
    var seen = {};
    var rows = [];
    Object.keys(StationSearchIndex).forEach(function(key) {
        var e = StationSearchIndex[key];
        var lines = (e.Lines || []).filter(function(l) { return current.has(l.Id); });
        if (!lines.length) return;
        var region = e.Region || [];
        var id = (e.StationLabel || e.Label) + '|' + (region[0] || region[1] || '');           // a station split across platforms counts once
        if (seen[id] && seen[id].lines.length >= lines.length) return;
        seen[id] = { key: key, entry: e, lines: lines };
    });

    Object.keys(seen).forEach(function(id) { rows.push(seen[id]); });
    rows.sort(function(a, b) { return b.lines.length - a.lines.length || (a.entry.StationLabel || a.entry.Label).localeCompare(b.entry.StationLabel || b.entry.Label); });
    StationsPreviewRows = rows;
    StationsPreviewShown = 0;
    host.innerHTML = '';
    host.scrollTop = 0;
    AppendStationsPreview();
    if (!host._endless) {
        host._endless = true;   // scrolling near the end loads the next page
        host.addEventListener('scroll', function() {
            if (host.scrollTop + host.clientHeight > host.scrollHeight - 60) AppendStationsPreview();
        });
    }
}

function AppendStationsPreview() {
    var host = document.getElementById('StationsPreview');
    if (!host || StationsPreviewShown >= StationsPreviewRows.length) return;
    var page = StationsPreviewRows.slice(StationsPreviewShown, StationsPreviewShown + STATIONS_PREVIEW_PAGE);
    StationsPreviewShown += page.length;
    host.insertAdjacentHTML('beforeend', page.map(function(r) {
        var region = r.entry.Region || [];
        var where = [region[0], region[1]].filter(Boolean).join(', ');
        return '<button class="StationPreviewRow" onclick="ShowStationPopupFromSearch(' + EscapeHtml(OmniJs(MainStop([r.key].concat(StationGroupMembers(r.key))))) + ')">' + SubThumbHtml(r.entry) +
            '<span class="StationPreviewText"><span class="StationPreviewName">' + EscapeHtml(r.entry.StationLabel || r.entry.Label) + '</span>' +
            (where ? '<span class="StationPreviewWhere">' + EscapeHtml(where) + '</span>' : '') + '</span>' +
            '<span class="StationPreviewLines">' + r.lines.length + (r.lines.length === 1 ? ' line' : ' lines') + '</span>' +
        '</button>';
    }).join(''));
}

// Projects

// The sidebar's Projects banner: a strip of five project photos and the count.
function RenderProjectsCard() {
    var mosaic = document.getElementById('ProjectsMosaic');
    if (!mosaic || typeof InfoPoints === 'undefined') return;
    var keys = Object.keys(InfoPoints).sort(function(a, b) { return a.localeCompare(b); });
    var withImages = keys.filter(function(k) { return InfoPoints[k].Image; });
    mosaic.innerHTML = withImages.slice(0, 5).concat(['', '', '', '', '']).slice(0, 5).map(function(k) {
        if (!k) return '<span></span>';
        var img = ImageAttrs(PROJECT_IMAGE_BASE, InfoPoints[k].Image);
        return '<span><img src="' + img.src + '" ' + img.extra + ' alt="" loading="lazy" decoding="async"></span>';
    }).join('');

    var count = document.getElementById('ProjectsCardCount');
    if (count) count.textContent = keys.length;
}

// The projects card follows the sidebar's bottom edge on desktop
function PositionProjectsCard() {
    var card = document.getElementById('ProjectsCard');
    var sidebar = document.getElementById('Sidebar');
    if (!card || !sidebar) return;
    if (window.innerWidth <= 768) { card.style.top = card.style.left = card.style.width = card.style.transform = ''; return; }
    var collapsed = sidebar.classList.contains('collapsed');
    var top = sidebar.offsetTop + sidebar.offsetHeight + 12;
    card.style.top = top + 'px';
    card.style.left = sidebar.offsetLeft + 'px';
    card.style.width = sidebar.offsetWidth + 'px';
    card.style.transform = collapsed ? 'translateX(-' + (sidebar.offsetWidth + 40) + 'px)' : '';
}

(function InitProjectsCardPosition() {
    var sidebar = document.getElementById('Sidebar');
    if (!sidebar) return;
    if (window.ResizeObserver) new ResizeObserver(PositionProjectsCard).observe(sidebar);
    window.addEventListener('resize', PositionProjectsCard);
    PositionProjectsCard();
})();

function OpenProjectsWindow() {
    ToggleProjectsDrawer(true);
    ToggleProjectsExpanded(true);
}

function SyncProjectsDock() {
    var drawer = document.getElementById('ProjectsDrawer');
    if (!drawer || typeof InfoPoints === 'undefined') return;
    var future = CurrentMapMode === 'Fantasy' && Object.keys(InfoPoints).length > 0;
    var card = document.getElementById('ProjectsCard');
    if (card) card.style.display = future ? '' : 'none';
    drawer.classList.toggle('unavailable', !future);
    if (!future) ToggleProjectsDrawer(false);
}

function BuildProjectsStrip() {
    var strip = document.getElementById('ProjectsStrip');
    if (!strip || ProjectsStripBuilt) return;
    ProjectsStripBuilt = true;
    var keys = Object.keys(InfoPoints).sort(function(a, b) { return a.localeCompare(b); });
    strip.innerHTML = keys.map(function(key) {
        var info = InfoPoints[key];
        var img = info.Image ? ImageAttrs(PROJECT_IMAGE_BASE, info.Image) : null;
        var search = OmniNorm([key, info.Type, info.Description].join(' '));
        return '<button class="ProjectCard" onclick="PickProject(' + EscapeHtml(OmniJs(key)) + ')" title="' + EscapeHtml(key) + '" ' +
            'data-search="' + EscapeHtml(search) + '" data-source="' + EscapeHtml(info.Type || '') + '">' +
            '<span class="ProjectCardImage">' + (img ? '<img src="' + img.src + '" ' + img.extra + ' alt="" loading="lazy" decoding="async">' : '') + '</span>' +
            '<span class="ProjectCardName">' + EscapeHtml(key) + '</span>' +
            (info.Type ? '<span class="ProjectCardSource">' + EscapeHtml(info.Type) + '</span>' : '') +
        '</button>';
    }).join('');

    // A mouse wheel scrolls the strip sideways (not in the expanded grid).
    strip.addEventListener('wheel', function(e) {
        if (ProjectsExpanded) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { strip.scrollLeft += e.deltaY; e.preventDefault(); }
    }, { passive: false });

    // Type filter chips (Proposal, Planned, ...), shown when expanded.
    var sources = {};
    keys.forEach(function(k) { var src = InfoPoints[k].Type; if (src) sources[src] = (sources[src] || 0) + 1; });
    var chips = document.getElementById('ProjectsSourceChips');
    if (chips) {
        // The most common sources up front; the long tail behind "+N more".
        var ordered = Object.keys(sources).sort(function(a, b) { return sources[b] - sources[a] || a.localeCompare(b); });
        var TOP = 8;
        chips.innerHTML = ordered.map(function(src, i) {
            return '<button class="ProjectSourceChip' + (i >= TOP ? ' extra' : '') + '" data-source="' + EscapeHtml(src) + '" onclick="ToggleProjectSource(' + EscapeHtml(OmniJs(src)) + ')">' +
                EscapeHtml(src) + ' <span>' + sources[src] + '</span></button>';
        }).join('') +
        (ordered.length > TOP ? '<button class="ProjectSourceChip more" onclick="this.parentNode.classList.toggle(\'show-all\'); this.textContent = this.parentNode.classList.contains(\'show-all\') ? \'Fewer\' : \'+' + (ordered.length - TOP) + ' more\'">+' + (ordered.length - TOP) + ' more</button>' : '');
    }
}

var ProjectsExpanded = false;
var ProjectSourceFilter = null;   // one source at a time, or null for all

function ToggleProjectsExpanded(open) {
    var drawer = document.getElementById('ProjectsDrawer');
    if (!drawer) return;
    var next = open === undefined ? !ProjectsExpanded : open;
    if (next && !drawer.classList.contains('open')) ToggleProjectsDrawer(true);
    ProjectsExpanded = next;
    drawer.classList.toggle('expanded', next);
    var dock = document.getElementById('ProjectsDock');
    if (dock) dock.classList.toggle('expanded', next);   // lifts it above the sidebar
    var btn = document.getElementById('ProjectsExpandBtn');
    if (btn) { btn.title = next ? 'Shrink' : 'Expand'; btn.setAttribute('aria-label', btn.title); }
    if (next) {
        var input = document.getElementById('ProjectsSearch');
        if (input) setTimeout(function() { input.focus({ preventScroll: true }); }, 50);
    }
}

function ToggleProjectSource(src) {
    ProjectSourceFilter = ProjectSourceFilter === src ? null : src;
    document.querySelectorAll('.ProjectSourceChip').forEach(function(chip) {
        chip.classList.toggle('on', chip.getAttribute('data-source') === ProjectSourceFilter);
    });

    FilterProjects();
}

function FilterProjects() {
    var input = document.getElementById('ProjectsSearch');
    var q = OmniNorm(input ? input.value.trim() : '');
    var shown = 0;
    document.querySelectorAll('#ProjectsStrip .ProjectCard').forEach(function(card) {
        var ok = (!q || card.getAttribute('data-search').indexOf(q) !== -1) &&
                 (!ProjectSourceFilter || card.getAttribute('data-source') === ProjectSourceFilter);
        card.style.display = ok ? '' : 'none';
        if (ok) shown++;
    });

    var drawer = document.getElementById('ProjectsDrawer');
    if (drawer) drawer.classList.toggle('no-results', shown === 0);
}

// From the big window, step back to the map to show the project.
function PickProject(key) {
    if (ProjectsExpanded) ToggleProjectsDrawer(false);
    ShowInfoPopup(key, true);
}

function ToggleProjectsDrawer(open) {
    var drawer = document.getElementById('ProjectsDrawer');
    if (!drawer) return;
    var next = open === undefined ? !drawer.classList.contains('open') : open;
    if (next && drawer.classList.contains('unavailable')) return;
    if (next) { CloseExploreOverlays('projects'); BuildProjectsStrip(); }
    if (!next && ProjectsExpanded) ToggleProjectsExpanded(false);
    drawer.classList.toggle('open', next);
}

// Only one explore popover is open at a time.
function CloseExploreOverlays(except) {
    if (except !== 'projects') ToggleProjectsDrawer(false);
    if (except !== 'style') ToggleLayersPanel(null, false);
}

document.addEventListener('click', function(e) {
    var drawer = document.getElementById('ProjectsDrawer');
    var banner = document.getElementById('ProjectsCard');
    if (drawer && drawer.classList.contains('open') && !drawer.contains(e.target) && !(banner && banner.contains(e.target))) ToggleProjectsDrawer(false);
});

document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    ToggleProjectsDrawer(false);
});

// Places on the globe, projected like the station dot

function ProjectLatLonRaw(latLon) {
    var proj = SplashData && SplashData.Projection;
    if (!proj || !latLon) return null;
    var n = proj[0], F = proj[1], lon0 = proj[2], rad = Math.PI / 180;
    var d = (((latLon[1] - lon0 + 180) % 360) + 360) % 360 - 180;
    var theta = n * d * rad;
    var lat = Math.max(Math.min(latLon[0], 89.9), -89.9);
    var r = F / Math.pow(Math.tan(Math.PI / 4 + lat * rad / 2), n);
    return [r * Math.sin(theta), r * Math.cos(theta)];
}

function ProjectToContinent(latLon) {
    var fit = SplashData && SplashData.ContinentFit;
    var p = ProjectLatLonRaw(latLon);
    if (!fit || !p) return null;
    var half = (SplashData.Size || 1000) / 2;
    return [half + (p[0] - fit[0]) * fit[2], half + (p[1] - fit[1]) * fit[2]];
}

// Lines window: every line in the view, grouped by mode or agency

var RouteBrowseSort = 'mode';   // 'mode' or 'agency'
var RouteBrowseCollapsed = { mode: new Set(), agency: new Set() };

function OpenRouteBrowseModal() {
    var input = document.getElementById('RouteBrowseFilterInput');
    SetModalOpen('RouteBrowse', true);
    if (!RouteBrowseCollapsed.ready) { RouteBrowseCollapsed.ready = true; ['Fantasy', 'Present'].forEach(function(k) { (((DataSets || {})[LineDetail] || {})[k] || Registry).forEach(function(L) { RouteBrowseCollapsed.mode.add(String(L.ModeId)); RouteBrowseCollapsed.agency.add(L.Operator); }); }); }          // every group starts folded
    if (input) {
        input.value = '';
        if (!input._wired) {
            input._wired = true;
            input.addEventListener('input', Debounce(function() { RenderRouteBrowseModal(input.value); }, 80));
        }

        setTimeout(function() { input.focus(); }, 50);
    }

    RenderRouteBrowseModal('');
}

function CloseRouteBrowseModal() {
    SetModalOpen('RouteBrowse', false);
}

function SetRouteBrowseSort(sort) {
    RouteBrowseSort = sort;
    document.querySelectorAll('#RouteSortSwitch button').forEach(function(btn) {
        btn.classList.toggle('active', btn.getAttribute('data-sort') === sort);
    });

    var list = document.getElementById('RouteBrowseList');
    if (list) list.scrollTop = 0;
    var input = document.getElementById('RouteBrowseFilterInput');
    RenderRouteBrowseModal(input ? input.value : '');
}

function SetRouteBrowseView(mode) {
    if (CurrentMapMode !== mode) SwitchMapMode(mode);   // refreshes this window via RefreshStationListings
    RenderRouteBrowseModeToggle();
}

function RenderRouteBrowseModeToggle() {
    var el = document.getElementById('RouteBrowseModeToggle');
    if (!el) return;
    el.innerHTML = ModeToggleHtml('SetRouteBrowseView');
}

function ToggleRouteGroup(details) {
    var key = details.getAttribute('data-group');
    var set = RouteBrowseCollapsed[RouteBrowseSort], input = document.getElementById('RouteBrowseFilterInput');
    if (input && input.value.trim()) return;          // opened by the search, not by hand
    if (details.open) set.delete(key); else set.add(key);
    SyncCollapseAllLabel('RouteBrowseList', 'RouteCollapseAll');
}

function RenderRouteBrowseModal(filterQuery) {
    var listEl = document.getElementById('RouteBrowseList');
    if (!listEl) return;
    RenderRouteBrowseModeToggle();
    RenderModeChips('RouteModeChips');

    var q = OmniNorm((filterQuery || '').trim());
    var lines = Registry.filter(function(L) {
        if (LineSwitchedOff(L)) return false;
        return !q || OmniNorm(L.Name + ' ' + L.Operator + ' ' + (L.ModeName || '')).indexOf(q) !== -1;
    });

    var countEl = document.getElementById('RouteBrowseCount');
    if (countEl) countEl.textContent = lines.length.toLocaleString() + (q ? ' found' : '');
    if (!lines.length) {
        listEl.innerHTML = '<div class="StationBrowseEmpty">No lines match “' + EscapeHtml(filterQuery || '') + '”</div>';
        SyncCollapseAllLabel('RouteBrowseList', 'RouteCollapseAll');
        return;
    }

    var byMode = RouteBrowseSort === 'mode';
    var groups = {}, order = [];
    lines.forEach(function(L) {
        var key = byMode ? L.ModeId : L.Operator;
        if (!groups[key]) { groups[key] = []; order.push(key); }
        groups[key].push(L);
    });

    if (byMode) {
        var modeOrder = Object.keys(Modes);
        order.sort(function(a, b) { return modeOrder.indexOf(a) - modeOrder.indexOf(b); });
    } else {
        order.sort(function(a, b) { return a.localeCompare(b); });
    }

    // A card per mode or agency; opened, its lines in columns, under a heading per agency (or per mode)
    var collapsed = RouteBrowseCollapsed[RouteBrowseSort], modeName = function(m) { return (Modes[m] && Modes[m].Name) || m; };
    document.getElementById('RouteModeChips').hidden = byMode;          // by mode the cards are the modes
    var html = order.map(function(key) {
        var subs = {}, items = groups[key]; items.forEach(function(L) { var s = byMode ? L.Operator : L.ModeId; (subs[s] = subs[s] || []).push(L); });
        var names = byMode ? Object.keys(subs).sort(function(a, b) { return a.localeCompare(b); }) : Object.keys(Modes).filter(function(m) { return subs[m]; });
        var who = byMode ? names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '') : '';
        return '<details class="StationGroup RouteCard" data-group="' + EscapeHtml(key) + '"' + (q || !collapsed.has(key) ? ' open' : '') + ' ontoggle="ToggleRouteGroup(this)"><summary>' +
            (byMode ? ModeTile(key, Modes[key] || {}, 19) : '<span class="RouteCardModes" title="' + EscapeHtml(names.map(modeName).join(', ')) + '">' + names.map(function(m) { return ModeTile(m, Modes[m], 13); }).join('') + '</span>') +
            '<span class="RouteCardName"><b>' + EscapeHtml(byMode ? modeName(key) : key) + '</b>' + (byMode ? '<small>' + EscapeHtml(who) + '</small>' : '') + '</span><span class="RouteCardCount">' + items.length + '</span>' + Ico('chevron', 13) + '</summary>' +
            names.map(function(s) {
                return (names.length > 1 || byMode ? '<div class="RouteCardSub">' + EscapeHtml(byMode ? s : modeName(s)) + '</div>' : '') + '<div class="RouteCardLines">' +
                    subs[s].sort(function(a, b) { return a.Name.localeCompare(b.Name, undefined, {numeric: true}); }).map(function(L) {
                        var n = (L.AllLineStations || []).length;
                        return '<button onclick="CommitRouteBrowseSelection(' + EscapeHtml(OmniJs(L.Id)) + ')" title="' + EscapeHtml(LineEnds(L) || L.Name) + '">' + LineTag(L) + '<span>' + EscapeHtml(L.Name) + '</span><small>' + n + (n === 1 ? ' stop' : ' stops') + '</small></button>';
                    }).join('') + '</div>';
            }).join('') + '</details>';
    });

    listEl.innerHTML = html.join('');
    SyncCollapseAllLabel('RouteBrowseList', 'RouteCollapseAll');
}

function CommitRouteBrowseSelection(id) {
    CloseRouteBrowseModal();
    if (SelectedId !== id) SelectLine(id);   // SelectLine toggles: don't deselect a line already selected
}

document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    if (IsModalOpen('RouteBrowse')) CloseRouteBrowseModal();
});
