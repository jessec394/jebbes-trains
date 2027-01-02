// The panel of a place, and the windows that list places, projects and stations

function BuildImageCandidates(basePath, name) {
    // ImageManifest knows each image's real extension, so only one request is made
    if (typeof ImageManifest === 'object' && ImageManifest && ImageManifest.files) {
        var rel = basePath.replace(/^data\/images\//, '').split('/').map(function(p) { try { return decodeURIComponent(p); } catch (e) { return p; } }).join('/');
        var ext = ImageManifest.files[rel + '/' + name];
        if (ext) return [basePath + '/' + encodeURIComponent(name) + '.' + ext];
        if (ImageManifest.dirs && ImageManifest.dirs.indexOf(rel) !== -1) return [];   // folder scanned: image doesn't exist
    }

    return IMAGE_EXTENSIONS.map(function(ext) { return basePath + '/' + encodeURIComponent(name) + '.' + ext; });
}

// Tries each candidate image file in turn, hiding the image once all have failed
function ImageFallback(img) {
    var candidates = JSON.parse(img.getAttribute('data-candidates') || '[]');
    var idx = parseInt(img.getAttribute('data-idx') || '0', 10) + 1;
    if (idx >= candidates.length) { img.removeAttribute('onerror'); img.style.display = 'none'; return; }
    img.setAttribute('data-idx', idx);
    img.src = candidates[idx];
}

// {src, extra} for an img tag resolving a bare image name under basePath; data: URIs pass through
function ImageAttrs(basePath, name) {
    if (!name) return null;
    if (name.indexOf('data:') === 0) return {src: name, extra: ''};          // a picture downloaded from its URL: its path is known
    if (/^https?:\/\//.test(name)) return {src: EscapeHtml(name), extra: 'referrerpolicy="no-referrer" onerror="this.style.display=&quot;none&quot;"'};          // one its site would not let the build download: shown from its own address (hidden if the site refuses that too)
    var candidates = BuildImageCandidates(basePath, name);
    if (!candidates.length) return {src: 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', extra: 'style="display:none" aria-hidden="true"'};
    var candidatesJson = JSON.stringify(candidates).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    return {src: candidates[0], extra: 'data-candidates="' + candidatesJson + '" data-idx="0" onerror="ImageFallback(this)"'};
}

function DestImageFile(dest) {
    return Array.isArray(dest.Image) ? dest.Image[0] : dest.Image;
}

function DestImageSource(dest) {
    return Array.isArray(dest.Image) ? dest.Image[1] : dest.Source;
}

// The page a picture comes from (pictures given by URL): its image and credit link there
function DestImageLink(dest) {
    return Array.isArray(dest.Image) && dest.Image[2] ? dest.Image[2] : null;
}

function ToggleAllProjects() {
    if (CurrentMapMode !== 'Fantasy') return;
    ProjectsHidden = !ProjectsHidden;
    UpdateProjectMarkersVisibility();
}

function UpdateProjectMarkersVisibility() {
    var isApplicable = (CurrentMapMode === 'Fantasy');
    var zoom = LMap ? LMap.getZoom() : 0;
    var globallyOn = isApplicable && !ProjectsHidden;
    ProjectPlaces.forEach(function(l) { var on = globallyOn && zoom < (PROJECT_MIN_ZOOM_BY_RADIUS[l.dest.Radius] || 9); if (l.on !== on) { l.on = on; _placesVer++; } });
    ArrangePlaces();

    Object.keys(InfoMarkers).forEach(function(key) {
        var layers = InfoMarkers[key];
        var info = InfoPoints[key];
        var minZoom = PROJECT_MIN_ZOOM_BY_RADIUS[info.Radius] || 9;
        var shouldShow = globallyOn && zoom >= minZoom;
        var isShown = LMap.hasLayer(layers.marker);
        if (shouldShow && !isShown) AddMarkerLayers(layers);
        else if (!shouldShow && isShown) RemoveMarkerLayers(layers);
    });

    var btn = document.getElementById('ProjectToggleButton');
    if (btn) {
        btn.classList.toggle('active', globallyOn);
        btn.classList.toggle('mode-disabled', !isApplicable);
        btn.disabled = !isApplicable;
        btn.title = !isApplicable
            ? 'Projects are only shown in the Future view'
            : (ProjectsHidden ? 'Show projects on the map' : 'Hide projects on the map');
        btn.setAttribute('aria-label', btn.title); btn.setAttribute('aria-checked', globallyOn);
    }

    SyncProjectsDock();
}

function SyncDestinationToggleUI() {
    RenderPlacesChips();
    var on = DestCategories().some(PlaceCategoryOn);
    [['DestsHiddenButton', !on], ['DestsShownButton', on]].forEach(function(b) { var el = document.getElementById(b[0]); if (el) { el.classList.toggle('active', b[1]); el.setAttribute('aria-pressed', b[1]); } });
}

function ToggleStationDots() {
    StationDotsHidden = !StationDotsHidden;
    SyncStationDotsToggleUI();
    RefreshStationDots();
}

function SyncStationDotsToggleUI() {
    var isOn = !StationDotsHidden;
    var btn = document.getElementById('StationDotsToggleButton');
    if (btn) { btn.classList.toggle('active', isOn); btn.title = isOn ? 'Hide stations' : 'Show stations'; }
}

function UpdateDestinationMarkersVisibility() {
    var isPresent = (CurrentMapMode === 'Present');
    ForEachDestinationMarker(function(cat, name, layers) {
        var dest = Destinations[cat][name];
        var exists = DestExists(dest, isPresent ? 'Present' : 'Fantasy');
        var modeVisible = DestExplore ? exists && DestExplore.has(cat + '' + name) : !DestinationsHidden && !HiddenDestCategories.has(cat) && exists;          // exploring: just the places the panel lists
        if (layers.on !== !!modeVisible) { layers.on = !!modeVisible; _placesVer++; }
    });

    ArrangePlaces(); ScheduleLineBadges();
}

function ShowDestBackdrop(show) {          // the map blurred behind a place's card, and the sidebar out of its way
    var backdrop = document.getElementById('DestPopupBackdrop'); if (backdrop) backdrop.classList.toggle('show', show);
    document.body.classList.toggle('place-open', show);
}

function ToggleDestPopupMinimize() {
    var overlay = document.getElementById('StationPopupOverlay');
    if (!overlay.classList.contains('DestPopupCentered')) return;
    var btn = document.getElementById('PopupMinimizeBtn');
    var minimized = overlay.classList.toggle('DestPopupMinimized');
    ShowDestBackdrop(!minimized);
    if (btn) { btn.innerHTML = Ico(minimized ? 'expand' : 'minus', 14); btn.title = minimized ? 'Expand' : 'Minimize'; }
}

var DEST_FOCUS_ZOOM = 16; // "zoomed all the way in" level used when a destination is opened from a menu

// Flies so latlng lands in the middle of the map area not covered by the sidebar or panel
function FlyToVisibleCenter(latlng, zoom) {
    var map = LMap;
    var w = map.getSize().x;
    var left = 0, right = 0;
    var sidebar = document.getElementById('Sidebar');
    if (sidebar && !sidebar.classList.contains('collapsed') && w > 768) {
        var r = sidebar.getBoundingClientRect();
        if (r.right > 0 && r.left < w / 2) left = r.right;
    }

    var popup = document.getElementById('StationPopupOverlay');
    if (popup && w > 768 && !popup.classList.contains('DestPopupCentered')) right = 400 + 20;          // (a place's card is over the middle)
    var dx = (right - left) / 2, dy = SheetVisible() / 2;          // phones: the middle of the map above the sheet
    var target = map.unproject(map.project(latlng, zoom).add([dx, dy]), zoom);
    map.flyTo(target, zoom, {animate: true, duration: 0.7});
}

// The stations around a place, nearest first: those within NEARBY_KM, and always the nearest one, however far
var NEARBY_KM = 50, NEARBY_MAX = 4;
function StationsNear(ll, keys) {
    var by = {};
    keys.forEach(function(k) {
        var S = Stations[k]; if (!S || !S.Location) return;
        var d = CalculateDistance(ll[0], ll[1], S.Location[0], S.Location[1]), base = StationGroupBase(k), G = by[base];
        if (!G) by[base] = {Base: base, Keys: [k], Km: d}; else { G.Keys.push(k); G.Km = Math.min(G.Km, d); }
    });
    var all = Object.values(by).sort(function(a, b) { return a.Km - b.Km; }), near = [];
    for (var i = 0; i < all.length && near.length < NEARBY_MAX && (all[i].Km <= NEARBY_KM || !near.length); i++) { all[i].Lines = LinesServing(all[i].Keys).filter(function(L) { return L.ModeName !== 'Peoplemover'; }); if (all[i].Lines.length) near.push(all[i]); }
    return near;          // (peoplemovers do not count, nor stations only they call at: often an airport's own, joined to nothing else)
}

function DistanceText(m) { var v = m / 1000; return (v < 0.1 ? 'under 0.1' : v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US')) + ' km'; }          // short and rough, as the crow flies
function NearbyStationsHtml(dest, near) {
    var far = function(km) { return DistanceText(km * 1000).replace(' ', '&nbsp;'); };
    var none = '<div class="NoStations"><i>' + Ico('station', 24) + '</i><div><b>No direct rail connection</b><span>' + (near.length ? 'Nearest station: ' + far(near[0].Km) + ' away' : 'There are no stations on this map') + '</span></div></div>';
    near = near.filter(function(G) { return Math.round(G.Km) <= NEARBY_KM; }); if (!near.length) return none;          // too far to be of use: only how far
    return none + '<h3 class="NearbyTitle">Nearby stations</h3><div class="NearbyList">' + near.map(function(G) {
        return '<button class="NearbyStation" onclick="SelectStationFromDestPopup(' + EscapeHtml(OmniJs(MainStop(G.Keys))) + ', true)"><span><b>' + EscapeHtml(StationGroupLabel(G.Base)) + AirportMark(G.Keys) + '</b><em>' + DistanceText(G.Km * 1000) + '</em></span><div>' + LineRows(G.Lines) + '</div></button>';
    }).join('') + '</div>';
}

function ShowDestinationPopup(cat, name, zoomIn) {
    var dest = Destinations[cat] && Destinations[cat][name];
    if (!dest) return;
    SetSheet('peek');
    HideZoomToStationButton();

    if (SelectedDestination) SetDestinationSelected(SelectedDestination.category, SelectedDestination.name, false);
    SelectedDestination = {category: cat, name: name};
    SetDestinationSelected(cat, name, true);

    document.getElementById('StationPopupOverlay').classList.add('DestPopupCentered');
    document.getElementById('StationPopupOverlay').classList.remove('DestPopupMinimized');
    ShowDestBackdrop(true);
    var minBtn = document.getElementById('PopupMinimizeBtn');
    if (minBtn) { minBtn.innerHTML = Ico('minus', 14); minBtn.title = 'Minimize'; }

    // Only move the map when opened from a menu, not when the marker itself was clicked
    if (zoomIn) FlyToVisibleCenter(dest.Location, DEST_FOCUS_ZOOM);
    HideProjectPanel();
    var focusTarget = SplashTargetForPoint(dest.Location);
    FocusSplashOnTarget(focusTarget);

    var visibleKeys = ComputeVisibleStationKeys();

    var explicitKeys = new Set();
    DestStationList(dest).forEach(function(k) {
        var GK = StationGroupMembers(k);
        (GK.length ? GK : [k]).forEach(function(gk) { explicitKeys.add(gk); });
    });

    var serving = Array.from(explicitKeys).filter(function(k) { return visibleKeys.has(k); });

    var ServingGroupsMap = {};
    serving.forEach(function(sk) {
        var Base = StationGroupBase(sk);
        if (!ServingGroupsMap[Base]) ServingGroupsMap[Base] = {Keys: [], Labels: []};
        ServingGroupsMap[Base].Keys.push(sk);
        var sd = Stations[sk] || AllNodes[sk];
        var lbl = CleanStationName((sd && sd.Label) || Base);
        if (!ServingGroupsMap[Base].Labels.includes(lbl)) ServingGroupsMap[Base].Labels.push(lbl);
    });

    var ServingGroups = Object.values(ServingGroupsMap).map(function(G) {
        return {
            Label: G.Labels.reduce(function(Best, L) { return L.length > Best.length ? L : Best; }),
            Keys: G.Keys,
            Lines: LinesServing(G.Keys),
        };
    });

    var cfg = GetDestCategoryConfig(cat);

    document.getElementById('PopupStationName').innerText = name;
    document.getElementById('PopupStationType').innerText = '';
    document.getElementById('PopupStationMap').innerHTML = '';
    document.getElementById('StationPopupOverlay').classList.remove('StationMode');

    var imgContainer = document.getElementById('DestPopupImageContainer');
    if (!imgContainer) {
        imgContainer = document.createElement('div');
        imgContainer.id = 'DestPopupImageContainer';
        var popupHeader = document.querySelector('.PopupHeader');
        if (popupHeader) popupHeader.insertAdjacentElement('afterend', imgContainer);
    }

    var imgFile = DestImageFile(dest);
    if (imgFile) {
        var imgSource = DestImageSource(dest), imgLink = DestImageLink(dest);
        var imgAttrs = ImageAttrs(DEST_IMAGE_BASE, imgFile);
        var img = '<img src="' + imgAttrs.src + '" ' + imgAttrs.extra + ' class="DestPopupImage" alt="' + EscapeHtml(name) + '">';
        var open = imgLink ? '<a class="DestPopupImageLink" href="' + EscapeHtml(imgLink) + '" target="_blank" rel="noopener" title="Open where this picture comes from">' : '';
        imgContainer.innerHTML = (imgLink ? open + img + '</a>' : img) +
            (imgSource ? (imgLink ? open.replace('DestPopupImageLink', 'DestPopupSource') + EscapeHtml(imgSource) + '</a>' : '<div class="DestPopupSource">' + EscapeHtml(imgSource) + '</div>') : '');
        imgContainer.style.display = 'block';
        var pic = imgContainer.querySelector('.DestPopupImage'), gone = function() {          // a picture that will not load leaves no hole: the card goes on without one
            if (pic.style.display !== 'none' || !pic.isConnected || !imgContainer.contains(pic)) return;
            imgContainer.style.display = 'none'; document.getElementById('StationPopupOverlay').classList.add('NoPhoto');
        };
        pic.addEventListener('error', gone); if (pic.style.display === 'none') imgFile = null, imgContainer.style.display = 'none';
    } else {
        imgContainer.innerHTML = '';
        imgContainer.style.display = 'none';
    }
    document.getElementById('StationPopupOverlay').classList.toggle('NoPhoto', !imgFile);

    var near = ServingGroups.length ? [] : StationsNear(dest.Location, visibleKeys);          // no station of its own: what there is around it
    ClearStationMarkers();
    serving.concat.apply(serving, near.map(function(G) { return G.Keys; })).forEach(function(sk) {
        var sd = AllNodes[sk];
        if (!sd || !sd.Location) return;
        var servingLines = LinesServing([sk]);
        var color = servingLines.length ? servingLines[0].Color : '#94a3b8';
        var radius = BaseDotRadius(sd);
        MakeStationMarker(sk, sd.Location, radius, color, sd.Label);
    });

    var html = '';
    if (!ServingGroups.length) {
        html = NearbyStationsHtml(dest, near);
    } else {
        html = '<h3 class="ServingTitle">Rail Connections</h3><div class="StationGrid">';
        ServingGroups.forEach(function(G, idx) {
            var bodyId = 'PopupStationBody_' + idx;
            html += `<div class="PopupStationCard" onclick="SelectStationFromDestPopup(${EscapeHtml(OmniJs(G.Keys[0]))})">
                <div class="PopupStationHeader">
                    <span class="PopupStationHeaderName">${EscapeHtml(G.Label)}${AirportMark(G.Keys)}</span>
                    <button class="PopupStationToggle" onclick="event.stopPropagation(); TogglePopupStationBody('${bodyId}', this)" title="Expand or collapse" aria-label="Expand or collapse">${Ico('down', 12)}</button>
                </div>
                <div class="PopupStationBody" id="${bodyId}">${LineRows(G.Lines, true)}</div></div>`;
        });
        html += '</div>';
    }

    document.getElementById('PopupContent').innerHTML = html;
    ShowPlacePanel(true);
    CurrentStationPopup = '__destination__';
}

function TogglePopupStationBody(id, btn) {
    var body = document.getElementById(id);
    if (!body) return;
    var collapsed = body.classList.toggle('collapsed');
    if (btn) btn.classList.toggle('collapsed', collapsed);
}

function SelectStationFromDestPopup(sk, go) {          // go: move the map to it (it may be miles from the place)
    if (SelectedDestination) { SetDestinationSelected(SelectedDestination.category, SelectedDestination.name, false); SelectedDestination = null; }
    document.getElementById('StationPopupOverlay').classList.remove('DestPopupCentered');
    document.getElementById('StationPopupOverlay').classList.remove('DestPopupMinimized');
    ShowDestBackdrop(false);
    CurrentStationPopup = null;
    ShowStationPopup(sk, true);
    if (go) CenterOnStation(sk);
}

function CloseDestinationPopup() {
    ReleaseSplashStationFocus();
    if (SelectedDestination) { SetDestinationSelected(SelectedDestination.category, SelectedDestination.name, false); SelectedDestination = null; }
    ClearStationMarkers();
    var imgContainer = document.getElementById('DestPopupImageContainer');
    if (imgContainer) { imgContainer.innerHTML = ''; imgContainer.style.display = 'none'; }
    document.getElementById('StationPopupOverlay').classList.remove('DestPopupCentered');
    document.getElementById('StationPopupOverlay').classList.remove('DestPopupMinimized');
    ShowPlacePanel(false);
    ShowDestBackdrop(false);
    CurrentStationPopup = null;
    RefreshStationDots();
}

// A browse window (#<name>Modal) and its backdrop (#<name>Backdrop)
function SetModalOpen(name, open) {
    ['Backdrop', 'Modal'].forEach(function(part) { var el = document.getElementById(name + part); if (el) el.classList.toggle('show', open); });
}

function IsModalOpen(name) {
    var m = document.getElementById(name + 'Modal');
    return !!m && m.classList.contains('show');
}

// The Present Day / Future Vision switch of a browse window; fn is the global handler to call
function ModeToggleHtml(fn) {
    return [['Present', 'Present Day'], ['Fantasy', 'Future Vision']].map(function(m) {
        return '<button class="ModeToggleBtn' + (CurrentMapMode === m[0] ? ' active' : '') + '" onclick="' + fn + '(\'' + m[0] + '\')">' + m[1] + '</button>';
    }).join('');
}

function InitDestBrowseModal() {
    var filterInput = document.getElementById('DestBrowseFilterInput');
    if (filterInput) filterInput.addEventListener('input', function() { RenderDestBrowseModal(DestBrowseActiveCat); });
}

function RenderDestModeToggle() {
    var el = document.getElementById('DestModeToggle');
    if (!el) return;
    el.innerHTML = ModeToggleHtml('SetDestBrowseMode');
}

function SetDestBrowseMode(mode) {
    if (CurrentMapMode !== mode) SwitchMapMode(mode);
    RenderDestModeToggle();
    RenderDestBrowseModal(DestBrowseActiveCat);
}

var DestBrowseActiveCat = 'All';

function OpenDestBrowseModal(category) {
    var modal = document.getElementById('DestBrowseModal');
    var filterInput = document.getElementById('DestBrowseFilterInput');
    TripBrowseFor = null;
    if (modal) modal.classList.remove('minimized', 'for-trip');
    SyncDestBrowseMinBtn(false); DockDestExplore(false);
    SetModalOpen('DestBrowse', true);
    if (filterInput) { filterInput.value = ''; setTimeout(function() { filterInput.focus(); }, 50); }
    RenderDestModeToggle();
    // Opened from a category chip the window shows just that category
    var single = !!(category && Destinations[category]);
    if (modal) modal.classList.toggle('single-category', single);
    var title = document.getElementById('DestBrowseTitle');
    var icon = document.getElementById('DestBrowseTitleIcon');
    if (single) {
        var cfg = OmniPlaceCategory(category);
        var full = PlaceCategoryConfig(category);
        if (title) title.textContent = category;
        if (icon) { icon.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15">' + (full ? full.icon : '') + '</svg>'; icon.style.background = cfg.bg; icon.classList.add('category'); }
    } else {
        if (title) title.textContent = 'Points of Interest';
        if (icon) { icon.style.background = ''; icon.classList.remove('category'); }
    }

    RenderDestBrowseModal(single ? category : 'All');
}

function CloseDestBrowseModal() {
    SetModalOpen('DestBrowse', false); TripBrowseFor = null;
    var m = document.getElementById('DestBrowseModal'); if (m) m.classList.remove('minimized');
    SyncDestBrowseMinBtn(false); DockDestExplore(false);
    if (DestExplore || DestExploreWasHidden !== null) {
        DestExplore = null;
        if (DestExploreWasHidden !== null) { DestinationsHidden = DestExploreWasHidden; DestExploreWasHidden = null; SyncDestinationToggleUI(); }
        UpdateDestinationMarkersVisibility();
    }
}

// Explore on the map: the window shrinks to a panel beside the map, which then shows exactly the places the panel lists
var DestExplore = null;              // 'categoryname' of every listed place while minimized; null otherwise
var DestExploreWasHidden = null;     // whether places were hidden before exploring, given back on close
var DestExploreFitTimer = null;
var DestExploreSidebar = false;        // the sidebar was folded away to make room for the panel, and comes back after
function DestBrowseMinimized() { var m = document.getElementById('DestBrowseModal'); return !!m && m.classList.contains('minimized'); }

function SyncDestBrowseMinBtn(min) {
    var btn = document.getElementById('DestBrowseMinBtn');
    if (btn) { btn.innerHTML = Ico(min ? 'expand' : 'minus', 14); btn.title = min ? 'Back to the full window' : 'Minimize: see these places on the map'; btn.setAttribute('aria-label', min ? 'Expand' : 'Minimize'); }
}

function SetDestBrowseMinimized(min) {
    var m = document.getElementById('DestBrowseModal'), bd = document.getElementById('DestBrowseBackdrop');
    if (!m || !m.classList.contains('show')) return;
    m.classList.toggle('minimized', min);
    if (bd) bd.classList.toggle('show', !min);
    SyncDestBrowseMinBtn(min);
    DockDestExplore(min);
    if (min && DestExploreWasHidden === null) { DestExploreWasHidden = DestinationsHidden; DestinationsHidden = false; SyncDestinationToggleUI(); }
    RenderDestBrowseModal(DestBrowseActiveCat);
}

// On a computer the panel takes the sidebar's place (a place's own popup opens on the right); on a phone it is a sheet at the bottom
function DockDestExplore(min) {
    if (IsPhone()) return;
    var S = document.getElementById('Sidebar');
    if (min && S && !S.classList.contains('collapsed')) { ToggleSidebar(); DestExploreSidebar = true; }
    else if (!min && DestExploreSidebar) { DestExploreSidebar = false; if (S && S.classList.contains('collapsed')) ToggleSidebar(); }
}

// The map frames every listed place, clear of the panel
function FitDestExplore() {
    if (!DestExplore || !DestExplore.size || !LMap) return;
    var pts = [];
    DestExplore.forEach(function(k) { var i = k.indexOf(''), d = Destinations[k.slice(0, i)] && Destinations[k.slice(0, i)][k.slice(i + 1)]; if (d && d.Location) pts.push(d.Location); });
    if (!pts.length) return;
    var pad = LineFitPadding(), m = document.getElementById('DestBrowseModal');
    if (!IsPhone() && m) { pad.paddingTopLeft = [m.offsetLeft + m.offsetWidth + 40, 60]; pad.paddingBottomRight = [60, 100]; }
    else if (m) pad.paddingBottomRight = [pad.paddingBottomRight[0], m.offsetHeight + 40];
    LMap.flyToBounds(L.latLngBounds(pts), Object.assign(pad, {maxZoom: 14, duration: 0.6}));
}

function RenderDestBrowseModal(activeCat) {
    DestBrowseActiveCat = activeCat;
    var tabsEl = document.getElementById('DestBrowseTabs');
    var gridEl = document.getElementById('DestBrowseGrid');
    if (!tabsEl || !gridEl) return;

    var filterInput = document.getElementById('DestBrowseFilterInput');
    var query = filterInput ? OmniNorm(filterInput.value.trim()) : '';
    var isPresent = (CurrentMapMode === 'Present');
    var cats = Object.keys(Destinations).sort();
    var visibleKeys = ComputeVisibleStationKeys();

    var tabsHtml = '<button class="DestBrowseTab' + (activeCat === 'All' ? ' active' : '') + '" onclick="RenderDestBrowseModal(\'All\')">All</button>';
    cats.forEach(function(cat) {
        var cfg = GetDestCategoryConfig(cat);
        var isActive = (activeCat === cat);
        var activeStyle = isActive ? (' style="background:' + cfg.bg + ';border-color:' + cfg.bg + ';box-shadow:0 3px 10px ' + cfg.bg + '55;"') : '';
        tabsHtml += '<button class="DestBrowseTab' + (isActive ? ' active' : '') + '"' + activeStyle + ' onclick="RenderDestBrowseModal(' + EscapeHtml(OmniJs(cat)) + ')">' +
            '<span class="DestBrowseTabIcon"' + (isActive ? '' : ' style="background:' + cfg.bg + '"') + '><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">' + cfg.icon + '</svg></span>' + EscapeHtml(cat) + '</button>';
    });

    tabsEl.innerHTML = tabsHtml;

    var gridHtml = '', listed = [];
    cats.forEach(function(cat) {
        if (activeCat !== 'All' && activeCat !== cat) return;
        var cfg = GetDestCategoryConfig(cat);
        var names = Object.keys(Destinations[cat]).filter(function(name) {
            if (!DestExists(Destinations[cat][name], isPresent ? 'Present' : 'Fantasy')) return false;
            if (query && OmniNorm(name).indexOf(query) === -1) return false;
            return true;
        }).sort();

        if (!names.length) return;

        gridHtml += '<div class="DestBrowseCategoryLabel"><span class="DestBrowseCategoryDot" style="background:' + cfg.bg + '"></span>' +
            EscapeHtml(cat) + '<span class="DestBrowseCategoryCount">' + names.length + '</span></div>';
        gridHtml += '<div class="DestBrowseCards">';
        names.forEach(function(name) {
            var dest = Destinations[cat][name];
            listed.push(cat + '' + name);
            var connected = DestHasVisibleService(dest, visibleKeys);
            var imgFile = DestImageFile(dest);
            var hasImage = !!imgFile;
            var imgTag = hasImage
                ? (function() { var s = SmallPhoto(imgFile, 500), a = s && s.full ? {src: EscapeHtml(s.src), extra: 'data-full="' + EscapeHtml(s.full) + '" referrerpolicy="no-referrer" onerror="PlacePhotoFailed(this)"'} : ImageAttrs(DEST_IMAGE_BASE, imgFile); return '<img class="DestBrowseCardImage" src="' + a.src + '" ' + a.extra + ' alt="" loading="lazy" decoding="async">'; })()
                : '';
            var cardClass = 'DestBrowseCard' + (hasImage ? ' has-image' : '');
            var rail = connected ? ['yes', 'Reachable by rail', '<path d="M5 12.5l4.5 4.5L19 7.5"/>'] : ['no', 'No rail connection', '<path d="M7 7l10 10M17 7 7 17"/>'];          // a green tick or a red cross: whether rail reaches it on this map
            gridHtml += '<div class="' + cardClass + '" onclick="CommitBrowseSelection(' + EscapeHtml(OmniJs(cat)) + ',' + EscapeHtml(OmniJs(name)) + ')">' +
                imgTag +
                '<div class="DestBrowseCardIcon DestRail ' + rail[0] + '" title="' + rail[1] + '" aria-label="' + rail[1] + '"><svg viewBox="0 0 24 24" width="58%" height="58%" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">' + rail[2] + '</svg></div>' +
                '<div class="DestBrowseCardCaption"><span class="DestBrowseCardName">' + EscapeHtml(name) + '</span></div></div>';
        });

        gridHtml += '</div>';
    });

    gridEl.innerHTML = gridHtml || '<div class="DestBrowseEmpty">No destinations found.</div>';
    if (DestBrowseMinimized()) {
        DestExplore = new Set(listed); UpdateDestinationMarkersVisibility();
        clearTimeout(DestExploreFitTimer); DestExploreFitTimer = setTimeout(FitDestExplore, 350);          // after typing settles
    } else if (DestExplore) { DestExplore = null; UpdateDestinationMarkersVisibility(); }
}

function CommitBrowseSelection(cat, name) {
    if (TripBrowseFor !== null) { var i = TripBrowseFor; CloseDestBrowseModal(); SetTripEnd(i, TripPlace(cat, name)); return; }          // picked for the trip planner
    if (!DestBrowseMinimized()) { SetDestBrowseMinimized(true); clearTimeout(DestExploreFitTimer); }          // the list stays beside the map, to carry on exploring
    ShowDestinationPopup(cat, name, true);
}

function InitProjectBrowseModal() {
    var filterInput = document.getElementById('ProjectBrowseFilterInput');
    if (filterInput) filterInput.addEventListener('input', function() { RenderProjectBrowseModal(filterInput.value); });
}

function CloseProjectBrowseModal() {
    SetModalOpen('ProjectBrowse', false);
}

function RenderProjectBrowseModal(filterQuery) {
    var gridEl = document.getElementById('ProjectBrowseGrid');
    if (!gridEl) return;

    var query = (filterQuery || '').trim().toLowerCase();
    var names = Object.keys(InfoPoints).filter(function(name) {
        return !query || name.toLowerCase().indexOf(query) !== -1;
    }).sort();

    if (!names.length) { gridEl.innerHTML = '<div class="DestBrowseEmpty">No projects found.</div>'; return; }

    var html = '<div class="DestBrowseCards">';
    names.forEach(function(name) {
        var info = InfoPoints[name];
        var hasImage = !!info.Image;
        var imgTag = hasImage
            ? (function() { var a = ImageAttrs(PROJECT_IMAGE_BASE, info.Image); return '<img class="DestBrowseCardImage" src="' + a.src + '" ' + a.extra + ' alt="" loading="lazy" decoding="async">'; })()
            : '';
        html += '<div class="DestBrowseCard' + (hasImage ? ' has-image' : '') + '" onclick="CommitProjectBrowseSelection(' + EscapeHtml(OmniJs(name)) + ')">' +
            imgTag +
            '<div class="DestBrowseCardIcon" style="background:#3b82f6"><svg viewBox="0 0 18 18" width="55%" height="55%" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 15.5S3.8 10.6 3.8 6.9a5.2 5.2 0 0 1 10.4 0C14.2 10.6 9 15.5 9 15.5Z"/><circle cx="9" cy="6.9" r="1.7"/></svg></div>' +
            '<div class="DestBrowseCardCaption"><span class="DestBrowseCardName">' + EscapeHtml(name) + '</span></div>' +
            '</div>';
    });

    html += '</div>';
    gridEl.innerHTML = html;
}

function CommitProjectBrowseSelection(name) {
    CloseProjectBrowseModal();
    if (ProjectsHidden) ToggleAllProjects();
    ShowInfoPopup(name, true);
}

// Station keys served by a visible line in the current view, cached per registry and mode switches
var _visibleKeys = null, _visibleKeysRegistry = null, _visibleKeysSig = null;
function ComputeVisibleStationKeys() {
    var sig = LinesOffKey() + TravelHide;
    if (_visibleKeysRegistry === Registry && _visibleKeysSig === sig) return _visibleKeys;
    _visibleKeys = new Set(); _visibleKeysRegistry = Registry; _visibleKeysSig = sig;
    Registry.forEach(function(L) { if (!TravelHide && !LineSwitchedOff(L)) L.AllLineStations.forEach(function(k) { _visibleKeys.add(k); }); });
    return _visibleKeys;
}

function DestHasVisibleService(dest, visibleKeys) {
    var explicitKeys = new Set();
    DestStationList(dest).forEach(function(k) {
        var GK = StationGroupMembers(k);
        (GK.length ? GK : [k]).forEach(function(gk) { explicitKeys.add(gk); });
    });

    return Array.from(explicitKeys).some(function(k) { return visibleKeys.has(k); });
}

function BuildAllStationGroups(filterQuery) {
    // Station groups with the lines serving them, from the cached station -> lines index
    var linesByStation = GetLinesByStation();
    var lineById = {};
    Registry.forEach(function(L) { lineById[L.Id] = L; });

    var Groups = {};
    Object.keys(StationSearchIndex).forEach(function(Key) {
        var served = linesByStation[Key];
        if (!served) return;
        var Base = StationGroupBase(Key);
        if (!Groups[Base]) Groups[Base] = {Base: Base, Keys: [], Labels: [], LineIds: new Set(), Region: null};
        Groups[Base].Keys.push(Key);
        var memberRegion = StationSearchIndex[Key].Region;
        if (!Groups[Base].Region && memberRegion && memberRegion.length) Groups[Base].Region = memberRegion;
        var memberLabel = CleanStationName(StationSearchIndex[Key].Label || Key);
        if (!Groups[Base].Labels.includes(memberLabel)) Groups[Base].Labels.push(memberLabel);
        served.lines.forEach(function(id) { Groups[Base].LineIds.add(id); });
    });

    var qn = filterQuery ? NormalizeSearchText(filterQuery) : '';

    return Object.values(Groups)
        .map(function(G) {
            G.Label = StationGroupLabel(G.Base); G.Labels.push(G.Label);
            return G;
        })
        .filter(function(G) { return !qn || G.Labels.some(function(l) { return NormalizeSearchText(l).includes(qn); }); })          // by any of its platform groups' names too
        .map(function(G) {
            // Only lines of switched-on modes; stations served only by hidden modes drop out
            var lines = Array.from(G.LineIds).map(function(id) { return lineById[id]; })
                .filter(function(L) { return L && !LineSwitchedOff(L); });
            return {Label: G.Label, Key: MainStop(G.Keys), Lines: lines, Region: G.Region};
        })
        .filter(function(G) { return G.Lines.length > 0; })
        .sort(function(a, b) { return a.Label.localeCompare(b.Label); });
}

function InitStationBrowseModal() {
    var filterInput = document.getElementById('StationBrowseFilterInput');
    if (filterInput) {
        var debouncedRender = Debounce(function() { RenderStationBrowseModal(filterInput.value); }, 80);
        filterInput.addEventListener('input', debouncedRender);
    }
}

function OpenStationBrowseModal() {
    var filterInput = document.getElementById('StationBrowseFilterInput');
    SetModalOpen('StationBrowse', true);
    if (filterInput) { filterInput.value = ''; setTimeout(function() { filterInput.focus(); }, 50); }
    RenderStationBrowseModal('');
}

function CloseStationBrowseModal() {
    SetModalOpen('StationBrowse', false);
    clearTimeout(_stationFill); _stationFill = setTimeout(function() { if (!IsModalOpen('StationBrowse')) document.getElementById('StationBrowseList').innerHTML = ''; }, 400);          // its rows are made anew each time it opens: not kept meanwhile
}

// A country's flag, which hides itself if missing
function FlagImg(country, cls) {
    return '<img class="' + cls + '" src="' + FLAG_ICON_BASE + '/' + encodeURIComponent(country) + '.webp"' +
        ' alt="" title="' + EscapeHtml(country) + '" loading="lazy" onerror="this.style.display=\'none\'">';
}

// Region [city, subdivision, country] as text plus a flag that hides itself if missing
function StationRegionHtml(region) {
    if (!region || !region.length) return '';
    var place = [region[0], region[1]].filter(Boolean).join(', ');
    var country = region[2];
    var img = '';
    if (country) {
        img = FlagImg(country, 'StationBrowseFlag');
    }

    // The flag slot is always emitted so the place text stays aligned
    return '<span class="StationBrowseFlagSlot">' + img + '</span>' +
        (place ? '<span class="StationBrowseAreaText" title="' + EscapeHtml(place) + '">' + EscapeHtml(place) + '</span>' : '');
}

var STATION_BROWSE_PILLS = 5;   // line pills per row before "+N"
var StationBrowseSort = 'name'; // 'name' (A-Z) or 'city' (busiest city first)

function RenderStationBrowseModeToggle() {
    var el = document.getElementById('StationBrowseModeToggle');
    if (!el) return;
    el.innerHTML = ModeToggleHtml('SetStationBrowseView');
}

// The station window's Present / Future switch changes the whole map
function SetStationBrowseView(mode) {
    if (CurrentMapMode !== mode) SwitchMapMode(mode);
    RenderStationBrowseModeToggle();
}

// Collapsed letter / city groups, remembered per sort; cities start collapsed, so theirs keeps the opened ones
var CitiesOpen = new Set();
var StationBrowseCollapsed = { name: new Set(), city: { has: function(k) { return !CitiesOpen.has(k); }, add: function(k) { CitiesOpen.delete(k); }, delete: function(k) { CitiesOpen.add(k); } } };
function StationFilterOn() { return !!(document.getElementById('StationBrowseFilterInput') || {}).value; }

function ToggleStationGroup(details) {
    var key = details.getAttribute('data-group');
    var set = StationBrowseCollapsed[StationBrowseSort];
    // 'toggle' fires after the change: open means it was just expanded (a search opens every group it finds, which is not remembered)
    if (!StationFilterOn()) { if (details.open) set.delete(key); else set.add(key); }
    SyncCollapseAllLabel('StationBrowseList', 'StationCollapseAll');
}

function SetStationBrowseSort(sort) {
    StationBrowseSort = sort;
    document.querySelectorAll('.StationSortSwitch button').forEach(function(btn) {
        btn.classList.toggle('active', btn.getAttribute('data-sort') === sort);
    });

    var list = document.getElementById('StationBrowseList');
    if (list) list.scrollTop = 0;
    var input = document.getElementById('StationBrowseFilterInput');
    RenderStationBrowseModal(input ? input.value : '');
}

// The window's mode chips use the same DisabledModes as the sidebar
function RenderStationModeChips() { RenderModeChips('StationModeChips'); }

function RenderModeChips(hostId) {
    var host = document.getElementById(hostId);
    if (!host) return;
    var present = {};
    Registry.forEach(function(L) { present[L.ModeId] = (present[L.ModeId] || 0) + 1; });
    host.innerHTML = Object.keys(Modes).filter(function(m) { return present[m]; }).map(function(m) {
        var on = !DisabledModes.has(m);
        return '<button class="StationModeChip' + (on ? ' on' : '') + '" style="--mode:' + Modes[m].Color + '" ' +
            'onclick="ToggleMode(' + EscapeHtml(OmniJs(m)) + ')" aria-pressed="' + on + '" title="' + (on ? 'Hide ' : 'Show ') + EscapeHtml(Modes[m].Name) + '">' +
            '<span class="StationModeDot"></span>' + EscapeHtml(Modes[m].Name) + '</button>';
    }).join('');
}

// First letter for the A-Z headers, without accents ("É" files under E).
function StationLetter(label) {
    var c = String(label).normalize('NFD').replace(/[\u0300-\u036f]/g, '').charAt(0).toUpperCase();
    return /[A-Z]/.test(c) ? c : '#';
}

// A station's state / province drawn small with a dot where it is, from the splash globe's outlines
var SubThumbShapes = {};   // "code/index" -> {id, rot, box} once its path is in the sprite
function SubThumbShape(code, index) {
    var id = code + '/' + index;
    if (SubThumbShapes[id]) return SubThumbShapes[id];
    var sub = TERRITORIES[code] ? TerritorySub(code) : SplashData.Countries[code] && SplashData.Countries[code].Subs[index];
    if (!sub || !sub.D) return null;
    var d = sub.DFine || sub.D, rot = sub.Rot || 0, r = rot * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
    var turn = function(x, y) { return [x * cs - y * sn, x * sn + y * cs]; };
    var b = [Infinity, Infinity, -Infinity, -Infinity], x = 0, y = 0, cmd = 'M', nums = [];
    (d.match(/[MLlz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).forEach(function(t) {
        if (/[a-z]/i.test(t) && !/e/i.test(t)) { cmd = t; nums = []; return; }
        nums.push(+t);
        if (nums.length < 2) return;
        if (cmd === 'l') { x += nums[0]; y += nums[1]; } else { x = nums[0]; y = nums[1]; }
        nums = [];
        var p = turn(x, y);
        b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
    });
    if (!isFinite(b[0])) return null;
    var side = Math.max(b[2] - b[0], b[3] - b[1]), pad = side * 0.12, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, h = side / 2 + pad;
    var sprite = document.getElementById('SubThumbSprite');
    if (!sprite) {
        sprite = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        sprite.id = 'SubThumbSprite'; sprite.setAttribute('aria-hidden', 'true'); sprite.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
        sprite.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'defs')); document.body.appendChild(sprite);
    }
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.id = 'SubThumb-' + code + '-' + index; path.setAttribute('d', d); path.setAttribute('vector-effect', 'non-scaling-stroke'); if (rot) path.setAttribute('transform', 'rotate(' + rot + ')');
    sprite.firstChild.appendChild(path);
    return SubThumbShapes[id] = { href: '#' + path.id, turn: turn, side: side, box: [cx - h, cy - h, 2 * h, 2 * h].map(function(v) { return +v.toFixed(2); }).join(' ') };
}

// Territories that are not among the map's countries, each its own only subdivision: name, flag, and coastline as longitude, latitude (Natural Earth, 1:50m)
var TERRITORIES = {
    ABW: {Name: 'Aruba', Flag: '<path fill="#418fde" d="M0 0h27v18H0z"/><path fill="#fbd116" d="M0 12h27v1H0zM0 14h27v1H0z"/><path fill="#ef3340" stroke="#fff" stroke-width=".4" d="M5 1.6l.75 2.65L8.4 5l-2.65.75L5 8.4l-.75-2.65L1.6 5l2.65-.75z"/>',
        Coast: [-69.973, 12.568, -70.035, 12.614, -70.051, 12.597, -70.066, 12.547, -70.004, 12.5, -69.942, 12.439, -69.896, 12.423, -69.899, 12.452, -69.912, 12.48]},
    CUW: {Name: 'Curaçao', Flag: '<path fill="#002b7f" d="M0 0h27v18H0z"/><path fill="#f9e814" d="M0 11.25h27v2.25H0z"/><path fill="#fff" d="M3 1.6l.35 1.05h1.1l-.9.65.35 1.05-.9-.65-.9.65.35-1.05-.9-.65h1.1zM6 3.4l.5 1.5h1.55l-1.25.9.48 1.5L6 6.4l-1.28.9.48-1.5-1.25-.9H5.5z"/>',
        Coast: [-68.827, 12.159, -69.013, 12.231, -69.077, 12.342, -69.118, 12.373, -69.159, 12.38, -69.154, 12.298, -68.995, 12.142, -68.803, 12.045, -68.751, 12.06]},
};
function TerritoryXY(code, ll) { var lat = TERRITORIES[code].Coast[1]; return [+(ll[1] * 1000 * Math.cos(lat * Math.PI / 180)).toFixed(2), +(-ll[0] * 1000).toFixed(2)]; }
function TerritorySub(code) {          // as a subdivision of the globe's outlines
    var T = TERRITORIES[code], c = T.Coast, p = []; if (T.D) return T;
    for (var i = 0; i < c.length; i += 2) p.push(TerritoryXY(code, [c[i + 1], c[i]]).join(' '));
    T.D = 'M' + p.join('L') + 'z'; return T;
}
function TerritoryAt(ll) {          // in one, or just off its coast
    return Object.keys(TERRITORIES).find(function(k) { var c = TERRITORIES[k].Coast, x = c.filter(function(v, i) { return !(i % 2); }), y = c.filter(function(v, i) { return i % 2; }), m = 0.03; return ll[1] > Math.min.apply(null, x) - m && ll[1] < Math.max.apply(null, x) + m && ll[0] > Math.min.apply(null, y) - m && ll[0] < Math.max.apply(null, y) + m; });
}

// The state or province a place is in, from the outlines themselves ([country code, which of its subdivisions], or null): the one it lies inside, else the nearest (an airport built out into the water), if near at all: SUB_NEAR, in Earth radii about
var SUB_NEAR = 0.006, _subAt = new Map(), _subPaths = {};
function SubAt(ll) {
    var id = ll && ll.join(); if (!SplashData || !ll) return null; if (_subAt.has(id)) return _subAt.get(id);
    var ctx = SubAt.ctx || (SubAt.ctx = document.createElement('canvas').getContext('2d')), best = null, near = SUB_NEAR, tries = [];
    Object.keys(SplashData.Countries).some(function(code) {
        var C = SplashData.Countries[code], q = C.Subs && C.Subs.length && ProjectToCountryView(code, ll); if (!q) return false;
        return C.Subs.some(function(s, i) {
            if (!s.D) return false;
            var k = code + '/' + i, o = _subPaths[k]; if (!o) { o = _subPaths[k] = {pts: PathPoints(s.DFine || s.D), box: [Infinity, Infinity, -Infinity, -Infinity], fine: s.DFine ? 3 : 1}; o.pts.forEach(function(p) { o.box = [Math.min(o.box[0], p[0]), Math.min(o.box[1], p[1]), Math.max(o.box[2], p[0]), Math.max(o.box[3], p[1])]; }); }          // fine: just outside a finely drawn outline is really outside, while a coarse one may be that far off
            var far = SUB_NEAR * C.Fit[2]; if (q[0] < o.box[0] - far || q[0] > o.box[2] + far || q[1] < o.box[1] - far || q[1] > o.box[3] + far) return false;
            if (ctx.isPointInPath(o.path || (o.path = new Path2D(s.DFine || s.D)), q[0], q[1])) { best = [code, i]; return true; }
            tries.push({pts: o.pts, q: q, k: C.Fit[2] / o.fine, hit: [code, i]}); return false;
        });
    });
    if (!best) tries.forEach(function(t) {
        var pts = t.pts;
        for (var j = 0; j + 1 < pts.length; j++) {
            var p = pts[j], r = pts[j + 1]; if (r.from) continue;          // (the next island)
            var dx = r[0] - p[0], dy = r[1] - p[1], L2 = dx * dx + dy * dy, u = L2 ? Math.max(0, Math.min(1, ((t.q[0] - p[0]) * dx + (t.q[1] - p[1]) * dy) / L2)) : 0, d = Math.hypot(p[0] + dx * u - t.q[0], p[1] + dy * u - t.q[1]) / t.k;
            if (d < near) { near = d; best = t.hit; }
        }
    });
    if (!best) { var T = TerritoryAt(ll); if (T) best = [T, 0]; }
    _subAt.set(id, best); return best;
}
function PathPoints(d) {          // the corners of an outline
    var out = [], x = 0, y = 0, cmd = 'M', nums = [];
    (d.match(/[MLlz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).forEach(function(t) {
        if (/[a-z]/i.test(t) && !/e/i.test(t)) { cmd = t; nums = []; return; }
        nums.push(+t); if (nums.length < 2) return;
        if (cmd === 'l') { x += nums[0]; y += nums[1]; } else { x = nums[0]; y = nums[1]; }
        nums = []; var p = [x, y]; p.from = cmd === 'M'; out.push(p); if (cmd === 'M') cmd = 'L';
    });
    return out;
}

function SubThumbHtml(entry) {
    var region = entry && entry.Region, index = SplashData && SplashData.RegionIndex;
    var hit = region && region.length > 2 && index && index[region[2]] && index[region[2]][NormalizeRegionName(region[1])] || (entry && !region && SubAt(entry.Location));          // (a place without a region: by where it is)
    var shape = hit && SubThumbShape(hit[0], hit[1]);
    if (!shape) return '<span class="SubThumb"></span>';
    var at = entry.Location, q = at && (at[0] || at[1]) && (TERRITORIES[hit[0]] ? TerritoryXY(hit[0], at) : ProjectToCountryView(hit[0], at)), dot = '';
    if (q) { var p = shape.turn(q[0], q[1]); dot = '<circle class="SubThumbDot" cx="' + p[0].toFixed(2) + '" cy="' + p[1].toFixed(2) + '" r="' + (shape.side * 0.09).toFixed(2) + '"></circle>'; }
    return '<svg class="SubThumb" viewBox="' + shape.box + '" aria-hidden="true"><use href="' + shape.href + '"></use>' + dot + '</svg>';
}

// A station's lines as tags, max at most: intercity and high-speed trains are one tag per operator (in high-speed's colour if it runs any here), the rest a tag each
function LineTag(L) { return (Modes[L.ModeId] || {}).Badge === 'Operator' ? '<i class="LineTag bar" style="background:' + L.Color + '"></i>' : '<i class="LineTag" style="background:' + L.Color + ';color:' + BadgeInk(L.Color) + '">' + EscapeHtml(BadgeText(L)) + '</i>'; }          // a line's tag as on the map; intercity and high-speed lines, tagged by operator there, just their colour
function LinePills(lines, max) {
    var order = Object.keys(ModesOrder || {}), roads = {}, tags = [];
    lines.forEach(function(L) {
        var md = Modes[L.ModeId] || {}, rank = order.indexOf(String(L.ModeId)), t = md.Badge === 'Operator' && roads[L.Operator];
        if (md.Badge !== 'Operator') { tags.push({text: BadgeText(L), color: L.Color, names: [L.Name]}); return; }
        if (!t) tags.push(t = roads[L.Operator] = {text: L.Operator, color: md.Color || L.Color, rank: rank, names: []});
        if (rank < t.rank) { t.rank = rank; t.color = md.Color || L.Color; }
        t.names.push(L.Name);
    });
    var rest = tags.slice(max);
    return tags.slice(0, max).map(function(t) { return '<span class="StationSearchPill" style="background:' + t.color + ';color:' + BadgeInk(t.color) + '"' + ' title="' + EscapeHtml(t.names.join(', ')) + '"' + '>' + EscapeHtml(t.text) + '</span>'; }).join('') +
        (rest.length ? '<span class="StationSearchPill more" title="' + EscapeHtml(rest.map(function(t) { return t.names.length > 1 ? t.text : t.names[0]; }).join(', ')) + '">+' + rest.length + '</span>' : '');
}

function StationRowHtml(g, showArea) {
    var pillsHtml = LinePills(g.Lines, STATION_BROWSE_PILLS);
    return '<div class="StationBrowseRow StationListRow" onclick="CommitStationBrowseSelection(' + EscapeHtml(OmniJs(g.Key)) + ')">' + SubThumbHtml(StationSearchIndex[g.Key]) +
        '<div class="StationListMain">' +
            '<div class="StationBrowseRowName">' + EscapeHtml(g.Label) + '</div>' +
            (showArea ? '<div class="StationBrowseRowArea">' + StationRegionHtml(g.Region) + '</div>' : '') +
        '</div>' +
        '<div class="StationSearchLines">' + pillsHtml + '</div>' +
    '</div>';
}

// The window's groups come at once, and their thousands of rows a group at a time from the top, so it opens (and answers typing) without a wait
var _stationFill = null;
function FillStationRows(listEl, rows) {
    clearTimeout(_stationFill);
    var boxes = listEl.querySelectorAll('.StationGroupRows'), i = 0, at = 0, fill = function() {
        for (var t = performance.now(); i < rows.length && performance.now() - t < 12;) {          // a big group comes in a few goes
            var R = rows[i]; boxes[i].insertAdjacentHTML('beforeend', R[0].slice(at, at + 40).map(function(g) { return StationRowHtml(g, R[1]); }).join(''));
            at += 40; if (at >= R[0].length) { i++; at = 0; }
        }

        _stationFill = i < rows.length ? setTimeout(fill) : null;
    };
    fill();
}

function RenderStationBrowseModal(filterQuery) {
    var listEl = document.getElementById('StationBrowseList');
    if (!listEl) return;
    RenderStationModeChips();

    var groups = BuildAllStationGroups(filterQuery);
    var countEl = document.getElementById('StationBrowseCount');
    if (countEl) countEl.textContent = groups.length.toLocaleString() + (filterQuery ? ' found' : '');
    if (!groups.length) {
        listEl.innerHTML = '<div class="StationBrowseEmpty">No stations match “' + EscapeHtml(filterQuery || '') + '”</div>';
        return;
    }

    RenderStationBrowseModeToggle();
    var html = [], rows = [], addRows = function(gs, area) { rows.push([gs, area]); html.push('<div class="StationGroupRows" style="--rows:' + gs.length + '"></div></details>'); };
    var collapsed = StationBrowseCollapsed[StationBrowseSort];
    var chevron = '<span class="StationGroupChevron" aria-hidden="true"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span>';
    function openGroup(key, headerClass, headerHtml) {
        html.push('<details class="StationGroup" data-group="' + EscapeHtml(key) + '"' + (!filterQuery && collapsed.has(key) ? '' : ' open') +
            ' ontoggle="ToggleStationGroup(this)"><summary class="StationBrowseLetterHeader' + headerClass + '">' + chevron + headerHtml + '</summary>');
    }

    if (StationBrowseSort === 'city') {
        // Cities with the most stations first, stations alphabetical within; rows don't repeat the city
        var cities = {};
        groups.forEach(function(g) {
            var r = g.Region || [];
            var key = r[0] || r[1] ? (r[0] || '') + '|' + (r[1] || '') : '';          // outside every town: grouped by state
            (cities[key] = cities[key] || { region: r, stations: [] }).stations.push(g);
        });

        Object.keys(cities).sort(function(a, b) {
            if (!a || !b) return a ? -1 : 1;   // stations with no city go last, by state, then those with no place at all
            return (b.charAt(0) !== '|') - (a.charAt(0) !== '|') || cities[b].stations.length - cities[a].stations.length || a.localeCompare(b);
        }).forEach(function(key) {
            var c = cities[key];
            openGroup(key || '(none)', ' city',
                (key ? StationRegionHtml(c.region) : '<span class="StationBrowseAreaText">Elsewhere</span>') +
                '<span class="StationCityCount">' + c.stations.length + '</span>');
            addRows(c.stations, false);
        });
    } else {
        var byLetter = {}, order = [];
        groups.forEach(function(g) {
            var letter = StationLetter(g.Label);
            if (!byLetter[letter]) { byLetter[letter] = []; order.push(letter); }
            byLetter[letter].push(g);
        });

        order.forEach(function(letter) {
            openGroup(letter, '', '<span class="StationLetterText">' + letter + '</span>' +
                '<span class="StationCityCount">' + byLetter[letter].length + '</span>');
            addRows(byLetter[letter], true);
        });
    }

    listEl.innerHTML = html.join('');
    FillStationRows(listEl, rows);
    SyncCollapseAllLabel('StationBrowseList', 'StationCollapseAll');
}

// Collapse all / Expand all for a window's groups
function ToggleBrowseGroups(listId, collapsed, btnId) {
    var groups = document.querySelectorAll('#' + listId + ' details.StationGroup');
    var anyOpen = Array.prototype.some.call(groups, function(d) { return d.open; });
    groups.forEach(function(d) {
        var key = d.getAttribute('data-group');
        d.open = !anyOpen;
        if (anyOpen) collapsed.add(key); else collapsed.delete(key);
    });

    var btn = document.getElementById(btnId);
    if (btn) btn.textContent = anyOpen ? 'Expand all' : 'Collapse all';
}

function SyncCollapseAllLabel(listId, btnId) {
    var btn = document.getElementById(btnId);
    if (!btn) return;
    var groups = document.querySelectorAll('#' + listId + ' details.StationGroup');
    var anyOpen = !groups.length || Array.prototype.some.call(groups, function(d) { return d.open; });
    btn.textContent = anyOpen ? 'Collapse all' : 'Expand all';
}

function CommitStationBrowseSelection(key) {
    CloseStationBrowseModal();
    ShowStationPopupFromSearch(key);
}
