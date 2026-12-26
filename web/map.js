var RegistryFantasy, RegistryPresent, Registry;
var NamedStations, AllNodes, Stations;
var Modes, ModesOrder;
var CurrentMapMode = 'Fantasy';
var SelectedId = null;
var StationMarkers = {};
var StationGroupLineLayer = null;
var CurrentBaseSize = 5;
var CurrentStationPopup = null;
var BasemapLayers = {};
var LMap = null;
var LineLayers = {};
var InfoPoints = {};
var InfoMarkers = {};
var SelectedInfoPoint = null;
var StationSearchIndex = {};
var SelectedStationKey = null;
var SelectedStationGroup = [];
var DisabledModes = new Set(), DisabledOperators = new Set(), LineGrouping = 'mode', GroupOperators = [];          // switched-off modes and operators; the Lines list grouped by mode or by operator
var TravelHide = false;          // aboard a train: every other line hidden, its lanes would no longer line up
function LineSwitchedOff(L) { return DisabledModes.has(L.ModeId) || DisabledOperators.has(L.Operator); }
function LineOff(L) { return TravelHide || LineSwitchedOff(L); }
function LinesOffKey() { return Array.from(DisabledModes).sort().join(',') + '/' + Array.from(DisabledOperators).sort().join(','); }
var Destinations = {};
var DestinationMarkers = {};
var SelectedDestination = null;

const STROKE_WEIGHT = 2.5;
const HOVER_STROKE_WEIGHT = 5;
const STATION_POPUP_RADIUS_KM = 0.4;
const MAX_IDLE_STATION_MARKERS = 2000;
const MERGE_OVERLAP_RATIO = 0.6;
const NEUTRAL_DOT_COLOR = '#52525b';
const DOT_SIZE = 6;
const FOCUS_SCALE = 1.35;

const DOT_HIT_PADDING = 6;

var MapLoadingState = {
    initialized: false,
    dataLoaded: false,
    tilesLoaded: false
};

// Once everything has loaded the splash gets a 'ready' class and its Enter button goes live
function UpdateLoadingProgress() {
    var ready = MapLoadingState.initialized && MapLoadingState.dataLoaded && MapLoadingState.tilesLoaded;
    var splash = document.getElementById('SplashScreen');
    var button = document.getElementById('SplashEnter');
    var text = document.getElementById('SplashEnterText');
    if (splash) splash.classList.toggle('ready', ready);
    if (button) button.disabled = !ready;
    if (text) text.textContent = ready ? 'Enter the map' : 'Loading map\u2026';
}

function MarkMapInitialized() {
    MapLoadingState.initialized = true;
    UpdateLoadingProgress();
}

function MarkDataLoaded() {
    MapLoadingState.dataLoaded = true;
    UpdateLoadingProgress();
}

function MarkTilesLoaded() {
    MapLoadingState.tilesLoaded = true;
    UpdateLoadingProgress();

    setTimeout(() => {
        var skeleton = document.getElementById('MapSkeleton');
        var background = document.getElementById('LoadingBackground');
        if (skeleton) skeleton.classList.add('hidden');
        if (background) background.classList.add('hidden');
    }, 500);
}

function CloseSplash() {
    var splash = document.getElementById('SplashScreen');
    var mapBlur = document.getElementById('MapBlur');
    var skeleton = document.getElementById('MapSkeleton');
    var background = document.getElementById('LoadingBackground');
    var sidebar = document.getElementById('Sidebar');

    if (!splash.classList.contains('ready') || splash.classList.contains('hidden')) return;
    DockSplashPatch();

    splash.classList.add('hidden');
    mapBlur.classList.add('hidden');
    if (skeleton) skeleton.classList.add('hidden');
    if (background) background.classList.add('hidden');

    if (sidebar) { sidebar.classList.remove('splash-hidden'); sidebar.classList.add('splash-visible'); }
}

function CalculateDistance(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
    return R * c;
}

function GetActiveRegistry() {
    return CurrentMapMode === 'Fantasy' ? RegistryFantasy : RegistryPresent;
}

function HideOtherViewLines() {
    (CurrentMapMode === 'Fantasy' ? RegistryPresent : RegistryFantasy).forEach(function(L) { var Ly = LineLayers[L.Id]; if (Ly) HideLayer(Ly); });
}

// The other view's version of a line (same operator and name), or null
function CounterpartLine(line, registry) {
    if (!line) return null;
    var key = (line.Operator || '') + '|' + (line.Name || '');
    return (registry || []).find(function(e) { return (e.Operator || '') + '|' + (e.Name || '') === key; }) || null;
}

// Stations the Future map names differently ("Westminster" -> "Westminster-72nd"): detailed map only; the Present view keeps the usual name.
function ApplyViewLabels() {
    var fl = (DataSets[LineDetail] || {}).FutureLabels;
    if (!fl) return;
    var fut = CurrentMapMode === 'Fantasy';
    function set(o, k) {
        var b = k.split(' {')[0];
        if (!o || !Object.prototype.hasOwnProperty.call(fl, b)) return;
        if (o._L === undefined) o._L = o.Label;
        o.Label = fut ? fl[b] : o._L;
    }

    [NamedStations, Stations, StationSearchIndex].forEach(function(d) { Object.keys(d || {}).forEach(function(k) { set(d[k], k); }); });
    _StationGroupIndex = null; OmniIndex = null;
}

function SwitchMapMode(Mode) {
    if (CurrentMapMode === Mode) return;
    var carried = SelectedId ? LineRegistryEntry(SelectedId) : null;     // a selected line follows you to the other view, as that view's own version of it
    CurrentMapMode = Mode;
    DisabledModes.clear(); DisabledOperators.clear();
    ApplySwitchedRegistry();
    ApplyViewLabels();
    Reset();

    var btnFantasy = document.getElementById('ModeSwitchFantasy');
    var btnPresent = document.getElementById('ModeSwitchPresent');
    if (btnFantasy) btnFantasy.classList.toggle('active', Mode === 'Fantasy');
    if (btnPresent) btnPresent.classList.toggle('active', Mode === 'Present');

    UpdateProjectMarkersVisibility();
    UpdateDestinationMarkersVisibility();
    BuildByMode(); RenderSplitModes();
    if (GlobeDockState !== 'none') SetSplashLineMode(Mode);
    var omni = document.getElementById('SearchInput');
    if (omni && omni.value.trim()) RenderOmniResults();   // places / projects depend on the view
    SyncDestinationToggleUI();
    RefreshStationListings();   // count, preview, station window, search
    if (Mode !== 'Fantasy') CloseProjectBrowseModal(); // projects don't exist outside the Future map
    var twin = CounterpartLine(carried, Registry);
    if (twin) SelectLine(twin.Id);
}

// A click (or tap) on a line opens it; elsewhere it closes the panel or clears the selection
function HandleMapClick(e) {
    if (Measure.on) return MeasureAdd(e.latlng);
    if (TripPicking() && e && e.latlng && !OverMarker(e.originalEvent)) return TripPickMap([e.latlng.lat, e.latlng.lng]);          // planning, a place clicked is an end of the trip
    if (RoamAsking() && e && e.latlng && !OverMarker(e.originalEvent)) return RoamAsk([e.latlng.lat, e.latlng.lng]);          // looking round the whole map while exploring, a place clicked is offered as somewhere to go
    if (RoamPicking || (Roam && !Travel.free)) return;          // exploring, a click walks the traveller there
    var pick = e && e.latlng && !OverMarker(e.originalEvent) ? PickLine(e.latlng) : null;
    if (pick) { ClearLineHover(); SelectLine(pick.line.Id); return; }
    if (CurrentStationPopup) CloseStationPopup();
    else Reset();
}

function StationGroupBase(SN) {
    var I = SN.indexOf(' {');
    return I === -1 ? SN : SN.substring(0, I);
}

var _StationGroupIndex = null;

function StationGroupMembers(SN) {
    if (!_StationGroupIndex) {
        _StationGroupIndex = {};
        Object.keys(Stations).forEach(function(K) {
            var base = StationGroupBase(K);
            (_StationGroupIndex[base] || (_StationGroupIndex[base] = [])).push(K);
        });
    }

    return _StationGroupIndex[StationGroupBase(SN)] || [];
}

// A multi-platform station's name: the label most platforms share, ties going to the station's own name
function StationGroupLabel(Base) {
    var counts = {};
    (StationGroupMembers(Base).length ? StationGroupMembers(Base) : [Base]).forEach(function(K) {
        var S = Stations[K], L = CleanStationName((S && S.Label) || K);
        counts[L] = (counts[L] || 0) + 1;
    });

    var own = CleanStationName(Base);
    return Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a] || (b === own) - (a === own) || b.length - a.length; })[0] || own;
}

function CleanStationName(SN) {
    return SN.replace(/\s*\{[^}]*\}/g, '').replace(/\s*\[[^\]]*\]/g, '').trim();
}

function Debounce(Fn, Delay) {
    var handle;
    return function() {
        var ctx = this, args = arguments;
        clearTimeout(handle);
        handle = setTimeout(function() { Fn.apply(ctx, args); }, Delay);
    };
}

function NormalizeSearchText(s) { return s.toLowerCase().replace(/[^a-z0-9 ]/g, ''); }

// A line's registry entry, whichever view it belongs to
function LineRegistryEntry(lineId) {
    var found = null;
    [RegistryFantasy, RegistryPresent].some(function(R) {
        return (R || []).some(function(e) { if (e.Id === lineId) { found = e; return true; } return false; });
    });

    return found;
}

function LineBoundsFor(lineId, layer) {
    var b = layer.getBounds();
    if (b.isValid()) return b;
    var entry = LineRegistryEntry(lineId);
    return L.latLngBounds(entry && entry.Geometry ? [].concat.apply([], entry.Geometry.Coords) : []);
}

// Lines of the current view stopping at a station key, in Registry order (rebuilt when the registry changes)
var _linesAt = null, _linesAtRegistry = null;
function LinesAt(key) {
    if (_linesAtRegistry !== Registry) {
        _linesAt = {}; _linesAtRegistry = Registry;
        (Registry || []).forEach(function(L) { L.AllLineStations.forEach(function(k) { (_linesAt[k] || (_linesAt[k] = [])).push(L); }); });
    }

    return _linesAt[key] || [];
}

// Lines serving any of `keys`, in Registry order; lines of switched-off modes only with includeOff
function LinesServing(keys, includeOff) {
    var hit = new Set();
    keys.forEach(function(k) { LinesAt(k).forEach(function(L) { hit.add(L); }); });
    return Registry.filter(function(L) { return hit.has(L) && (includeOff || !LineOff(L)); });
}

function ForEachVisibleLine(StyleFn) {
    Registry.forEach(function(L) {
        var Ly = LineLayers[L.Id];
        if (!Ly) return;
        if (LineOff(L)) { HideLayer(Ly); return; }
        StyleFn(L, Ly);
    });
}

function ApplyLineEmphasis(Highlight, WeightMult) {
    var shown = new Set();
    ForEachVisibleLine(function(L, Ly) {
        if (Highlight(L)) {
            shown.add(String(L.ModeId)); shown.add(String(L.Id));          // lanes are kept by mode, or by line for a mode broken out
            SetLayerStyle(Ly, {color: L.Color, weight: L.Weight * (WeightMult || 1), opacity: 1});
            if (Ly.setZIndex) Ly.setZIndex(10000);
        } else {
            SetLayerStyle(Ly, {color: '#94a3b8', weight: L.Weight, opacity: 0.15});
            if (Ly.setZIndex) Ly.setZIndex(L.ZIndex);
        }
    });

    HideOtherViewLines();
    SetLaneModes(shown);
}

// Interlined lanes make room only for the modes drawn in full: a line picked out alone runs down its own track, not a lane kept for lines faded behind it
var LaneModes = null;          // null: every mode shown
function SetLaneModes(modes) {
    LaneModes = modes;
    if (InterlineMode && GlowLayout && LMap) RedrawGlowLines();
    ScheduleLineBadges();
}

function ApplySwitchedRegistry() {
    var newRegistry = GetActiveRegistry();
    ColorRegistry(newRegistry);
    EnsureRegistryLayersCreated(newRegistry);
    HideOtherViewLines();
    newRegistry.forEach(L => { var Ly = LineLayers[L.Id]; if (Ly) ShowLayer(Ly, L.Color, L.Weight); });
    Registry = newRegistry;
    ScheduleGlowGeometry(); ScheduleLineBadges();          // the other map's lines take their clean shape too, and their badges
    return newRegistry;
}

function BaseDotRadius(S) { return S && S.Major ? CurrentBaseSize * 2 : CurrentBaseSize; }

function SetMarkerEnlarged(M, S, enlarged) {
    if (M instanceof L.CircleMarker) {
        var R = S && BaseDotRadius(S);
        M.setRadius(enlarged ? R * 1.5 : R);
        M.setStyle({weight: enlarged ? HOVER_STROKE_WEIGHT : STROKE_WEIGHT, fillOpacity: 1});
        if (enlarged) M.bringToFront();
    } else {
        var el = M.getElement();
        if (el) el.classList.toggle('station-dot-active', enlarged);
        M.setZIndexOffset(enlarged ? 1000 : 0);
    }
}

function SetMarkerSelectedGlow(M, on) {
    var el = (M instanceof L.CircleMarker) ? M._path : M.getElement();
    if (el) el.classList.toggle('station-marker-selected', on);
}

function ShowStationPopup(SN, FromMarker = false) {
    if (Measure.on) return MeasureAdd(L.latLng(Stations[SN].Location));
    if (RoamPicking) return StartRoam(SN);
    if (TripPicking()) return TripPickMap(Stations[SN].Location, SN);          // planning, a station clicked is an end of the trip
    if (Roam && !Travel.free) { var rg = TripGraph().groups[StationGroupBase(SN)]; if (rg && RoamOnFoot()) RoamMenu(false, rg.id); return; }          // exploring: the station's trains listed, walked to once one is picked
    ShowStationPopupCore(SN, FromMarker);
    if (LineDetail === 'detailed') RefreshStationDots();
}

function ShowStationPopupCore(SN, FromMarker = false) {
    SetSheet('peek');                                                  // phones: the station's card needs the map area
    var S = Stations[SN];
    if (!S) return;
    var GroupKeys = StationGroupMembers(SN);

    EnsureGroupMarkersExist(GroupKeys);

    SelectedStationGroup.forEach(function(PrevKey) {
        if (GroupKeys.includes(PrevKey)) return;
        var PrevM = StationMarkers[PrevKey];
        if (PrevM) { SetMarkerEnlarged(PrevM, Stations[PrevKey], false); SetMarkerSelectedGlow(PrevM, false); }
    });

    SelectedStationKey = SN;
    SelectedStationGroup = GroupKeys;
    HideProjectPanel();
    FocusSplashOnStation(SN);

    GroupKeys.forEach(function(GK) {
        var GS = Stations[GK];
        var GM = StationMarkers[GK];
        if (GM) { SetMarkerEnlarged(GM, GS, true); SetMarkerSelectedGlow(GM, true); }
    });

    SelectedId = null;
    UpdateHeader(null);
    document.querySelectorAll('[id^="Details_"]').forEach(D => D.innerHTML = "");

    var Overlay = document.getElementById('StationPopupOverlay');
    var ConnectedLines = LinesServing(GroupKeys, true);

    var NearbyGroupMap = {};
    FindNearbyStationKeys(S, GroupKeys).forEach(function(OtherKey) {
        var OtherStation = Stations[OtherKey];
        var OtherBase = StationGroupBase(OtherKey);
        if (!NearbyGroupMap[OtherBase]) NearbyGroupMap[OtherBase] = {Keys: [], Labels: []};
        NearbyGroupMap[OtherBase].Keys.push(OtherKey);
        var OtherLabel = CleanStationName(OtherStation.Label || OtherBase);
        if (!NearbyGroupMap[OtherBase].Labels.includes(OtherLabel)) NearbyGroupMap[OtherBase].Labels.push(OtherLabel);
    });

    var NearbyGroups = Object.values(NearbyGroupMap)
        .map(G => ({
            Label: G.Labels.reduce((Best, L) => L.length > Best.length ? L : Best),
            Keys: G.Keys,
            Lines: LinesServing(G.Keys, true),
        }))
        .filter(G => G.Lines.length > 0)
        .sort((A, B) => A.Label.localeCompare(B.Label));

    var StationLabel = CleanStationName(S.Label || SN);
    document.getElementById('PopupStationName').innerText = StationLabel;
    if (IsAirport(S)) document.getElementById('PopupStationName').insertAdjacentHTML('beforeend', PLANE_ICON_HTML);
    // Under the name: the country's flag, then city, subdivision (and type)
    var Region = null;
    GroupKeys.concat([SN]).some(function(K) {
        var E = StationSearchIndex[K];
        if (E && E.Region && E.Region.length) { Region = E.Region; return true; }
        return false;
    });

    var Outline = SubThumbHtml({Region: Region, Location: S.Location});          // the state with the station's dot, as in the lists
    document.getElementById('PopupStationMap').innerHTML = /^<svg/.test(Outline) ? Outline : '';
    var Place = Region ? [Region[0], Region[1]].filter(Boolean).join(', ') : '';
    var TypeRow = document.getElementById('PopupStationType');
    TypeRow.innerText = Place;
    if (Region && Region[2]) TypeRow.insertAdjacentHTML('afterbegin', FlagImg(Region[2], 'PopupFlag'));
    Overlay.classList.add('StationMode');

    var ModeGroups = {};
    ConnectedLines.forEach(L => {
        if (!ModeGroups[L.ModeId]) ModeGroups[L.ModeId] = [];
        ModeGroups[L.ModeId].push(L);
    });

    // Plain concatenation, not template literals: the build's minifier strips spaces inside nested templates
    var Chevron = '<span class="PopupModeChevron" aria-hidden="true"><svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></span>';
    var Js = EscapeHtml(OmniJs(SN)), Act = function(fn, label, cls) { return '<button class="PopupAction' + (cls ? ' ' + cls : '') + '" onclick="' + fn + '(' + Js + ')">' + label + '</button>'; };
    var Html = LineDetail === 'detailed' ? '<div class="PopupActions">' + (Roam ? Act('RoamGo', 'Go here by transit', 'Primary') : Act('OpenTripModal', 'Plan a trip from here', 'Primary') + Act('StartRoam', 'Explore from here')) + '</div>' : '';          // trips and exploring are the detailed map's
    Object.keys(Modes).forEach(function(ModeId) {
        if (!ModeGroups[ModeId]) return;
        var ModeData = Modes[ModeId];
        var Lines = ModeGroups[ModeId];

        var OperatorGroups = {};
        Lines.forEach(function(L) { (OperatorGroups[L.Operator] = OperatorGroups[L.Operator] || []).push(L); });

        // A block per operator, its lines in rows, two to a row where there are many (where each runs is in its tooltip)
        Object.keys(OperatorGroups).sort().forEach(function(Op) {
            var Ls = OperatorGroups[Op].slice().sort(function(A, B) { return A.Name.localeCompare(B.Name, undefined, {numeric: true}); }), Many = Ls.length > 5;
            Html += '<details class="PopupMode PopupRoad"><summary class="PopupModeTitle">' + ModeTile(ModeId, ModeData, 17) +
                '<span class="PopupModeName">' + EscapeHtml(Op) + '<small>' + EscapeHtml(ModeData.Name) + ' · ' + Ls.length + (Ls.length === 1 ? ' line' : ' lines') + '</small></span>' + Chevron + '</summary><div class="PopupLines' + (Many ? ' many' : '') + '">' +
                Ls.map(function(L) {
                    return '<button class="PopupLine" style="--line:' + L.Color + '" onclick="SelectLine(' + EscapeHtml(OmniJs(L.Id)) + ')" title="' + EscapeHtml(L.Name + ' · ' + LineEnds(L)) + '">' + LineTag(L) + '<span>' + EscapeHtml(L.Name) + '</span>' + '</button>';
                }).join('') + '</div></details>';
        });
    });

    if (NearbyGroups.length) {
        Html += '<details class="PopupMode PopupNearby" open><summary class="PopupModeTitle">' + Chevron +
            '<span class="PopupModeName">Nearby stations</span>' +
            '<span class="PopupModeCount">' + NearbyGroups.length + '</span></summary>';
        NearbyGroups.forEach(function(G) {
            Html += '<div class="PopupNearbyRow" onclick="ShowStationPopupFromSearch(' + EscapeHtml(OmniJs(G.Keys[0])) + ')">' +
                '<span class="PopupNearbyName">' + EscapeHtml(G.Label) + '</span><span class="StationSearchLines">' +
                LinePills(G.Lines, 4) +
                '</span></div>';
        });

        Html += '</details>';
    }

    document.getElementById('PopupContent').innerHTML = Html;
    ShowPlacePanel(true); PulseAt(S.Location, ConnectedLines.length ? ConnectedLines[0].Color : '#0f172a');
    CurrentStationPopup = SN;
    ShowZoomToStationButton();
    RefreshStationDots();

    var ConnectedLineIds = ConnectedLines.map(L => L.Id);
    ApplyLineEmphasis(L => ConnectedLineIds.includes(L.Id), 1);
}


function CloseStationPopup() {
    CloseStationPopupCore();
    if (LineDetail === 'detailed') RefreshStationDots();
}

function CloseStationPopupCore() {
    if (CurrentStationPopup === '__destination__') { CloseDestinationPopup(); return; }
    if (SelectedStationGroup.length) {
        SelectedStationGroup.forEach(function(Key) {
            var M = StationMarkers[Key];
            if (M) { SetMarkerEnlarged(M, Stations[Key], false); SetMarkerSelectedGlow(M, false); }
        });

        SelectedStationKey = null;
        SelectedStationGroup = [];
    }

    ShowPlacePanel(false);
    CurrentStationPopup = null;
    HideZoomToStationButton();
    ReleaseSplashStationFocus();
    if (!SelectedId) Reset();
}

function EnsureZoomToStationButton() {
    var Btn = document.getElementById('StationZoomButton');
    if (Btn) return Btn;
    var PopupHeader = document.querySelector('.PopupHeader');
    if (!PopupHeader) return null;
    Btn = document.createElement('button');
    Btn.id = 'StationZoomButton';
    Btn.className = 'StationZoomButton';
    Btn.type = 'button';
    Btn.title = 'Zoom to station';
    Btn.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><span>Zoom to station</span>';
    Btn.addEventListener('click', function(e) {
        e.stopPropagation();
        ZoomToSelectedStation();
    });

    PopupHeader.appendChild(Btn);
    return Btn;
}

function ShowZoomToStationButton() {
    var Btn = EnsureZoomToStationButton();
    if (Btn) Btn.style.display = '';
}

function HideZoomToStationButton() {
    var Btn = document.getElementById('StationZoomButton');
    if (Btn) Btn.style.display = 'none';
}

function ZoomToSelectedStation() {
    if (!SelectedStationKey) return;
    var S = Stations[SelectedStationKey];
    if (!S) return;
    var GroupKeys = SelectedStationGroup.length ? SelectedStationGroup : [SelectedStationKey];
    var GroupLocations = [];
    GroupKeys.forEach(function(GK) {
        var GS = Stations[GK];
        if (GS && GS.Location) GroupLocations.push(GS.Location);
    });

    if (GroupLocations.length > 1) {
        LMap.flyToBounds(GroupLocations, {paddingTopLeft: [400, 100], paddingBottomRight: [100, 100], animate: true, duration: 0.6, maxZoom: 16});
    } else if (S.Location) {
        var CurrentZoom = LMap.getZoom();
        var TargetZoom = Math.max(CurrentZoom, 12);
        LMap.flyTo(S.Location, TargetZoom, {animate: true, duration: 0.6});
    }
}

// Phones: the sidebar is a bottom sheet, peeking (its search), half open (the map above, the list below) or full; drag its top or tap it to move it
var SheetState = 'peek';
function IsPhone() { return window.innerWidth <= 768; }
function SheetHeight(state) {
    var peek = ['SheetGrab', 'SidebarHeader', 'OmniSearch'].reduce(function(a, id) { var e = document.getElementById(id); return a + (e ? e.offsetHeight : 0); }, 0);
    return Math.round(state === 'full' ? window.innerHeight * 0.92 : state === 'half' ? window.innerHeight * 0.5 : peek);
}

function SetSheet(state, px) {
    if (!IsPhone()) return;
    SheetState = state;
    document.documentElement.style.setProperty('--sheet-visible', (px != null ? px : SheetHeight(state)) + 'px');
    document.body.dataset.sheet = state;
}

function SheetVisible() { return IsPhone() ? parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-visible')) || 0 : 0; }

(function InitSheet() {
    var S = document.getElementById('Sidebar'); if (!S) return;
    var start = null, order = ['peek', 'half', 'full'];
    var down = function(e) {
        if (!IsPhone() || e.target.closest('button, input, a')) return;
        start = {y: e.clientY, h: SheetHeight(SheetState), t: Date.now(), moved: false}; S.classList.add('sheet-dragging');
    };

    var move = function(e) {
        if (!start) return;
        if (Math.abs(e.clientY - start.y) > 4) start.moved = true;
        document.documentElement.style.setProperty('--sheet-visible', Math.max(SheetHeight('peek'), Math.min(SheetHeight('full'), start.h + start.y - e.clientY)) + 'px');
    };

    var up = function(e) {
        if (!start) return;
        S.classList.remove('sheet-dragging');
        var dy = start.y - e.clientY, h = start.h + dy, v = dy / Math.max(1, Date.now() - start.t), next;
        if (!start.moved) next = SheetState === 'peek' ? 'half' : SheetState === 'half' ? 'full' : 'half';          // a tap opens it a step
        else if (Math.abs(v) > 0.5) next = order[Math.max(0, Math.min(2, order.indexOf(SheetState) + (v > 0 ? 1 : -1)))];          // a flick moves it one step
        else next = order.reduce(function(b, s) { return Math.abs(SheetHeight(s) - h) < Math.abs(SheetHeight(b) - h) ? s : b; }, 'peek');
        start = null; SetSheet(next);
    };

    ['SheetGrab', 'SidebarHeader'].forEach(function(id) { var el = document.getElementById(id); if (el) el.addEventListener('pointerdown', down); });
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    window.addEventListener('resize', function() { if (IsPhone()) SetSheet(SheetState); });
    var input = document.getElementById('SearchInput');
    if (input) input.addEventListener('focus', function() { if (IsPhone()) SetSheet('full'); });          // room for the results above the keyboard
})();

// The padding that keeps a framed line clear of the sidebar (desktop) or of the sheet (phones)
function LineFitPadding() { return IsPhone() ? {paddingTopLeft: [24, 70], paddingBottomRight: [24, SheetVisible() + 24]} : {paddingTopLeft: [document.body.classList.contains('side-collapsed') ? 60 : 430, 160], paddingBottomRight: [document.getElementById('LayersPanel').offsetWidth ? 330 : 90, 90]}; }          // clear of the panels

function ToggleSidebar() {
    if (IsPhone()) { SetSheet(SheetState === 'peek' ? 'half' : 'peek'); return; }
    SetSidebarCollapsed(!document.getElementById('Sidebar').classList.contains('collapsed'));
}

// Desktop: slides the sidebar away or back, its tab saying which
function SetSidebarCollapsed(on) {
    var H = document.getElementById('Handle'), t = on ? 'Show the side panel' : 'Hide the side panel';
    document.getElementById('Sidebar').classList.toggle('collapsed', on);
    document.body.classList.toggle('side-collapsed', on);
    if (H) { H.title = t; H.setAttribute('aria-label', t); H.setAttribute('aria-expanded', String(!on)); }
    PositionProjectsCard();
}

// The station or place panel: shown or hidden, the page told so (it opens under the map bar)
function ShowPlacePanel(on) {
    document.getElementById('StationPopupOverlay').style.display = on ? 'flex' : 'none';
    document.body.classList.toggle('panel-open', on);
    if (!on) PulseAt(null);
}

// A mode's picture on a tile of its colour: the same in the Lines list, the colour key and a station's window
var MODE_ICONS = {'High-Speed Rail': 'hsr', 'Intercity Rail': 'intercity', 'Heavy Rail': 'heavyrail', 'Heavy Metro': 'metro', 'Light Metro': 'lightmetro', 'Light Rail': 'lightrail', 'Streetcar': 'streetcar', 'Monorail': 'monorail', 'Peoplemover': 'peoplemover'};
function ModeTile(id, md, size) { return '<span class="ModeTile" style="width:' + (size + 11) + 'px;height:' + (size + 11) + 'px;background:' + md.Color + ';color:' + BadgeInk(md.Color) + '">' + Ico(MODE_ICONS[md.Name || id] || 'heavyrail', size) + '</span>'; }

// The end of a group's row: how many lines, and an eye showing or hiding them (plain concatenation: the build's minifier strips spaces inside nested templates)
function GroupEnd(n, off, flip, name) {
    if (!n) return '';
    return '<span class="GroupCount">' + n + '</span><button class="ModeEye' + (off ? '' : ' active') + '" role="switch" aria-checked="' + !off + '" onclick="event.preventDefault(); event.stopPropagation(); ' + flip + '" title="' + (off ? 'Show ' : 'Hide ') + EscapeHtml(name) + '" aria-label="Show ' + EscapeHtml(name) + '">' + Ico('eye', 17) + Ico('eyeoff', 17) + '</button>';
}

// Under a group's name, who runs it (or, by operator, what it runs), the busiest first
function BuildByMode() {
    var H = '', byOp = LineGrouping === 'operator', G = {}, key = function(L) { return byOp ? L.Operator : L.ModeId; };
    Registry.forEach(L => { (G[key(L)] = G[key(L)] || []).push(L); });
    GroupOperators = Object.keys(G).sort(function(a, b) { return a.localeCompare(b); });
    var groups = byOp ? GroupOperators : Object.keys(ModesOrder);
    groups.forEach((K, gi) => {
        var LIM = G[K] || [], MD = byOp ? null : ModesOrder[K], name = byOp ? K : MD.Name, IsOff = byOp ? DisabledOperators.has(K) : DisabledModes.has(K);
        var dot = byOp ? '' : ModeTile(K, MD, 17), flip = byOp ? `ToggleOperator(${gi})` : `ToggleMode('${K}')`;
        H += `<details class='GroupBox${IsOff ? ' mode-group-off' : ''}${LIM.length ? '' : ' none'}' style='--mode:${byOp ? '#334155' : MD.Color}' ${byOp ? 'data-op-group' : 'data-mode-group'}='${byOp ? gi : K}'><summary class='GroupTitle'>${dot}<span class='GroupText'><span class='GroupTitleLabel'>${EscapeHtml(name)}</span>${LIM.length ? '' : '<small>No lines on this map</small>'}</span>${GroupEnd(LIM.length, IsOff, flip, name)}</summary><div style='padding:0 10px 10px 15px;'>`;
        if (LIM.length === 0) H += `<div style='padding:15px;text-align:center;color:#94a3b8;font-size:12px;'>No services</div>`;
        else {
            var SG = {};          // inside each group: by operator, or by mode
            LIM.forEach(L => { var k = byOp ? L.ModeId : L.Operator; (SG[k] = SG[k] || []).push(L); });
            (byOp ? Object.keys(ModesOrder).filter(m => SG[m]) : Object.keys(SG).sort((a, b) => a.localeCompare(b))).forEach(SK => {
                H += `<details class='OpGroupBox'><summary class='OpGroupTitle'><span class='Indicator'>${Ico('chevron', 12)}</span>${byOp ? ModeTile(SK, ModesOrder[SK], 13) + EscapeHtml(ModesOrder[SK].Name) : EscapeHtml(SK)}</summary><div style='padding:5px 0 5px 5px;'>`;
                SG[SK].forEach(L => {
                    var SearchText = (L.Name + ' ' + L.Operator + ' ' + (ModesOrder[L.ModeId] ? ModesOrder[L.ModeId].Name : '')).toLowerCase();
                    H += `<div class='Item' data-lineid='${EscapeHtml(L.Id)}' data-search='${EscapeHtml(SearchText)}' style='--line-color:${L.Color}' onclick="SelectLine(${EscapeHtml(OmniJs(L.Id))})"><div class='ItemName'>${EscapeHtml(L.Name)}</div></div><div id='Details_${EscapeHtml(L.Id)}'></div>`;
                });

                H += `</div></details>`;
            });
        }

        H += `</div></details>`;
    });

    document.getElementById('ListContainer').innerHTML = H; _DoFilterList();
    document.querySelectorAll('#LineGroupSwitch button').forEach(function(b) { b.classList.toggle('active', b.dataset.g === LineGrouping); });
    var routeBadge = document.getElementById('RouteCountBadge');
    if (routeBadge) routeBadge.textContent = Registry.length.toLocaleString();
    var stationBadge = document.getElementById('StationCountBadge');
    if (stationBadge) stationBadge.textContent = BuildAllStationGroups('').length.toLocaleString();
}

// The Lines list grouped by mode or by operator
function SetLineGrouping(g) { if (g === LineGrouping) return; LineGrouping = g; BuildByMode(); }

function SetLayerStyle(Ly, StyleObj) {
    Ly.setStyle(StyleObj);
    if (Ly.eachLayer) Ly.eachLayer(function(FL) { FL.setStyle(StyleObj); });
}

function Visuals(I) {
    ApplyLineEmphasis(L => L.Id === I, 3);
}

function UpdateHeader(I) {
    var H = document.getElementById('HeaderInfo');
    document.body.classList.toggle('line-open', !!I);          // the map's own panel makes way for the line
    if (!I) { H.style.display = 'none'; return; }
    var L = Registry.find(X => X.Id === I);
    if (!L) { H.style.display = 'none'; return; }
    H.style.display = 'flex';
    H.style.setProperty('--line', L.Color);
    H.innerHTML = LineCardHtml(L);
}

// Route diagrams: the build sends each pattern's shape (core/route_analyzer.py); the strip of stops is drawn here, only when a line is opened
var DIA_ROW = 35, DIA_TOP = 20, DIA_MAIN = 30, DIA_COL = 16;
function DiaBase(k) { return k.split(' {')[0]; }

// Index pairs of the longest common subsequence of two station lists
function DiaAlign(a, b) {
    var n = a.length, m = b.length, L = [];
    for (var i = 0; i <= n; i++) L.push(new Int32Array(m + 1));
    for (var i2 = n - 1; i2 >= 0; i2--)
        for (var j2 = m - 1; j2 >= 0; j2--) L[i2][j2] = a[i2] === b[j2] ? L[i2 + 1][j2 + 1] + 1 : Math.max(L[i2 + 1][j2], L[i2][j2 + 1]);

    var pairs = [], x = 0, y = 0;
    while (x < n && y < m) {
        if (a[x] === b[y]) { pairs.push([x, y]); x++; y++; }
        else if (L[x + 1][y] >= L[x][y + 1]) x++;
        else y++;
    }

    return pairs;
}

// The stops on a pattern's main rail, top to bottom
function DiaSpine(shape) {
    if (shape.Type !== 'Branched') return shape.Stations.slice();
    var out = [];
    shape.Sections.forEach(function(s) { out.push.apply(out, s[1]); });
    return out;
}

function DiaLayout() {
    var lay = {rows: [], rails: [{col: 0}]};
    lay.rail = function(top, bottom, dashed, col, turn) {
        var r = {top: top, bottom: bottom, dashed: !!dashed, col: col == null ? null : col, turn: turn || null, rows: []};
        lay.rails.push(r); return r;
    };

    lay.row = function(key, rail, at, extra) {
        var r = Object.assign({key: key, rail: rail || lay.rails[0]}, extra || {});
        lay.rows.splice(at == null ? lay.rows.length : at, 0, r);
        if (rail) rail.rows.push(r);
        return r;
    };

    return lay;
}

// A pattern's rows and rails -> {lay, spine: its main-rail rows}
function DiaLayoutOf(shape) {
    var lay = DiaLayout();
    if (shape.Type !== 'Branched') {
        shape.Stations.forEach(function(k) { lay.row(k); });
        if (shape.Type === 'Loop' && lay.rows.length > 2) lay.rail(lay.rows[0], lay.rows[lay.rows.length - 1], false, null, 'bottom');
        return {lay: lay, spine: lay.rows.slice()};
    }

    var pending = [];                                               // forks waiting for the shared stop that closes them
    shape.Sections.forEach(function(sec, si) {
        if (sec[0] === 'Shared') {
            sec[1].forEach(function(k) { var r = lay.row(k); pending.forEach(function(f) { f.bottom = r; }); pending = []; });
        } else if (sec[0] === 'Split') {
            var fork = lay.rail(lay.rows.length ? lay.rows[lay.rows.length - 1] : null, null, true);
            sec[1].forEach(function(k) { lay.row(k, null, null, {note: '↓'}); });
            sec[2].forEach(function(k) { lay.row(k, fork, null, {note: '↑', muted: true, hollow: true}); });
            pending.push(fork);
        } else {
            var first = lay.rows.length;
            sec[1].forEach(function(k) { lay.row(k); });
            if (si === 0) pending.push(lay.rail(lay.rows[first], null, false, null, 'top'));          // a loop at the start comes back into the stop after it
            else if (lay.rows.length) lay.rail(lay.rows[first - 1], lay.rows[lay.rows.length - 1], false, null, 'bottom');     // a loop at the end comes back into the stop before it
        }
    });

    return {lay: lay, spine: lay.rows.filter(function(r) { return r.rail === lay.rails[0]; })};
}

// Another pattern of the line, off the drawn path it shares most with: its other stops branch (out of a stop, into a stop, or around a stretch)
function DiaMerge(lay, paths, shape) {
    var keys = DiaSpine(shape), best = null;
    if (!keys.length) return;
    paths.forEach(function(path) {
        var names = path.map(function(r) { return DiaBase(r.key); });
        [keys, keys.slice().reverse()].forEach(function(ks) {
            var pairs = DiaAlign(names, ks.map(DiaBase));
            if (!best || pairs.length > best.pairs.length) best = {path: path, keys: ks, pairs: pairs};
        });
    });

    var path = best.path, pairs = best.pairs; keys = best.keys;
    if (!pairs.length) {                                            // nothing in common: drawn on its own below
        var r0 = lay.rail(null, null, false, 0);
        paths.push(keys.map(function(k) { return lay.row(k, r0); }));
        return;
    }

    var branch = function(run, top, bottom, at) {
        if (!run.length) return [];
        var r = lay.rail(top, bottom);
        return run.map(function(k, i) { return lay.row(k, r, at + i); });
    };

    var i0 = pairs[0][0], j0 = pairs[0][1], il = pairs[pairs.length - 1][0], jl = pairs[pairs.length - 1][1];
    var mine = branch(keys.slice(0, j0), null, path[i0], lay.rows.indexOf(path[i0]));
    for (var p = 0; p + 1 < pairs.length; p++) {
        var i = pairs[p][0], j = pairs[p][1], i2 = pairs[p + 1][0], j2 = pairs[p + 1][1];
        mine = mine.concat([path[i]], branch(keys.slice(j + 1, j2), path[i], path[i2], lay.rows.indexOf(path[i2])));
    }

    paths.push(mine.concat([path[il]], branch(keys.slice(jl + 1), path[il], null, lay.rows.indexOf(path[il]) + 1)));
}

function DiaStyle(key) {
    var major = !!((AllNodes[key] || {}).Major);
    return {size: major ? 13 : 12, weight: major ? 900 : 600, dot: major ? 7 : 5};
}

function DiaName(key) {
    var s = AllNodes[key];
    if (!s) return key;
    var label = s.Label != null ? s.Label : key;
    if (String(s.Airport || '').trim().toLowerCase() === 'true' || s.Type === 'Airport') if (!/airport/i.test(label)) label += '<tspan dx="7" class="DiaAirport">AIRPORT</tspan>';
    return label;
}

function DiaRail(d, color, dashed) { return '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="3" stroke-linecap="round"' + (dashed ? ' stroke-dasharray="5,4"' : '') + '/>'; }

// Down column x from y0 to y1, bending out of / into the rail at xTop / xBottom; the `turn` end of a loop swings round past its last stop
function DiaSidePath(x, y0, y1, xTop, xBottom, turn) {
    var bend = DIA_ROW * (turn ? 0.8 : 0.45), e = 5, d;
    var arc = function(xa, xb, y) { var r = Math.abs(xb - xa) / 2; return 'A' + r + ',' + r + ' 0 0 1 ' + xb + ',' + y; };
    if (turn === 'top') d = 'M' + xTop + ',' + y0 + ' V' + (y0 - e) + ' ' + arc(xTop, x, y0 - e);
    else if (xTop != null) d = 'M' + xTop + ',' + y0 + ' C' + xTop + ',' + (y0 + bend) + ' ' + x + ',' + (y0 + bend * 0.4) + ' ' + x + ',' + (y0 + bend);
    else d = 'M' + x + ',' + y0;
    if (turn === 'bottom') return d + ' V' + (y1 + e) + ' ' + arc(x, xBottom, y1 + e) + ' V' + y1;
    return d + (xBottom != null ? ' V' + (y1 - bend) + ' C' + x + ',' + (y1 - bend * 0.4) + ' ' + xBottom + ',' + (y1 - bend) + ' ' + xBottom + ',' + y1 : ' V' + y1);
}

function DiaRender(lay, color) {
    if (!lay.rows.length) return '';
    var idx = new Map(lay.rows.map(function(r, i) { return [r, i]; })), ys = lay.rows.map(function(_, i) { return DIA_TOP + i * DIA_ROW; });
    var spans = [], taken = [];
    lay.rails.slice(1).forEach(function(rl) {                      // the rows each side rail covers, then the first column free there
        var ends = [rl.top, rl.bottom].concat(rl.rows).filter(function(r) { return r != null; }).map(function(r) { return idx.get(r); });
        if (ends.length) spans.push([rl, Math.min.apply(null, ends), Math.max.apply(null, ends)]);
    });

    spans.forEach(function(s) {
        var rl = s[0], a = s[1], b = s[2];
        if (rl.col == null) for (var c = 1; c < 99; c++) if (!taken.some(function(t) { return t[0] === c && a < t[2] && t[1] < b; })) { rl.col = c; break; }
        taken.push([rl.col, a, b]);
    });

    var textX = Math.max.apply(null, lay.rails.map(function(rl) { return DIA_MAIN + DIA_COL * rl.col + (rl.turn ? 10 : 0); })) + 16, body = [];
    var main = lay.rows.filter(function(r) { return r.rail === lay.rails[0]; });
    if (main.length > 1) body.push(DiaRail('M' + DIA_MAIN + ',' + ys[idx.get(main[0])] + ' V' + ys[idx.get(main[main.length - 1])], color));
    spans.forEach(function(s) {
        var rl = s[0], x = DIA_MAIN + DIA_COL * rl.col + (rl.turn ? 10 : 0);          // a loop is a little wider, so its turn reads as one
        if (rl.col === 0) { body.push(DiaRail('M' + x + ',' + ys[s[1]] + ' V' + ys[s[2]], color)); return; }
        var atX = function(r) { return r == null ? null : DIA_MAIN + DIA_COL * r.rail.col; };
        body.push(DiaRail(DiaSidePath(x, ys[s[1]], ys[s[2]], atX(rl.top), atX(rl.bottom), rl.turn), color, rl.dashed));
    });

    lay.rows.forEach(function(r) {
        var y = ys[idx.get(r)], x = DIA_MAIN + DIA_COL * r.rail.col, st = DiaStyle(r.key), rad = st.dot - (r.hollow ? 1 : 0);
        body.push('<circle class="station-dot" data-station="' + r.key + '" cx="' + x + '" cy="' + y + '" r="' + rad + '" ' + (r.hollow ? 'fill="#fff" stroke="' + color + '" stroke-width="2.5"' : 'fill="' + color + '"') + '/>');
        body.push('<text class="station-label" data-station="' + r.key + '" x="' + textX + '" y="' + (y + 5) + '" font-size="' + st.size + '" fill="' + (r.muted ? '#475569' : '#1e293b') + '" font-weight="' + st.weight + '">' +
                  DiaName(r.key) + (r.note ? '<tspan dx="6" font-size="13" font-weight="700" fill="#64748b">' + r.note + '</tspan>' : '') + '</text>');
    });

    return '<svg width="100%" height="' + Math.max(60, ys[ys.length - 1] + DIA_ROW) + '" style="margin:8px 0">' + body.join('') + '</svg>';
}

// A pattern's shape with its stops' names in place of their indexes in its list of stops (worked out once)
function PatternShape(P) {
    if (!P.Shape) return null;
    if (!P._shape) {
        var k = function(ix) { return ix.map(function(i) { return P.Stations[i]; }); }, s = P.Shape;
        P._shape = s.Type !== 'Branched' ? {Type: s.Type, Stations: k(s.Stations)} : {Type: 'Branched', Sections: s.Sections.map(function(x) { return [x[0]].concat(x.slice(1).map(k)); })};
    }

    return P._shape;
}

function PatternDiagram(shape, color) { return shape ? DiaRender(DiaLayoutOf(shape).lay, color) : ''; }

// Every pattern of a line on one diagram: the one with the most stops is the main rail, the others branch off it
function LineDiagram(shapes, color) {
    shapes = shapes.filter(Boolean);
    if (shapes.length < 2) return '';
    var order = shapes.map(function(_, i) { return i; }).sort(function(a, b) { return DiaSpine(shapes[b]).length - DiaSpine(shapes[a]).length || a - b; });
    var first = DiaLayoutOf(shapes[order[0]]), paths = [first.spine];
    order.slice(1).forEach(function(i) { DiaMerge(first.lay, paths, shapes[i]); });
    return DiaRender(first.lay, color);
}

function RenderDetails(I) {
    var L = Registry.find(X => X.Id === I);
    var T = document.getElementById('Details_' + I);
    if (!T || T.innerHTML !== "") {
        if (T) T.innerHTML = "";
        return;
    }

    // A line with several patterns opens on one diagram of all of them; each pattern's own stays a click away
    var Shapes = L.Patterns.map(PatternShape), All = LineDiagram(Shapes, L.Color);          // drawn now, when the line is opened
    var H = All ? `<details class='PatternBox' open><summary class='PatternTitle'><span class='Indicator'>${Ico('chevron', 12)}</span>All services</summary><div class='PatternContent'>${All}</div></details>` : "";
    L.Patterns.forEach((P, Idx) => {
        H += `<details class='PatternBox'${All ? '' : ' open'}><summary class='PatternTitle'><span class='Indicator'>${Ico('chevron', 12)}</span>${EscapeHtml(P.Name)}</summary><div class='PatternContent'>${PatternDiagram(Shapes[Idx], L.Color)}</div></details>`;
    });

    T.innerHTML = H;

    document.querySelectorAll('#Details_' + I + ' [data-station]').forEach(El => {
        El.childNodes.forEach(Node => {
            if (Node.nodeType === 3) {
                var Cleaned = CleanStationName(Node.textContent);
                if (Cleaned !== Node.textContent) Node.textContent = Cleaned;
            }
        });
    });

    document.querySelectorAll('#Details_' + I + ' .station-label, #Details_' + I + ' .station-dot').forEach(El => {
        let StationKey = El.getAttribute('data-station');
        if (StationKey) {
            El.addEventListener('mouseover', () => {
                HighlightStationMarker(StationKey, true);
                document.querySelectorAll(`[data-station="${StationKey}"]`).forEach(E => E.classList.add('diagram-hover'));
            });

            El.addEventListener('mouseout', () => {
                HighlightStationMarker(StationKey, false);
                document.querySelectorAll(`[data-station="${StationKey}"]`).forEach(E => E.classList.remove('diagram-hover'));
            });

            El.addEventListener('click', () => ShowStationPopup(StationKey));
        }
    });
}

function HideLayer(Ly) {
    Ly.setStyle({opacity: 0, fillOpacity: 0});
}

function ShowLayer(Ly, Color, Weight) {
    Ly.setStyle({color: Color, weight: Weight, opacity: 1.0, fillOpacity: 0.2});
}

function _DoFilterList() {          // the Lines list filtered by its own box, or else by the main search
    var LF = document.getElementById('LineFilterInput'), Q = ((LF && LF.value.trim()) || document.getElementById('SearchInput').value).toLowerCase().trim();
    document.querySelectorAll('.GroupBox').forEach(G => {
        var GM = false;
        G.querySelectorAll('.OpGroupBox').forEach(OG => {
            var OM = false;
            OG.querySelectorAll('.Item').forEach(El => {
                var M = Q === "" || El.dataset.search.includes(Q);
                El.style.display = M ? 'block' : 'none';
                if (M) OM = true;
            });

            OG.style.display = OM ? 'block' : 'none';
            if (OM) GM = true;
            if (OM && Q !== "") OG.open = true;
        });

        G.style.display = Q === "" || GM ? 'block' : 'none';
        if (Q !== "" && GM) G.open = true;
    });
}

function HighlightStationMarker(SN, A) {
    var M = StationMarkers[SN];
    if (!M) return;
    SetMarkerEnlarged(M, Stations[SN], A);
    A ? M.openTooltip() : M.closeTooltip();
}

// Station keys bucketed by a 0.01 degree grid, rebuilt when the station set changes
var NEAR_CELL_DEG = 0.01, _nearGrid = null, _nearKeys = null, _nearStations = null;
function NearbyGrid() {
    if (_nearStations !== Stations) {
        _nearGrid = {}; _nearStations = Stations; _nearKeys = Object.keys(Stations);
        _nearKeys.forEach(function(k, i) {
            var S = Stations[k];
            if (!S || !S.Location) return;
            var c = Math.floor(S.Location[0] / NEAR_CELL_DEG) + ',' + Math.floor(S.Location[1] / NEAR_CELL_DEG);
            (_nearGrid[c] || (_nearGrid[c] = [])).push(i);
        });
    }

    return _nearGrid;
}

function FindNearbyStationKeys(S, ExcludeKeys) {
    var Nearby = [];
    if (!S || !S.Location) return Nearby;
    var lat = S.Location[0], lon = S.Location[1], grid = NearbyGrid(), hits = [];
    var LatSpan = STATION_POPUP_RADIUS_KM / 111;
    var LonSpan = LatSpan / Math.max(0.01, Math.cos(lat * Math.PI / 180));
    for (var i = Math.floor((lat - LatSpan) / NEAR_CELL_DEG); i <= Math.floor((lat + LatSpan) / NEAR_CELL_DEG); i++)
        for (var j = Math.floor((lon - LonSpan) / NEAR_CELL_DEG); j <= Math.floor((lon + LonSpan) / NEAR_CELL_DEG); j++) hits.push.apply(hits, grid[i + ',' + j] || []);
    hits.sort(function(a, b) { return a - b; }).forEach(function(n) {
        var Key = _nearKeys[n], Other = Stations[Key];
        if (ExcludeKeys.includes(Key)) return;
        if (Math.abs(Other.Location[0] - lat) > LatSpan || Math.abs(Other.Location[1] - lon) > LonSpan) return;
        if (CalculateDistance(lat, lon, Other.Location[0], Other.Location[1]) <= STATION_POPUP_RADIUS_KM) Nearby.push(Key);
    });

    return Nearby;
}

var TIP_NAMED = 3, TIP_ROOM = 62;          // an agency's lines in a station's popup: by their full names when there are only this many, else by the short ones; more letters than this (about two rows): no names
function BuildStationTooltip(SN, SL) {
    var S = Stations[SN];
    var GroupKeys = StationGroupMembers(SN);
    var NearbyStations = GroupKeys.concat(FindNearbyStationKeys(S, GroupKeys));

    var LH = LinesServing(NearbyStations, true);

    var PM = S && IsAirport(S) ? PLANE_ICON_HTML : '', R = S && S.Region, place = R ? [R[0], R[1]].filter(Boolean).join(', ') : '';
    var H = `<div class='StationTip'><b>${CleanStationName(SL || SN)}${PM}</b>${place ? `<small>${EscapeHtml(place)}</small>` : ''}`;
    return H + LineRows(LH) + `</div>`;
}

// A row for each agency, mode by mode, all laid out alike: its name and how many lines, then the lines themselves, a bar of each one's color with its name (the bars alone where the names would not fit). Intercity trains go by their railroad only
function LineRows(LH) {
    var H = '';
    Object.keys(Modes).forEach(ModeId => {
        var on = LH.filter(L => String(L.ModeId) === ModeId), md = Modes[ModeId], ops = new Map(); if (!on.length) return;
        on.forEach(L => { var o = L.Operator || md.Name; ops.has(o) ? ops.get(o).push(L) : ops.set(o, [L]); });
        ops.forEach((Ls, op) => {
            var tags = md.Badge === 'Operator' ? [] : Array.from(new Map(Ls.map(L => [BadgeOf(L).key, L])).values()), text = L => tags.length <= TIP_NAMED ? L.Name : BadgeText(L);
            var named = tags.reduce((n, L) => n + text(L).length + 4, 0) <= TIP_ROOM;
            H += `<div class='TipRow'>${ModeTile(ModeId, md, 11)}<div><p><b>${EscapeHtml(op)}</b><em>${Ls.length} line${Ls.length > 1 ? 's' : ''}</em></p>` +
                (tags.length ? `<div class='TipLines${named ? '' : ' bars'}'>${tags.map(L => `<span><u style='background:${L.Color}'></u>${named ? EscapeHtml(text(L)) : ''}</span>`).join('')}</div>` : '') + '</div></div>';
        });
    });

    return H;
}

function ClearStationMarkers() {
    Object.values(StationMarkers).forEach(M => LMap.removeLayer(M));
    StationMarkers = {};
    if (StationGroupLineLayer) { LMap.removeLayer(StationGroupLineLayer); StationGroupLineLayer = null; }
}

// Keeps a tooltip open briefly after the mouse leaves so it can be reached; must wrap closeTooltip before bindTooltip
const HOVER_INTENT_DELAY_MS = 140;

function BindHoverableStationTooltip(marker, content, options, isMajor) {
    var closeTimer = null, openTimer = null;
    var originalClose = marker.closeTooltip.bind(marker);
    var originalOpen = marker.openTooltip.bind(marker);
    marker.closeTooltip = function() {
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        closeTimer = setTimeout(originalClose, 250);
        return marker;
    };

    // Minor stations open after a short delay so passing over them doesn't interrupt; major ones open at once
    marker.openTooltip = function(latlng) {
        clearTimeout(closeTimer);
        clearTimeout(openTimer);
        if (isMajor) { originalOpen(latlng); return marker; }
        openTimer = setTimeout(function() { originalOpen(latlng); }, HOVER_INTENT_DELAY_MS);
        return marker;
    };

    marker.bindTooltip(content, Object.assign({interactive: true}, options));
    marker.on('mouseover', function() { clearTimeout(closeTimer); });
    marker.on('mouseout', function() { clearTimeout(openTimer); });
    marker.on('tooltipopen', function(e) {
        var el = e.tooltip && e.tooltip.getElement();
        if (!el || el._hoverBound) return;
        el._hoverBound = true;
        el.addEventListener('mouseenter', function() { clearTimeout(closeTimer); });
        el.addEventListener('mouseleave', function() { marker.closeTooltip(); });
    });
}

function MakeStationMarker(key, location, radius, color, label) {
    var M = L.circleMarker(location, {
        radius: radius, fillColor: '#fff', color: color, weight: STROKE_WEIGHT, opacity: 1, fillOpacity: 1
    }).addTo(LMap);

    BindHoverableStationTooltip(M, BuildStationTooltip(key, label), {sticky: false, className: 'StationTooltip', direction: 'top', offset: [0, -10], pane: 'hoverTooltipPane'}, true);
    M.on('mouseover', () => HighlightStationMarker(key, true))
     .on('mouseout',  () => HighlightStationMarker(key, false))
     .on('click', (e) => { L.DomEvent.stopPropagation(e); ShowStationPopup(key, true); });
    StationMarkers[key] = M;
    return M;
}

function EnsureGroupMarkersExist(GroupKeys) {
    GroupKeys.forEach(function(Key) {
        if (StationMarkers[Key]) return;
        var S = Stations[Key] || AllNodes[Key];
        if (!S || !S.Location) return;
        var ServingLine = LinesAt(Key)[0];
        var Color = ServingLine ? ServingLine.Color : '#94a3b8';
        var Radius = BaseDotRadius(S);
        MakeStationMarker(Key, S.Location, Radius, Color, S.Label);
    });
}

function FocusedLine() {
    var id = SelectedId;
    return id ? Registry.find(L => L.Id === id) : null;
}

// Visibility and size come from a station's most important mode (lowest reveal zoom)
const LINE_COUNT_FOR_MAX_SIZE = 8;

// Major stations grow from their mode's min to max size with the number of lines serving them
function ScaleMajorSize(minPx, maxPx, lineCount) {
    var t = Math.min(Math.max((lineCount - 1) / (LINE_COUNT_FOR_MAX_SIZE - 1), 0), 1);
    return minPx + t * (maxPx - minPx);
}

// Dots stay small and quiet, growing a little as the map is zoomed in: DOT_GROW: [zoom, share of the mode's size there] far out and close in. A major station is at least MAJOR_RATIO times a minor stop, a shared one a pill SHARED_LONG times as long as it is wide
const MAJOR_RATIO = 1.6, SHARED_LONG = 1.9, DOT_GROW = [[4, 0.52], [15, 0.85]], DOT_LEAST_PX = 4.5;
function DotPx(px) {
    var a = DOT_GROW[0], b = DOT_GROW[1], t = Math.max(0, Math.min(1, (LMap.getZoom() - a[0]) / (b[0] - a[0])));
    return Math.max(DOT_LEAST_PX, Math.round(px * (a[1] + (b[1] - a[1]) * t) * 2) / 2);
}

function FocusDotPx(modeId, isMajor) {
    var md = Modes[modeId];
    if (!md) return DOT_SIZE;
    return isMajor ? Math.max(md.MajorPxMin, md.MinorPx * MAJOR_RATIO) : md.MinorPx;
}

function GetStationVisual(modesSet, isMajor, lineCount) {
    var revealZoom = Infinity, px = DOT_SIZE;
    modesSet.forEach(function(m) {
        var md = Modes[m];
        if (!md) return;
        var rz = isMajor ? md.MajorZoom : md.MinorZoom;
        if (rz < revealZoom) { revealZoom = rz; px = isMajor ? Math.max(ScaleMajorSize(md.MajorPxMin, md.MajorPxMax, lineCount), md.MinorPx * MAJOR_RATIO) : md.MinorPx; }
    });

    return {revealZoom: revealZoom, px: DotPx(px)};
}

// Whether two or more lines call at a station: it is drawn as a pill across the tracks rather than a dot, so every stop along a shared trunk looks the same
var ROADS_ZOOM = 11, STOP_SPREAD_PX = 150;
var _lineById = null, _lineByIdReg = null;
function SharedStation(sn, keys) {
    if (_lineByIdReg !== Registry) { _lineByIdReg = Registry; _lineById = {}; Registry.forEach(function(Ln) { _lineById[Ln.Id] = Ln; }); }
    var by = GetLinesByStation(), roads = new Set(), apart = LMap.getZoom() >= STATION_PARTS_ZOOM;          // where a station's halls are drawn apart, each counts only who stops in it
    (apart ? keys : keys.concat(sn)).forEach(function(k) { (apart ? StopLines(k) : by[k] ? Array.from(by[k].lines) : []).forEach(function(id) { var Ln = _lineById[id]; roads.add(Ln.Id); }); });
    return roads.size > 1;
}

// A station whose tracks run more than one way (a subway under a terminal): its platforms by the way they run -> a bar across each set of tracks, [{x, y: its middle from ll (px), w: its length, a: its angle}], or null when they all run alike
var BARS_ZOOM = 15, BARS_REACH_M = 200;
function PlatformDir(k) {
    var sp = (Stations[k] || {}).Span; if (!sp || sp.length < 2) return null;
    var a = sp[0], b = sp[sp.length - 1], x = (b[1] - a[1]) * Math.cos(a[0] * Math.PI / 180), y = b[0] - a[0], l = Math.hypot(x, y); return l ? [x / l, y / l] : null;
}

function StationBars(keys, ll, size) {
    if (LMap.getZoom() < BARS_ZOOM || keys.length < 2) return null;
    var sets = [];
    keys.forEach(function(k) {
        var d = PlatformDir(k), s = d && sets.find(function(s) { return Math.abs(s.d[0] * d[0] + s.d[1] * d[1]) > 0.9; });
        if (s) s.keys.push(k); else if (d) sets.push({d: d, keys: [k]});
    });
    if (sets.length < 2) return null;
    var o = LMap.latLngToContainerPoint(ll);
    return sets.map(function(s) {
        var at = MeanLocation(s.keys.map(function(k) { return Stations[k].Location; })), far = Math.max.apply(null, s.keys.map(function(k) { return TripDist(at, Stations[k].Location); }));
        var on = StopOnLines(s.keys, at, Math.min(BARS_REACH_M, Math.max(STOP_REACH_M, far + 20)), s.d), p = LMap.latLngToContainerPoint(on ? on.ll : at);
        return {x: Math.round(p.x - o.x), y: Math.round(p.y - o.y), w: Math.round(Math.max(on ? StopSpread(s.keys, on) : 0, size * 0.6)), a: Math.round(on ? on.angle : Math.atan2(-s.d[0], -s.d[1]) * 180 / Math.PI)};
    }).sort(function(a, b) { return b.w - a.w; });
}

// The bars as one shape: every outline first, then every fill, so they read as a single station; bars that do not meet are tied by a row of dots, from edge to edge
var LINK_DOTS_PX = 5.5;
function BarsHtml(bars, size, color, line) {
    var R = 0, seg = bars.map(function(b) { var r = b.a * Math.PI / 180, x = Math.cos(r) * b.w / 2, y = Math.sin(r) * b.w / 2; R = Math.max(R, Math.hypot(b.x, b.y) + b.w / 2 + size); return [b.x - x, b.y - y, b.x + x, b.y + y]; });
    var near = function(s, x, y) { var dx = s[2] - s[0], dy = s[3] - s[1], L = dx * dx + dy * dy, t = L ? Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / L)) : 0; return [s[0] + dx * t, s[1] + dy * t]; };
    var links = seg.slice(1).map(function(s) { var m = near(seg[0], (s[0] + s[2]) / 2, (s[1] + s[3]) / 2), n = near(s, m[0], m[1]), L = Math.hypot(n[0] - m[0], n[1] - m[1]), e = size / 2 + 3, u = L ? [(n[0] - m[0]) / L, (n[1] - m[1]) / L] : null; return L > 2 * e ? [m[0] + u[0] * e, m[1] + u[1] * e, n[0] - u[0] * e, n[1] - u[1] * e] : null; }).filter(Boolean);
    var draw = function(list, w, c, dots) { return list.map(function(s) { return '<line x1="' + s[0].toFixed(1) + '" y1="' + s[1].toFixed(1) + '" x2="' + s[2].toFixed(1) + '" y2="' + s[3].toFixed(1) + '" stroke="' + c + '" stroke-width="' + w + '"' + (dots ? ' stroke-dasharray="0 ' + LINK_DOTS_PX + '"' : '') + '/>'; }).join(''); };
    R = Math.ceil(R);
    return {r: R, html: '<svg class="station-bars" width="' + 2 * R + '" height="' + 2 * R + '" viewBox="' + [-R, -R, 2 * R, 2 * R].join(' ') + '" stroke-linecap="round">' + draw(links, 5.5, '#fff', true) + draw(links, 2.75, color, true) + draw(seg, size, color) + draw(seg, size - 2 * line, '#fff') + '</svg>'};
}

function DotLook(size, color, major, spread, angle, along, shared, bars) { return [size, color, !!major, spread || 0, angle || 0, along || 0, !!shared, bars ? JSON.stringify(bars) : ''].join('|'); }

function MakeDotMarker(sn, location, color, size, isMajor, zPriority, spread, angle, along, shared, bars) {          // spread: how far the dot stretches across the lanes it stops on (px), angle: which way across they run, along: how far it reaches along them (a terminal's track ends)
    var hitPadding = isMajor ? Math.max(DOT_HIT_PADDING, size * 0.35) : DOT_HIT_PADDING;
    var w = size + (spread || 0), h = size + (along || 0);
    if (shared) { w = Math.max(w, Math.round(size * SHARED_LONG)); h = size; }
    var box = Math.max(w, h) + hitPadding * 2;
    var dotHtml = '<span class="station-dot" style="width:' + w + 'px;height:' + h + 'px;border-radius:' + size / 2 + 'px;' +
                  'border-width:' + (isMajor ? Math.max(1.5, Math.min(2.25, size / 5)) : shared ? 1.5 : 1.25) + 'px;border-color:' + color + ';color:' + color + '"></span>';
    var B = bars ? BarsHtml(bars, size, color, isMajor ? Math.max(1.5, Math.min(2.25, size / 5)) : 1.5) : null;
    if (B) { dotHtml = B.html; box = 2 * B.r; w = h = Math.max(size * 2, bars[0].w + size); }
    else if (spread || along || (shared && angle)) dotHtml = '<span style="display:flex;transform:rotate(' + angle + 'deg)">' + dotHtml + '</span>';
    var icon = L.divIcon({
        className: 'station-dot-wrap' + (B ? ' bars' : ''),
        html: dotHtml,
        iconSize: [box, box],
    });

    var m = L.marker(location, {icon: icon, pane: 'stationDotPane', zIndexOffset: zPriority || 0}).addTo(LMap);
    m._dotLook = DotLook(size, color, isMajor, spread, angle, along, shared, bars);
    m._dotR = Math.max(w, h) / 2;          // the dot as drawn, without its hit padding
    BindHoverableStationTooltip(m, '', {sticky: false, className: 'StationTooltip', direction: 'top', offset: [0, -10], pane: 'hoverTooltipPane'}, isMajor);
    m.on('mouseover', function() {
        if (!m._tooltipBuilt) { m.setTooltipContent(BuildStationTooltip(sn, (Stations[sn] || {}).Label)); m._tooltipBuilt = true; }
        HighlightStationMarker(sn, true);
    });

    m.on('mouseout', function() { HighlightStationMarker(sn, false); });
    m.on('click', function(e) { L.DomEvent.stopPropagation(e); ShowStationPopup(sn, true); });
    StationMarkers[sn] = m;
}

var STOP_STRETCH_ZOOM = 14;          // from this zoom on a dot stretches across its lanes; further out, where stations crowd, it stays round
var BIG_STOP_PX = 28;                // a dot stretches across all its lanes up to this far; past that no wider than its platforms really are, so a station of a few platforms and very many lines stays a marker on them rather than a slab
function StopSpread(keys, on) {
    if (on.spread <= BIG_STOP_PX) return on.spread;
    var r = on.angle * Math.PI / 180, lo = Infinity, hi = -Infinity;
    keys.forEach(function(k) { var S = Stations[k]; if (!S || !S.Location) return; var p = LMap.latLngToContainerPoint(S.Location), a = p.x * Math.cos(r) + p.y * Math.sin(r); lo = Math.min(lo, a); hi = Math.max(hi, a); });
    return Math.min(on.spread, Math.max(BIG_STOP_PX, hi - lo || 0));
}

var STOP_REACH_M = 80;               // a stop's dot sits on (and stretches across) the tracks of the lines stopping there that pass this near it
var TERMINAL_REACH_M = 500;          // and reaches along over the ends of those that end this near it without passing (a terminal with concourses apart)

// The lines that stop at each platform or stop as listed (alternatives not merged): station key -> line ids
var _stopLines = null, _stopLinesReg = null;
function StopLines(k) {
    if (_stopLinesReg !== Registry) { _stopLines = {}; _stopLinesReg = Registry; (Registry || []).forEach(function(Ln) { (Ln.AllLineStations || []).forEach(function(sn) { (_stopLines[sn] || (_stopLines[sn] = [])).push(Ln.Id); }); }); }
    return _stopLines[k] || [];
}

// A stop placed on its lines as they are drawn now: the lines stopping at its platforms (keys) near ll (within reach metres; every track of each counts) give the middle of the drawn tracks, how far their lanes spread (px) and which way across they run; null when none is laid out there or they run different ways (a crossing)
var STOP_CELL_M = 400;
function StopOnLines(keys, ll, reach, way) {          // way: only the tracks running this way, [east, north]
    if (!LMap || !GlowLayoutFits()) return null;
    var ids = new Set(); keys.forEach(function(k) { StopLines(k).forEach(function(id) { ids.add(id); }); });
    var c = L.CRS.EPSG3857.project(L.latLng(ll)), R = reach / Math.cos(ll[0] * Math.PI / 180), z = LMap.getZoom(), hits = [], ends = [];
    ids.forEach(function(id) {
        var parts = GlowLayout.lines.get(id), Ly = LineLayers[id]; if (!parts || !Ly || !LMap.hasLayer(Ly)) return;
        var at = GlowPlacer(z, InterlineMode, Ly.options.weight);
        parts.forEach(function(p) {
            if (!p) return;
            if (!p._cells) { p._cells = new Map(); for (var k = 0; k < p.n; k++) { var key = Math.floor(p.x[k] / STOP_CELL_M) + ',' + Math.floor(p.y[k] / STOP_CELL_M); (p._cells.get(key) || p._cells.set(key, []).get(key)).push(k); } }          // the part's points by cell, built once
            var cx = Math.floor(c.x / STOP_CELL_M), cy = Math.floor(c.y / STOP_CELL_M), bk = -1, bd = R;
            for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (p._cells.get((cx + i) + ',' + (cy + j)) || []).forEach(function(k) { var d = Math.hypot(p.x[k] - c.x, p.y[k] - c.y); if (d < bd) { bd = d; bk = k; } });
            if (bk < 0) return;
            var h = {p: p, k: bk, d: bd, at: at};
            hits.push(h);
        });

        if (!hits.some(function(h) { return h.at === at; })) parts.forEach(function(p) {          // a line that ends near the stop without passing it (a terminal's tracks end at its concourses): the dot reaches over where it ends
            if (p) [0, p.n - 1].forEach(function(k) { var d = Math.hypot(p.x[k] - c.x, p.y[k] - c.y); if (d < TERMINAL_REACH_M / Math.cos(ll[0] * Math.PI / 180)) ends.push({p: p, k: k, d: d, at: at}); });
        });
    });

    hits = hits.concat(ends);
    if (way) hits = hits.filter(function(h) { return Math.abs(h.p.dx[h.k] * way[0] + h.p.dy[h.k] * way[1]) > 0.93; });
    if (!hits.length) return null;
    var dx = hits[0].p.dx[hits[0].k], dy = hits[0].p.dy[hits[0].k], lo = Infinity, hi = -Infinity, alo = 0, ahi = 0;
    for (var i = 0; i < hits.length; i++) if (Math.abs(hits[i].p.dx[hits[i].k] * dx + hits[i].p.dy[hits[i].k] * dy) < (ends.length ? 0.7 : 0.9)) return null;
    hits.forEach(function(h) {
        var q = h.at(h.p, h.k), a = -(q[0] - c.x) * dy + (q[1] - c.y) * dx; lo = Math.min(lo, a); hi = Math.max(hi, a);
        if (ends.length) { var b = (q[0] - c.x) * dx + (q[1] - c.y) * dy; alo = Math.min(alo, b); ahi = Math.max(ahi, b); }
    });
    var m = (lo + hi) / 2, f = (alo + ahi) / 2, mpp = 2 * Math.PI * 6378137 / (256 * Math.pow(2, z)), q = L.CRS.EPSG3857.unproject(L.point(c.x - dy * m + dx * f, c.y + dx * m + dy * f));
    return {ll: [q.lat, q.lng], spread: (hi - lo) / mpp, along: (ahi - alo) / mpp, angle: Math.atan2(-dx, -dy) * 180 / Math.PI};          // along: how far it reaches along the tracks over a terminal's track ends; angle: the way across the lanes on screen
}

function RefreshStationGroupLines(wanted) {
    if (StationGroupLineLayer) { LMap.removeLayer(StationGroupLineLayer); StationGroupLineLayer = null; }

    var finalLocation = {};
    Object.keys(wanted).forEach(function(sn) {
        var w = wanted[sn];
        (w.mergedWith || [sn]).forEach(function(memberSn) { finalLocation[memberSn] = w.location; });
    });

    var parts = [];

    // A station's platforms that stay separate dots (simplified map) are tied together with a dotted line.
    var byBase = {};
    Object.keys(finalLocation).forEach(function(sn) {
        var base = StationGroupBase(sn);
        if (base === sn) return;
        var loc = finalLocation[sn];
        var bucket = byBase[base] || (byBase[base] = []);
        if (!bucket.some(function(l) { return l[0] === loc[0] && l[1] === loc[1]; })) bucket.push(loc);
    });

    var paths = [];
    Object.keys(byBase).forEach(function(base) { if (byBase[base].length >= 2) paths.push(ShortestPathThroughPoints(byBase[base])); });
    if (paths.length && LMap.getZoom() < 18) parts.push(L.polyline(paths, {
        pane: 'stationGroupPane', color: '#475569', weight: 2.5, opacity: 0.85,
        dashArray: '1,7', lineCap: 'round', interactive: false,
    }));

    if (parts.length) StationGroupLineLayer = L.layerGroup(parts).addTo(LMap);
}

function ShortestPathThroughPoints(points) {
    if (points.length <= 2) return points;
    if (points.length > 8) return NearestNeighborPath(points);

    var best = points, bestLen = PathLength(points);
    function permute(arr, l) {
        if (l === arr.length - 1) {
            var len = PathLength(arr);
            if (len < bestLen) { bestLen = len; best = arr.slice(); }
            return;
        }

        for (var i = l; i < arr.length; i++) {
            var tmp = arr[l]; arr[l] = arr[i]; arr[i] = tmp;
            permute(arr, l + 1);
            tmp = arr[l]; arr[l] = arr[i]; arr[i] = tmp;
        }
    }

    permute(points.slice(), 0);
    return best;
}

function PathLength(path) {
    var total = 0;
    for (var i = 1; i < path.length; i++) total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    return total;
}

function NearestNeighborPath(points) {
    var remaining = points.slice();
    var path = [remaining.shift()];
    while (remaining.length) {
        var last = path[path.length - 1];
        var bestIdx = 0, bestDist = Infinity;
        remaining.forEach(function(p, idx) {
            var d = Math.hypot(p[0] - last[0], p[1] - last[1]);
            if (d < bestDist) { bestDist = d; bestIdx = idx; }
        });

        path.push(remaining.splice(bestIdx, 1)[0]);
    }

    return path;
}

// Platforms one stop may use (a pattern's Alt list): station key -> every platform of its group
var _altGroups = null, _altGroupsRegistry = null;
function AltGroupMembers(sn) {
    if (_altGroups === null || _altGroupsRegistry !== Registry) {
        _altGroups = {}; _altGroupsRegistry = Registry; var byBase = {};
        (Registry || []).forEach(function(Ln) {
            (Ln.Patterns || []).forEach(function(P) {
                (P.Alt || []).forEach(function(g) {
                    var all = new Set(g);
                    g.forEach(function(k) { (_altGroups[k] || []).forEach(function(m) { all.add(m); }); });
                    var arr = Array.from(all);
                    arr.forEach(function(k) { _altGroups[k] = arr; });
                });
            });

            // Detailed map: all platforms a line stops at are one group, joined by the connector and merged when zoomed out
            if (LineDetail === 'detailed') {
                (Ln.AllLineStations || []).forEach(function(k) {
                    if (k.indexOf(' {') === -1) return;
                    var b = StationGroupBase(k), grp = byBase[b] || (byBase[b] = []);
                    if (grp.indexOf(k) === -1) grp.push(k);
                });
            }
        });

        Object.keys(byBase).forEach(function(b) {
            var grp = byBase[b]; if (grp.length < 2) return;
            var all = new Set(grp);
            grp.forEach(function(k) { (_altGroups[k] || []).forEach(function(m) { all.add(m); }); });
            var arr = Array.from(all);
            arr.forEach(function(k) { _altGroups[k] = arr; });
        });
    }

    return _altGroups[sn] || null;
}

// With a line selected, a stop's alternative platforms still merge into one dot where they would overlap
function MergeAltDots(wanted) {
    var done = {};
    Object.keys(wanted).forEach(function(sn) {
        var grp = AltGroupMembers(sn);
        if (!grp || done[grp[0]]) return;
        done[grp[0]] = true;
        var mem = grp.filter(function(k) { return wanted[k]; });
        if (mem.length < 2) return;
        var anchor = mem.reduce(function(best, k) { return (wanted[k].size || 0) > (wanted[best].size || 0) ? k : best; }, mem[0]), w = wanted[anchor];
        mem.forEach(function(k) { delete wanted[k]; });
        wanted[anchor] = {location: MeanLocation(mem.map(function(k) { return Stations[k].Location; })), color: w.color, size: w.size, major: w.major, zPriority: w.zPriority, mergedWith: mem};
    });
}

// A multi-platform station's dot sits in their middle, snapped onto the nearest platform when the middle is off the track (side-by-side tracks keep the middle)
var PLATFORM_SNAP_M = 20;
function SnapToPlatforms(p, keys) {
    var best = null, kx = Math.cos(p[0] * Math.PI / 180);
    keys.forEach(function(k) {
        var S = Stations[k], sp = S && S.Span;
        if (!sp) return;
        for (var i = 0; i + 1 < sp.length; i++) {
            var a = sp[i], b = sp[i + 1], ax = (a[1] - p[1]) * kx, ay = a[0] - p[0], dx = (b[1] - a[1]) * kx, dy = b[0] - a[0], L2 = dx * dx + dy * dy;
            var t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0, d = Math.hypot(ax + t * dx, ay + t * dy);
            if (!best || d < best.d) best = {d: d, p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]};
        }
    });

    return best && best.d * 111320 > PLATFORM_SNAP_M ? best.p : p;
}

// An airport is a station with 'Airport': 'True' in the map data (the older 'Type': 'Airport' still counts).
var PLANE_ICON_HTML = ' <span class="PlaneIcon">' + Ico('plane', 13) + '</span>';
function IsAirport(S) { return !!S && (String(S.Airport).toLowerCase() === 'true' || S.Airport === true || S.Type === 'Airport'); }

function MeanLocation(locs) {
    return [locs.reduce(function(a, l) { return a + l[0]; }, 0) / locs.length, locs.reduce(function(a, l) { return a + l[1]; }, 0) / locs.length];
}

var STATION_PARTS_ZOOM = 15, STATION_PART_M = 120;
function CollapseStationGroups(candidates) {
    var byBase = {};
    candidates.forEach(function(c) { (byBase[StationGroupBase(c.sn)] || (byBase[StationGroupBase(c.sn)] = [])).push(c); });
    if (LineDetail === 'detailed' && LMap.getZoom() >= STATION_PARTS_ZOOM) Object.keys(byBase).forEach(function(base) {          // zoomed in, a station's halls well apart each keep a marker
        var parts = [];
        byBase[base].forEach(function(c) { var P = parts.find(function(p) { return p.some(function(o) { return TripDist(o.location, c.location) < STATION_PART_M; }); }); if (P) P.push(c); else parts.push([c]); });
        if (parts.length > 1) { delete byBase[base]; parts.forEach(function(p, i) { byBase[base + '|' + i] = p; }); }
    });

    return CollapseByBase(byBase);
}

// Several candidate dots as one: the busiest member speaks for them, placed by place(anchor)
function MergedCandidate(ms, place) {
    var anchor = ms.reduce(function(best, m) { return m.importance > best.importance ? m : best; }, ms[0]);
    return {
        sn: anchor.sn, location: place(anchor), color: anchor.color,
        size: Math.max.apply(null, ms.map(function(m) { return m.size; })),
        major: ms.some(function(m) { return m.major; }),
        importance: Math.max.apply(null, ms.map(function(m) { return m.importance; })),
        zPriority: Math.max.apply(null, ms.map(function(m) { return m.zPriority || 0; })),
        mergedWith: ms.map(function(m) { return m.sn; }),
    };
}

function CollapseByBase(byBase) {
    return Object.keys(byBase).map(function(base) {
        var ms = byBase[base];
        if (ms.length === 1) return ms[0];
        return MergedCandidate(ms, function(anchor) {          // the platforms of one detailed station: one dot, in the middle of them
            return AltGroupMembers(anchor.sn) ? SnapToPlatforms(MeanLocation(ms.map(function(m) { return m.location; })), ms.map(function(m) { return m.sn; })) : anchor.location;
        });
    });
}

// Dots that would overlap on screen become one; biggest first, each joining the earliest cluster it overlaps (found through a screen grid)
function MergeOverlappingCandidates(candidates) {
    if (candidates.length < 2) return candidates;
    var order = candidates.map(function(_, i) { return i; }).sort(function(a, b) { return candidates[b].size - candidates[a].size; });
    var cell = Math.max(1, candidates[order[0]].size * MERGE_OVERLAP_RATIO), clusters = [], grid = {};
    order.forEach(function(i) {
        var c = candidates[i], p = LMap.latLngToContainerPoint(c.location), r = c.size / 2;
        var gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell), target = -1;
        for (var dx = -1; dx <= 1; dx++)
            for (var dy = -1; dy <= 1; dy++) (grid[(gx + dx) + ',' + (gy + dy)] || []).forEach(function(k) {
                var cl = clusters[k];
                if ((target === -1 || k < target) && Math.hypot(p.x - cl.point.x, p.y - cl.point.y) <= (cl.radius + r) * MERGE_OVERLAP_RATIO) target = k;
            });

        if (target !== -1) { clusters[target].members.push(c); return; }
        (grid[gx + ',' + gy] || (grid[gx + ',' + gy] = [])).push(clusters.length);
        clusters.push({point: p, radius: r, members: [c]});
    });

    return clusters.map(function(cl) {
        if (cl.members.length === 1) return cl.members[0];
        return MergedCandidate(cl.members, function(anchor) {          // all one stop's platforms: one dot, in the middle of them
            var g0 = AltGroupMembers(anchor.sn);
            return g0 && cl.members.every(function(m) { return g0.indexOf(m.sn) !== -1; }) ? MeanLocation(cl.members.map(function(m) { return m.location; })) : anchor.location;
        });
    });
}

var ScheduleStationDots = Debounce(RefreshStationDots, 120);

var _linesByStationCache = null;
var _linesByStationCacheRegistry = null;
var _linesByStationCacheModesKey = null;

function GetLinesByStation() {
    var modesKey = LinesOffKey() + '|' + LineDetail + '|' + TravelHide;
    if (_linesByStationCache && _linesByStationCacheRegistry === Registry && _linesByStationCacheModesKey === modesKey) return _linesByStationCache;
    var linesByStation = {};
    Registry.forEach(function(Ln) {
        if (TravelHide || LineSwitchedOff(Ln)) return;
        Ln.AllLineStations.forEach(function(sn) {
            var entry = linesByStation[sn] || (linesByStation[sn] = {lines: new Set(), modes: new Set()});
            entry.lines.add(Ln.Id);
            entry.modes.add(Ln.ModeId);
        });
    });

    Object.keys(linesByStation).forEach(function(sn) {            // a stop's alternative platforms look the same: each counts the lines / modes of them all
        var grp = AltGroupMembers(sn); if (!grp) return;
        var lines = new Set(), modes = new Set();
        grp.forEach(function(k) { var e = linesByStation[k]; if (e) { e.lines.forEach(function(x) { lines.add(x); }); e.modes.forEach(function(x) { modes.add(x); }); } });
        linesByStation[sn] = {lines: lines, modes: modes};
    });

    _linesByStationCache = linesByStation;
    _linesByStationCacheRegistry = Registry;
    _linesByStationCacheModesKey = modesKey;
    return linesByStation;
}

// Alternative platforms of a stop look alike: major if any of them is
function StopIsMajor(sn) {
    var grp = AltGroupMembers(sn);
    return !!(Stations[sn] || {}).Major || (!!grp && grp.some(function(k) { return !!(Stations[k] || {}).Major; }));
}

function RefreshStationDots() {
    if (!LMap || CurrentStationPopup === '__destination__') return;

    var Focus = FocusedLine();
    var wanted = {};

    if (CurrentStationPopup) {
        var GroupKeys = SelectedStationGroup.length ? SelectedStationGroup : [CurrentStationPopup];
        var picked = [], by = GetLinesByStation();
        GroupKeys.forEach(function(sn) {
            var s = Stations[sn] || AllNodes[sn], e = by[sn], major = !!s && StopIsMajor(sn);
            if (s && s.Location) picked.push({sn: sn, location: s.Location, color: NEUTRAL_DOT_COLOR, size: e ? GetStationVisual(e.modes, major, e.lines.size).px : DotPx(DOT_SIZE), major: major, importance: e ? e.lines.size : 0, zPriority: major ? 1000 : 0});
        });
        MergeOverlappingCandidates(CollapseStationGroups(picked)).forEach(function(c) { wanted[c.sn] = c; });
    } else if (Focus) {
        Focus.AllLineStations.forEach(function(sn) {
            var s = Stations[sn];
            var majF = StopIsMajor(sn);
            if (s) wanted[sn] = {
                location: s.Location,
                color: Focus.Color,
                size: DotPx(FocusDotPx(Focus.ModeId, majF) * FOCUS_SCALE),
                major: majF,
                zPriority: majF ? 1000 : 0,
            };
        });

        MergeAltDots(wanted);
    } else if (!StationDotsHidden) {
        var bounds = LMap.getBounds().pad(0.25);
        var zoom = LMap.getZoom();
        var linesByStation = GetLinesByStation();

        var candidates = [];
        Object.keys(linesByStation).forEach(function(sn) {
            var s = Stations[sn];
            if (!s || !s.Location || !bounds.contains(s.Location)) return;
            var entry = linesByStation[sn];
            var isMajorA = StopIsMajor(sn);
            var visual = GetStationVisual(entry.modes, isMajorA, entry.lines.size);
            if (zoom < visual.revealZoom) return;
            // z-priority is driven directly by rendered size, so the biggest dots always win hover/click over smaller ones near them
            var importance = (isMajorA ? 1000000 : 0) + visual.px * 1000 + entry.lines.size;
            candidates.push({sn: sn, location: s.Location, color: NEUTRAL_DOT_COLOR, size: visual.px, importance: importance, major: isMajorA, zPriority: visual.px * 1000 + importance});
        });

        if (candidates.length > MAX_IDLE_STATION_MARKERS) {
            candidates.sort(function(a, b) { return b.importance - a.importance || a.sn.localeCompare(b.sn); });
            candidates = candidates.slice(0, MAX_IDLE_STATION_MARKERS);
        }

        candidates = MergeOverlappingCandidates(CollapseStationGroups(candidates));
        candidates.forEach(function(c) {
            wanted[c.sn] = {location: c.location, color: c.color, size: c.size, major: c.major, zPriority: c.zPriority, mergedWith: c.mergedWith};
        });
    }

    ShownStops = Object.keys(wanted); ScheduleStationNames();          // web/tools.js names them

    Object.keys(wanted).forEach(function(sn) {          // each dot on the lines stopping there as drawn now, stretched across their lanes and tracks
        var w = wanted[sn], on = StopOnLines(w.mergedWith || [sn], w.location, STOP_REACH_M);
        if (on) { w.location = on.ll; w.spread = LMap.getZoom() >= STOP_STRETCH_ZOOM ? Math.round(StopSpread(w.mergedWith || [sn], on)) : 0; w.along = Math.round(Math.min(on.along, w.size * 1.5)); w.angle = Math.round(on.angle); }          // a terminal still reaches over its track ends
        w.spread = Math.min(w.spread || 0, LMap.getZoom() >= BARS_ZOOM ? 2 * STOP_SPREAD_PX : STOP_SPREAD_PX);
        w.bars = on ? null : StationBars(w.mergedWith || [sn], w.location, w.size);
        w.shared = !Focus && LMap.getZoom() >= ROADS_ZOOM && SharedStation(sn, LMap.getZoom() < STATION_PARTS_ZOOM ? StationGroupMembers(sn) : (w.mergedWith || [sn]).filter(function(k) { return StationGroupBase(k) === StationGroupBase(sn); }));
    });

    Object.keys(StationMarkers).forEach(function(sn) {
        if (!wanted[sn]) { LMap.removeLayer(StationMarkers[sn]); delete StationMarkers[sn]; }
    });

    Object.keys(wanted).forEach(function(sn) {
        var w = wanted[sn], ex = StationMarkers[sn];
        if (ex && ex._dotLook !== DotLook(w.size, w.color, w.major, w.spread, w.angle, w.along, w.shared, w.bars)) { LMap.removeLayer(ex); delete StationMarkers[sn]; }          // a dot drawn for another view (size, colour, stretch) is drawn again

        if (!StationMarkers[sn]) MakeDotMarker(sn, w.location, w.color, w.size, w.major, w.zPriority, w.spread, w.angle, w.along, w.shared, w.bars);
        else {
            if (StationMarkers[sn].setZIndexOffset) StationMarkers[sn].setZIndexOffset(wanted[sn].zPriority);
            var cur = StationMarkers[sn].getLatLng && StationMarkers[sn].getLatLng(), wl = wanted[sn].location;
            if (cur && (Math.abs(cur.lat - wl[0]) > 1e-9 || Math.abs(cur.lng - wl[1]) > 1e-9)) StationMarkers[sn].setLatLng(wl);       // a merged dot sits between its platforms
        }
    });

    Object.keys(wanted).forEach(function(sn) { if (StationMarkers[sn]) StationMarkers[sn]._members = wanted[sn].mergedWith || [sn]; });
    RefreshStationGroupLines(wanted);
    if (HoverLine) ShowHoverStations(HoverLine);
    ScheduleLineBadges();          // the line tags keep clear of the stops as now drawn
}

var ListOpened = false;          // picking a line opened its groups in the sidebar: they close again when it is let go
function SelectLine(I) {
    if (Measure.on || (Roam && !Travel.free)) return;
    var LineEntry = Registry.find(X => X.Id === I);
    if (!LineEntry) return;
    if (LineOff(LineEntry)) return;
    if (SelectedId === I) {
        SelectedId = null;
        Reset();
        return;
    }

    SelectedId = I; ListOpened = true;
    if (CurrentStationPopup) CloseStationPopup();
    Visuals(I);
    UpdateHeader(I);
    document.querySelectorAll('[id^="Details_"]').forEach(D => D.innerHTML = "");
    RenderDetails(I);
    RefreshStationDots();

    // Selecting a line from the map opens the sidebar so its diagram is visible
    var sidebar = document.getElementById('Sidebar');
    if (IsPhone()) SetSheet('half');                                  // phones: the map above, the line's stops below
    else if (sidebar && sidebar.classList.contains('collapsed')) SetSidebarCollapsed(false);

    var detailsEl = document.getElementById('Details_' + I);
    if (detailsEl) {
        // Open the line's operator and mode groups so scrollIntoView can reach its diagram
        var opGroup = detailsEl.closest('.OpGroupBox');
        if (opGroup) opGroup.open = true;
        var modeGroup = detailsEl.closest('.GroupBox');
        if (modeGroup) modeGroup.open = true;
        detailsEl.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }

    var Ly = LineLayers[I];
    if (Ly) {
        var LyBounds = LineBoundsFor(I, Ly);
        if (LyBounds.isValid()) LMap.fitBounds(LyBounds, Object.assign(LineFitPadding(), {animate: true, duration: 1.2}));
    }
}

function ToggleMode(ModeId) {
    if (DisabledModes.has(ModeId)) {
        DisabledModes.delete(ModeId);
    } else {
        var VisibleModeIds = Object.keys(Modes).filter(M => !DisabledModes.has(M));
        if (VisibleModeIds.length <= 1) return;
        DisabledModes.add(ModeId);
    }

    if (SelectedId) {
        var SelLine = Registry.find(L => L.Id === SelectedId);
        if (SelLine && LineSwitchedOff(SelLine)) SelectedId = null;
    }

    SyncGroupSwitches();
    Reset();
    RefreshStationListings();
    SyncLinesMasterSwitch();
}

// The sidebar's Lines switch: every mode off, or every mode back on if all are off
function ToggleAllLines() {
    var anyOn = Registry.some(function(L) { return !LineSwitchedOff(L); });
    DisabledOperators.clear(); Object.keys(Modes).forEach(function(m) { if (anyOn) DisabledModes.add(m); else DisabledModes.delete(m); });
    if (SelectedId && anyOn) SelectedId = null;
    SyncGroupSwitches();
    Reset();
    RefreshStationListings();
    SyncLinesMasterSwitch();
}

// An operator's switch in the Lines list grouped by operator: all its lines off, or back on
function ToggleOperator(i) {
    var op = GroupOperators[i]; if (op === undefined) return;
    if (DisabledOperators.has(op)) DisabledOperators.delete(op);
    else { if (!Registry.some(function(L) { return L.Operator !== op && !LineSwitchedOff(L); })) return; DisabledOperators.add(op); }
    if (SelectedId) { var SelLine = Registry.find(L => L.Id === SelectedId); if (SelLine && LineSwitchedOff(SelLine)) SelectedId = null; }
    SyncGroupSwitches();
    Reset();
    RefreshStationListings();
    SyncLinesMasterSwitch();
}

// Each group's switch in the Lines list as its mode or operator now is
function SyncGroupSwitches() {
    document.querySelectorAll('.GroupBox[data-mode-group], .GroupBox[data-op-group]').forEach(function(box) {
        var m = box.getAttribute('data-mode-group'), o = box.getAttribute('data-op-group'), off = m !== null ? DisabledModes.has(m) : DisabledOperators.has(GroupOperators[o]), name = m !== null ? Modes[m].Name : GroupOperators[o];
        box.classList.toggle('mode-group-off', off);
        var sw = box.querySelector('.ModeEye');
        if (sw) { sw.classList.toggle('active', !off); sw.title = (off ? 'Show ' : 'Hide ') + name; sw.setAttribute('aria-checked', String(!off)); }
    });
}

function SyncLinesMasterSwitch() {
    var btn = document.getElementById('LinesToggleButton');
    if (!btn) return;
    var anyOn = Registry.some(function(L) { return !LineSwitchedOff(L); });
    btn.classList.toggle('active', anyOn);
    btn.title = anyOn ? 'Hide all lines' : 'Show all lines';
}

// Everything that counts or lists stations follows the mode switches.
function RefreshStationListings() {
    var stationBadge = document.getElementById('StationCountBadge');
    if (stationBadge) stationBadge.textContent = BuildAllStationGroups('').length.toLocaleString();
    RenderStationsPreview();
    var filterInput = document.getElementById('StationBrowseFilterInput');
    if (IsModalOpen('StationBrowse')) RenderStationBrowseModal(filterInput ? filterInput.value : '');
    var omni = document.getElementById('SearchInput');
    if (omni && omni.value.trim()) RenderOmniResults();
    var routeInput = document.getElementById('RouteBrowseFilterInput');
    if (IsModalOpen('RouteBrowse')) RenderRouteBrowseModal(routeInput ? routeInput.value : '');
}

function Reset() {
    SelectedId = null;
    SelectedStationKey = null;
    SelectedStationGroup = [];
    UpdateHeader(null);
    ClearStationMarkers();
    document.querySelectorAll('[id^="Details_"]').forEach(D => D.innerHTML = "");
    if (ListOpened) {
        ListOpened = false;
        if (!(document.getElementById('LineFilterInput') || {}).value) document.querySelectorAll('#ListContainer details[open]').forEach(function(d) { d.open = false; });
    }

    ForEachVisibleLine(function(L, Ly) {
        SetLayerStyle(Ly, {color: L.Color, weight: L.Weight, opacity: 1.0});
        if (Ly.setZIndex) Ly.setZIndex(L.ZIndex);
    });

    HideOtherViewLines();
    SetLaneModes(null);
    RefreshStationDots();
}

var BasemapName = 'Light';
function SwitchBasemapMark() { document.querySelectorAll('#TravelStyles button, #MapThumbs button').forEach(function(b) { var on = b.dataset.map === BasemapName; b.classList.toggle('active', on); b.setAttribute('aria-pressed', on); }); }

function SwitchBasemap(Name) {
    if (!BasemapLayers[Name]) return;
    BasemapName = Name;          // the Glow view is called Blank on its button: no map underneath
    document.body.dataset.map = Name;
    SwitchBasemapMark(); TravelUnder();
    Object.keys(BasemapLayers).forEach(function(N) {
        if (N === Name) BasemapLayers[N].addTo(LMap);
        else LMap.removeLayer(BasemapLayers[N]);
    });
    var lock = !!(window.Travel && Travel.locked); if (lock) TravelLock(false);          // the travelling zoom lock kept through the Glow view's own zooming
    SetGlowMode(Name === 'Glow');
    if (lock) { TravelLock(true); TravelView(); }
}

// A map tile that failed to load (a busy tile server, or a request cut short while the map follows a train) is asked for again a few times, rather than left blank until the zoom changes
var TILE_RETRIES = 5, BASEMAP_MAX_ZOOM = 20;          // past their own last level the tiles are enlarged, so close-set tracks (crossovers, platforms) can be told apart
function HealTiles(layer) {
    layer.on('tileerror', function(e) {
        var t = e.tile, n = (t._tries || 0) + 1; if (n > TILE_RETRIES) return;
        t._tries = n;
        setTimeout(function() { if (t.parentNode) { var u = layer.getTileUrl(e.coords); t.src = u + (u.indexOf('?') < 0 ? '?' : '&') + 'retry=' + n; } }, 500 * n);
    });
}

// The Glow view: no map underneath, dark grey, every line and station glowing, and zoom without fixed levels
var GlowMode = false, GLOW_BG = '#17191d';
function SetGlowMode(on) {
    if (on === GlowMode || !LMap) return;
    GlowMode = on;
    LMap.getContainer().classList.toggle('GlowMap', on);
    LMap.options.zoomSnap = on ? 0 : 1;          // smooth zoom here; back to whole levels for the map tiles
    LMap.options.zoomDelta = on ? 0.5 : 1;
    LMap.options.wheelPxPerZoomLevel = on ? 110 : 60;
    if (on) { LMap.scrollWheelZoom.disable(); LMap.getContainer().addEventListener('wheel', OnGlowWheel, {passive: false}); }
    else { LMap.getContainer().removeEventListener('wheel', OnGlowWheel); LMap.scrollWheelZoom.enable(); }
    if (!on && LMap.getZoom() % 1) LMap.setZoom(Math.round(LMap.getZoom()), {animate: false});
    RedrawCanvasPaths(); ScheduleLineBadges();          // the badges take the glowing colours too
}

// Lines either as they are or interlined (modes sharing a corridor laid side by side, any of them broken out route by route): on any map style, each visit starting from the same view
var InterlineMode = false, SplitModes = new Set();
function SetLineStyle(style) {
    if (!LMap) return;
    var on = style === 'interlined' || style === 'routes';
    InterlineMode = on;
    if (!SetLineStyle.hooked) { SetLineStyle.hooked = true; LMap.on('zoomend moveend', ScheduleGlowGeometry); }          // lines drawn since take their shape too
    RelayLines(SplitModes.size > 0);
    RenderSplitModes();
}

// Lines laid out again for the view now chosen: in their colours (recoloured when routes are broken out or put back), along the layout for it once worked out
function RelayLines(recolor) {
    if (recolor) ApplyLineColors();
    if (GlowLayoutFits()) { ApplyGlowGeometry(); RedrawGlowLines(); ScheduleStationDots(); }          // the lines keep their clean shape; only the lanes come and go (and the stops on them follow)
    else setTimeout(ApplyGlowGeometry, 30);
}

function InitLineStyle() {          // interlined, every local mode broken out route by route and intercity kept by mode
    SplitModes = new Set(Object.keys(ModesOrder || {}).filter(function(m) { return (Modes[m] || {}).Badge !== 'Operator'; }).map(String));
    SetLineStyle('interlined');
}

// Interlined, a mode broken out shows each of its routes in its own lane and colour; the others stay one lane in the mode's colour
function SplitRoute(e) { return InterlineMode && SplitModes.has(String(e.ModeId)); }
function LaneKey() { return InterlineMode && 'split|' + Array.from(SplitModes).sort().join('|'); }          // which lanes a layout keeps: by mode, or by route for the modes broken out
function SetModeSplit(modes, on) {          // modes broken out route by route (on) or drawn as one lane each, all at once
    modes = modes.map(String).filter(function(m) { return on !== SplitModes.has(m); });
    if (!modes.length) return;
    modes.forEach(function(m) { if (on) SplitModes.add(m); else SplitModes.delete(m); });
    RenderSplitModes();
    if (InterlineMode && LMap) RelayLines(true);
}

function RenderSplitModes() {          // how each mode's lines are coloured: all in the mode's colour, or line by line
    var box = document.getElementById('SplitModes');
    if (!box) return;
    document.getElementById('LineColors').hidden = !InterlineMode;
    if (!InterlineMode) return;
    var shown = Object.keys(ModesOrder || {}).filter(function(m) { return Registry.some(function(L) { return String(L.ModeId) === m; }); }), byLine = shown.filter(function(m) { return SplitModes.has(m); }).length;
    document.getElementById('LineColorsNow').textContent = !byLine ? 'One color' : byLine === shown.length ? 'By line' : 'Mixed';          // folded, it still says how things stand
    box.innerHTML = shown.map(function(m) {
        var md = Modes[m] || {}, name = EscapeHtml(md.Name || m), split = SplitModes.has(m);
        return '<div class="ColorRow">' + ModeTile(m, md, 13) + '<span>' + name + '</span><span class="ColorPair" role="group" aria-label="' + name + '">' +
            [['', 'One color', !split], ['1', 'By line', split]].map(function(o) { return '<button data-for="' + EscapeHtml(m) + '" data-on="' + o[0] + '" aria-pressed="' + o[2] + '"' + (o[2] ? ' class="active"' : '') + '>' + o[1] + '</button>'; }).join('') + '</span></div>';
    }).join('');
    box.onclick = function(e) {
        var b = e.target.closest('.ColorPair button'); if (!b) return;
        var id = b.dataset.for, on = b.dataset.on, top = box.parentNode.scrollTop;
        SetModeSplit([id], !!on);
        box.parentNode.scrollTop = top;
        var nb = box.querySelector('[data-for="' + CSS.escape(id) + '"][data-on="' + on + '"]'); if (nb) nb.focus({preventScroll: true});          // drawn again: the same button keeps the focus
    };
}

// A line's colour as shown: its route's own where its mode is broken out, its mode's otherwise
function ColorRegistry(R, modes) { (R || []).forEach(function(e) { if (e.ModeColor == null) e.ModeColor = e.Color; e.Color = modes ? (modes[e.ModeId] || {}).Color || e.ModeColor : SplitRoute(e) && e.RouteColor ? e.RouteColor : e.ModeColor; }); }          // modes: the simplified plan, a rough sketch, every line in its mode's colour
function ColorDataSet(k) { var D = DataSets[k], m = k === 'simple' && D.Modes; ColorRegistry(D.Fantasy, m); ColorRegistry(D.Present, m); }
function ApplyLineColors() {
    Object.keys(DataSets).forEach(ColorDataSet);
    if (!Registry || !Registry.length) return;
    ForEachVisibleLine(function(Ln, Ly) { if (Ly.options.opacity >= 1) SetLayerStyle(Ly, {color: Ln.Color}); });          // faded lines stay grey
    BuildByMode(); RefreshStationDots();
    ScheduleLineBadges();
}

// Smooth zoom in the Glow view: the map eases toward where the wheel or trackpad is taking it, every frame, keeping the spot under the cursor still; what is drawn is only rescaled meanwhile, and laid out again once it settles
var GlowWheel = {on: false, goal: 0, raf: 0, timer: 0, moved: false, mouse: null, anchor: null};
function OnGlowWheel(e) {
    if (!GlowMode || !LMap || Travel.locked) return;
    L.DomEvent.preventDefault(e); L.DomEvent.stopPropagation(e);
    var W = GlowWheel;
    if (!W.on) { LMap._stop(); W.on = true; W.moved = false; W.goal = LMap.getZoom(); W.anchor = LMap.mouseEventToLatLng(e); W.raf = requestAnimationFrame(GlowWheelStep); }
    W.mouse = LMap.mouseEventToContainerPoint(e);
    W.goal = Math.max(LMap.getMinZoom(), Math.min(LMap.getMaxZoom(), W.goal + L.DomEvent.getWheelDelta(e) * 0.006));          // a mouse notch is about half a level; a trackpad glides
    clearTimeout(W.timer); W.timer = setTimeout(GlowWheelEnd, 160);
}

function GlowWheelStep() {
    var W = GlowWheel; if (!W.on) return;
    var z = LMap.getZoom(), nz = z + (W.goal - z) * 0.28;
    if (Math.abs(W.goal - nz) < 0.002) nz = W.goal;
    if (nz !== z) {
        var center = LMap.unproject(LMap.project(W.anchor, nz).subtract(W.mouse.subtract(LMap.getSize().divideBy(2))), nz);
        if (!W.moved) { LMap._moveStart(true, false); W.moved = true; }
        LMap._move(center, nz);
        var now = performance.now();
        if (now - (W.drawn || 0) > 80) {          // the lines drawn afresh every few frames (a few milliseconds), so they stay sharp while zooming; the borders wait for the end
            W.drawn = now;
            RedrawGlowLines();
        }
    }

    W.raf = requestAnimationFrame(GlowWheelStep);
}

function GlowWheelEnd() {
    var W = GlowWheel;
    if (Math.abs(LMap.getZoom() - W.goal) > 0.002) { W.timer = setTimeout(GlowWheelEnd, 50); return; }          // still easing in
    W.on = false; cancelAnimationFrame(W.raf);
    if (W.moved) LMap._moveEnd(true);
}

function RedrawCanvasPaths() {          // the canvases draw again with or without the glow
    LMap.eachLayer(function(l) { if (l instanceof L.Path && l._renderer instanceof L.Canvas) l.redraw(); });
}

// A line colour as it glows: very dark colours are lifted so they show on the dark grey
var _glowColors = {};
function GlowColor(c) {
    if (_glowColors[c]) return _glowColors[c];
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim()), out = c;
    if (m) {          // lifted in lightness only, so a deep colour (a navy, say) glows as itself rather than turning grey
        var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1], r = parseInt(h.substr(0, 2), 16) / 255, g = parseInt(h.substr(2, 2), 16) / 255, b = parseInt(h.substr(4, 2), 16) / 255;
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn, s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
        var hue = !d ? 0 : mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
        if (l < 0.38) {
            l = 0.46 + l * 0.2; var c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(hue % 2 - 1)), o = l - c / 2;
            var rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(hue) % 6];
            out = '#' + rgb.map(function(v) { return ('0' + Math.round((v + o) * 255).toString(16)).slice(-2); }).join('');
        }
    }

    return (_glowColors[c] = out);
}

// Every canvas path glows in its own colour while the Glow view is on (drawn as the canvas redraws, not on every frame)
var LINE_ZOOM_SCALE = [11, 1.35, 0.5, 2.5];          // interlined, every line drawn thinner alike below this zoom, by this much each zoom out, down to this share of its width but never under this many pixels
function LineWidthAt(w, z) { return InterlineMode ? Math.max(Math.min(w, LINE_ZOOM_SCALE[3]), w * Math.max(LINE_ZOOM_SCALE[2], Math.min(1, Math.pow(LINE_ZOOM_SCALE[1], z - LINE_ZOOM_SCALE[0])))) : w; }

function HexRgb(c) {          // a #rrggbb or #rgb colour as [r, g, b] from 0 to 1, or null
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim()); if (!m) return null;
    var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    return [0, 2, 4].map(function(i) { return parseInt(h.substr(i, 2), 16) / 255; });
}

function Luminance(v) { return v.reduce(function(t, x, i) { return t + [0.2126, 0.7152, 0.0722][i] * (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)); }, 0); }
var LIGHT_LINE = [0.3, 0.3, 0.6, 0.6];          // a line gets a darker edge on the light maps when lighter than [0] and greyer than [1] (its brightest and dullest channels this close), or lighter than [2] whatever its colour; the edge its colour times [3]
var _lineEdges = {};
function LineEdgeColor(c) {          // the darker edge a pale or very light line is drawn with, so it shows on the light map; null for any other
    if (c in _lineEdges) return _lineEdges[c];
    var v = HexRgb(c), l = v && Luminance(v), dull = v && Math.max.apply(null, v) - Math.min.apply(null, v) < LIGHT_LINE[1];
    return (_lineEdges[c] = v && ((l > LIGHT_LINE[0] && dull) || l > LIGHT_LINE[2]) ? '#' + v.map(function(x) { return ('0' + Math.round(x * LIGHT_LINE[3] * 255).toString(16)).slice(-2); }).join('') : null);
}

function DrawCasing(ctx, layer, px) {          // the edge drawn under a line: white on the light maps when interlined, so lanes read as separate strips and a crossing line passes over the other; dark round a glowing line
    var o = layer.options; if (!o.stroke || !(o.opacity > 0) || !o.weight) return;
    var w = px ? 2 * px : GlowMode ? 2 : InterlineMode && layer._glowId ? 2 * INTERLINE_CASING_PX : 0, same = ctx._lastColor === o.color; ctx._lastColor = o.color; if (!w) return;
    ctx.save(); ctx.globalAlpha = o.opacity; ctx.lineWidth = o.weight + w; ctx.strokeStyle = GlowMode ? GLOW_BG : '#fff'; ctx.lineCap = o.lineCap; ctx.lineJoin = o.lineJoin; ctx.shadowBlur = 0;
    if (same) ctx.globalCompositeOperation = 'destination-over';          // lines of one colour drawn one after another (a lane's lines a pixel apart) go under each other's edge rather than cutting it hollow
    ctx.stroke(); ctx.restore();
}

(function() {
    var fillStroke = L.Canvas.prototype._fillStroke;
    L.Canvas.prototype._fillStroke = function(ctx, layer) {
        var o = layer.options, w0 = o.weight; if (layer._glowId && this._map) o.weight = LineWidthAt(w0, this._map.getZoom());
        try { fillLine.call(this, ctx, layer); } finally { o.weight = w0; }
    };
    var fillLine = function(ctx, layer) {
        var o = layer.options, me = this, ch = !GlowMode && o.stroke && layer._glowId && !layer._passing && this._map && this._map.getZoom() >= OWN_CASING_Z && LinePasses(layer._parts);
        if (ch) {          // its passes one at a time, each in its own white edge, so where one crosses another it passes over it rather than merging into it
            layer._passing = true;
            var path = function(rs) { ctx.beginPath(); rs.forEach(function(r) { r.forEach(function(p, i) { ctx[i ? 'lineTo' : 'moveTo'](p.x, p.y); }); }); }, R = o.weight + 2 * OWN_CASING_PX;
            try {
                ch.forEach(function(c) { path(c); ctx._lastColor = null; DrawCasing(ctx, layer, OWN_CASING_PX); fillLine.call(me, ctx, layer); });
                ctx.save(); ctx.beginPath();          // where one pass hands over to another, its edge would cut the other: the line is drawn again there, so it runs on unbroken
                ch.forEach(function(c) { var a = c[0][0], l = c[c.length - 1], b = l[l.length - 1]; [a, b].forEach(function(p) { ctx.moveTo(p.x + R, p.y); ctx.arc(p.x, p.y, R, 0, 2 * Math.PI); }); });
                ctx.clip(); path(layer._parts); fillLine.call(me, ctx, layer); ctx.restore();
            } finally { layer._passing = false; }
            return;
        }

        DrawCasing(ctx, layer);
        var edge = !GlowMode && o.stroke && layer._glowId && LineEdgeColor(o.color);
        if (edge) {          // a pale line drawn inside a darker edge of its own width, so it neither fades into the map nor crowds its neighbours
            var w0 = o.weight, e = Math.max(0.6, Math.min(1, w0 * 0.18));
            ctx.save(); ctx.globalAlpha = o.opacity; ctx.lineWidth = w0; ctx.strokeStyle = edge; ctx.lineCap = o.lineCap; ctx.lineJoin = o.lineJoin; ctx.stroke(); ctx.restore();
            o.weight = Math.max(0.5, w0 - 2 * e);
            try { return fillStroke.call(this, ctx, layer); } finally { o.weight = w0; }
        }

        if (!GlowMode || !o.stroke) return fillStroke.call(this, ctx, layer);
        var own = o.color; o.color = GlowColor(own);
        ctx.shadowColor = o.color + 'aa'; ctx.shadowBlur = Math.min(9, 3 + (o.weight || 2) * 0.8);          // a soft halo: the line itself stays crisp
        try { fillStroke.call(this, ctx, layer); } finally { o.color = own; ctx.shadowBlur = 0; ctx.shadowColor = 'transparent'; }
    };
})();

// Line geometry on every map: each line curved and cleaned (its own tracks drawn as one while they would overlap), and when interlined, different modes sharing a corridor laid side by side (lines of one mode stay together)
var GLOW_REACH_M = 900;          // another mode this near and running the same way shares the corridor
var GLOW_APART_M = 4;            // further apart than this, the side each is on is simply where it is
var GLOW_GAP_PX = [2, 1];        // between the lanes of a bundle on screen, in the Glow view (each line's casing, so the strokes sit edge to edge like one striped ribbon) and on the other maps
var OWN_CASING_PX = 1.5, OWN_CASING_Z = 16;          // a line's passes drawn apart (crossovers, other platforms) each get a white edge this wide from this zoom in, as in the tracer

// A line's drawn pieces joined end to end into passes -> the passes, or null for a single one
function LinePasses(parts) {
    if (!parts || parts.length < 2) return null;
    var near = function(a, b) { return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 1.5; }, ch = [];
    parts.forEach(function(r) { var c = ch.find(function(c) { var l = c[c.length - 1]; return near(l[l.length - 1], r[0]); }); if (c) c.push(r); else ch.push([r]); });
    return ch.length > 1 ? ch : null;
}

var INTERLINE_CASING_PX = 1;     // the white edge of each interlined line on the light maps: the gap between lanes shows as a white hairline
var GLOW_PULL = [1, 1.5];         // modes this near on screen (times the distance their strokes would touch at) are drawn as one even ribbon round their middle; this far apart, each on its own track
var GLOW_EASE_M = 80;            // lanes ease in and out over about this far along the track, so lanes change sharply at junctions however far in
var GLOW_CROSS_M = 15;           // another mode this far to one side, then this far to the other, has crossed: each side of the crossing decides its own lane
var GLOW_LOOP_M = 10000;         // where two modes part, the stretch they shared is still a loop (the outside rule) only when it turns at least 45° in this far
var GLOW_PART_M = 400;           // where two modes part, how far along the other's track is looked for which side it heads off to
var GLOW_FLIP_M = 3000;         // a lane side held for less than this along the track, between stretches on the other side, is taken for the side around it
var GlowLayout = null, _glowApplyT = null, GlowLayoutsKept = [], GLOW_LAYOUTS_KEPT = 4;          // the last few layouts, by set of lines and view

function GlowStops(e) { return (e.AllLineStations || []).map(function(k) { return Stations[k] && Stations[k].Location; }).filter(Boolean); }          // where a line stops

// Once per set of lines: each path filled in along its traced track, and at every point the lane it takes among the other modes there
function BuildGlowLayout(reg, plat) {
    var crs = L.CRS.EPSG3857, parts = [], bySig = new Map(), rank = {}, modeW = {}, stops = new Map(), STOP_CELL = 300;
    reg.forEach(function(e) { modeW[e.ModeId] = Math.max(modeW[e.ModeId] || 0, e.Weight || 3); });          // a mode's lane is as wide as its widest line
    reg.forEach(function(e) {          // every mode's stops, by cell
        var g = stops.get(e.ModeId) || stops.set(e.ModeId, new Map()).get(e.ModeId);
        (e.Stops || GlowStops(e)).forEach(function(q) { var P = crs.project(L.latLng(q[0], q[1])), c = Math.floor(P.x / STOP_CELL) + ',' + Math.floor(P.y / STOP_CELL); (g.get(c) || g.set(c, []).get(c)).push([P.x, P.y]); });
    });

    var stopsNear = function(m, x, y, r) {
        var g = stops.get(m), out = [], cx = Math.floor(x / STOP_CELL), cy = Math.floor(y / STOP_CELL); if (!g) return out;
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (g.get((cx + i) + ',' + (cy + j)) || []).forEach(function(q) { if (Math.hypot(q[0] - x, q[1] - y) <= r) out.push(q); });
        return out;
    };
    Object.keys(ModesOrder || {}).forEach(function(m, i) { rank[m] = i; });
    reg.forEach(function(e) {
        var c = e.Geometry && e.Geometry.Coords; if (!c || !c.length) return;
        var polys = Array.isArray(c[0][0]) ? c : [c];
        polys.forEach(function(pl, pi) {
            if (pl.length < 2) return;
            var sig = e.ModeId + '|' + pl.join(';');          // a pattern drawn twice (point for point) is laid out once
            var px = pl.map(function(q) { return crs.project(L.latLng(q[0], q[1])); }), len = 0;
            for (var i = 1; i < px.length; i++) len += px[i].distanceTo(px[i - 1]);
            if (bySig.has(sig)) { parts.push({id: e.Id, pi: pi, same: bySig.get(sig)}); return; }
            // the traced track itself, every vertex kept (it goes through stations and platforms exactly as traced; curves are rounded only on screen, see GlowSmooth), long gaps between vertices filled in
            var step = LineDetail === 'detailed' ? Math.max(40, Math.min(120, len / 80)) : Math.max(120, Math.min(1500, len / 80)), V = [];          // traced track: close enough that lines on neighbouring tracks find each other all along
            px.forEach(function(q) { if (!V.length || Math.hypot(q.x - V[V.length - 1][0], q.y - V[V.length - 1][1]) >= 0.5) V.push([q.x, q.y]); });
            var xs = [V[0][0]], ys = [V[0][1]], ss = [0];
            for (var j = 0; j + 1 < V.length; j++) {
                var P1 = V[j], P2 = V[j + 1], seg = Math.hypot(P2[0] - P1[0], P2[1] - P1[1]);
                for (var m = 1, cuts = Math.max(1, Math.ceil(seg / step)); m <= cuts; m++) { xs.push(P1[0] + (P2[0] - P1[0]) * m / cuts); ys.push(P1[1] + (P2[1] - P1[1]) * m / cuts); ss.push(ss[ss.length - 1] + seg / cuts); }
            }

            var p = {id: e.Id, pi: pi, mode: e.ModeId, rank: e.Rank != null ? e.Rank : rank[e.ModeId] || 0, step: step, x: Float64Array.from(xs), y: Float64Array.from(ys), s: Float64Array.from(ss), n: xs.length};
            bySig.set(sig, p); parts.push(p);
        });
    });

    var own = parts.filter(function(p) { return !p.same; }); own.forEach(function(p, i) { p.ix = i; p.all = own; });
    own.forEach(function(p) {
        // a line runs out and back along its path: where it turns round (or any hairpin) is treated as an end, so nothing reaches across it
        var n = p.n, brk = new Uint8Array(n); brk[0] = brk[n - 1] = 1;
        for (var k = 1; k < n - 1; k++) {
            var ux = p.x[k] - p.x[k - 1], uy = p.y[k] - p.y[k - 1], vx = p.x[k + 1] - p.x[k], vy = p.y[k + 1] - p.y[k], d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
            if (d && (ux * vx + uy * vy) / d < -0.5) brk[k] = 1;
        }

        p.brk = brk; p.lo = new Int32Array(n); p.hi = new Int32Array(n);
        for (var k = 0, at = 0; k < n; k++) { if (brk[k]) at = k; p.lo[k] = at; }
        for (var k = n - 1, at = n - 1; k >= 0; k--) { if (brk[k]) at = k; p.hi[k] = at; }

        p.dx = new Float32Array(n); p.dy = new Float32Array(n);          // direction along the path at each point
        var span = Math.min(p.step, 80);
        for (var k = 0, a = 0, b = 0; k < p.n; k++) {          // over a short way either way (a tight loop or corner still has a true direction), however dense the vertices are, but not past a turn-round
            while (a < k && p.s[k] - p.s[a + 1] >= span) a++;
            while (b < p.n - 1 && p.s[b] - p.s[k] < span) b++;
            a = Math.max(a, p.lo[k] === k && k > 0 ? p.lo[k - 1] : p.lo[k]); b = Math.min(b, p.hi[k] === k && k < n - 1 ? p.hi[k + 1] : p.hi[k]);
            if (a === b) { a = Math.max(0, k - 1); b = Math.min(n - 1, k + 1); }
            var dx = p.x[b] - p.x[a], dy = p.y[b] - p.y[a], l = Math.hypot(dx, dy) || 1; p.dx[k] = dx / l; p.dy[k] = dy / l;
        }
    });

    // one representative point per mode per spot: lines of one mode on one track count once, and every point knows the representative it shares
    var R = GLOW_REACH_M, SAME_M = 150, key = function(cx, cy) { return (cx + 50000) * 100000 + cy + 50000; }, grid = new Map();          // numeric cell keys: this runs for every point
    var fine = new Map();          // a finer grid, for finding a point's own mode close by
    own.forEach(function(p) {
        p.rep = new Array(p.n); p.rsg = new Int8Array(p.n);
        for (var k = 0; k < p.n; k++) {
            var best = null, bd = SAME_M, x = p.x[k], y = p.y[k], pdx = p.dx[k], pdy = p.dy[k], fx = Math.floor(x / SAME_M), fy = Math.floor(y / SAME_M);
            for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
                var list = fine.get(key(fx + i, fy + j)); if (!list) continue;
                for (var q = 0; q < list.length; q++) {          // on the same track: little to either side of it (a street over is another track), however far along
                    var o = list[q]; if (o.mode !== p.mode || Math.abs(o.dx * pdx + o.dy * pdy) < 0.9) continue;
                    var d = Math.hypot(o.x - x, o.y - y), side = Math.abs(o.dx * (y - o.y) - o.dy * (x - o.x));
                    if (o.rep !== o && o.part === p && Math.abs(p.s[k] - o.s) < 2 * d + 1) continue;          // any point of another track (or its own way back) leads to its representative; along its own way only representatives count
                    if (d < bd && side <= 20 + 0.2 * Math.sqrt(Math.max(0, d * d - side * side))) { bd = d; best = o.rep; }
                }
            }

            if (!best) {
                best = {mode: p.mode, rank: p.rank, x: x, y: y, dx: p.dx[k], dy: p.dy[k], part: p, k: k, s: p.s[k]}; best.rep = best;
                var c = key(Math.floor(x / R), Math.floor(y / R)); (grid.get(c) || grid.set(c, []).get(c)).push(best);
            }

            var f = key(fx, fy); (fine.get(f) || fine.set(f, []).get(f)).push(best.part === p && best.k === k ? best : {mode: p.mode, x: x, y: y, dx: pdx, dy: pdy, part: p, s: p.s[k], rep: best});          // every point, so a way back finds its way out however far apart the representatives are
            p.rep[k] = best; p.rsg[k] = best.dx * p.dx[k] + best.dy * p.dy[k] < 0 ? -1 : 1;
        }
    });

    var smooth = function(p, v, tau, o) {          // smoothed forward and back by distance along the track, however dense the points, starting afresh at each turn-round; v: the path's values from point o on (all of it when o is left out)
        o = o || 0; var n = v.length, f = new Float32Array(n), g = new Float32Array(n), out = new Float32Array(n);
        for (var k = 0; k < n; k++) f[k] = k > 0 && !(k > 1 && p.brk[o + k - 1]) ? f[k - 1] + (v[k] - f[k - 1]) * (1 - Math.exp(-(p.s[o + k] - p.s[o + k - 1]) / tau)) : v[k];
        for (var k = n - 1; k >= 0; k--) g[k] = k < n - 1 && !(k < n - 2 && p.brk[o + k + 1]) ? g[k + 1] + (v[k] - g[k + 1]) * (1 - Math.exp(-(p.s[o + k + 1] - p.s[o + k]) / tau)) : v[k];
        for (var k = 0; k < n; k++) out[k] = (f[k] + g[k]) / 2;
        return out;
    };

    // where a line runs along a platform it is held to its own track, so it goes down the platform's middle (the platform is drawn where it really is), easing in and out either side
    var PC = 300, pgrid = new Map();
    (plat || []).forEach(function(q) {
        var a = crs.project(L.latLng(q[0], q[1])), b = crs.project(L.latLng(q[2], q[3])), len = Math.hypot(b.x - a.x, b.y - a.y); if (!len) return;
        var P = {ax: a.x, ay: a.y, ux: (b.x - a.x) / len, uy: (b.y - a.y) / len, len: len}, seen = {};
        [[a.x, a.y], [b.x, b.y], [(a.x + b.x) / 2, (a.y + b.y) / 2]].forEach(function(c) { var kk = key(Math.floor(c[0] / PC), Math.floor(c[1] / PC)); if (!seen[kk]) { seen[kk] = 1; (pgrid.get(kk) || pgrid.set(kk, []).get(kk)).push(P); } });
    });
    own.forEach(function(p) {
        var pin = new Float32Array(p.n), any = false;
        if (pgrid.size) for (var k = 0; k + 1 < p.n; k++) {
            var cx = Math.floor((p.x[k] + p.x[k + 1]) / 2 / PC), cy = Math.floor((p.y[k] + p.y[k + 1]) / 2 / PC);
            for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (pgrid.get(key(cx + i, cy + j)) || []).forEach(function(P) {
                if (Math.abs(P.ux * p.dx[k] + P.uy * p.dy[k]) < 0.9) return;
                var t0 = (p.x[k] - P.ax) * P.ux + (p.y[k] - P.ay) * P.uy, t1 = (p.x[k + 1] - P.ax) * P.ux + (p.y[k + 1] - P.ay) * P.uy;
                var d0 = Math.abs((p.y[k] - P.ay) * P.ux - (p.x[k] - P.ax) * P.uy), d1 = Math.abs((p.y[k + 1] - P.ay) * P.ux - (p.x[k + 1] - P.ax) * P.uy);
                if (d0 > 3 || d1 > 3 || Math.max(t0, t1) < 0 || Math.min(t0, t1) > P.len) return;          // on the platform's own track, along it
                pin[k] = pin[k + 1] = 1; any = true;
            });
        }

        if (any) { var e = smooth(p, pin, 40); for (var k = 0; k < p.n; k++) pin[k] = Math.max(pin[k], Math.min(1, e[k] * 1.6)); }
        p.pin = pin;
    });

    // lines of one mode on one track are drawn on one track: each point records the way to its representative's line, and is drawn there while their strokes would overlap on screen (see GlowRings)
    own.forEach(function(p) {
        p.sx = new Float32Array(p.n); p.sy = new Float32Array(p.n); p.tw = new Int32Array(p.n).fill(-1); p.twp = new Int32Array(p.n).fill(-1);          // tw, twp: the point (and its path) of the track it is drawn on, where that is another's or its own way out
        for (var k = 0; k < p.n; k++) {
            var o = p.rep[k], P = o.part; if (P === p && Math.abs(p.s[k] - p.s[o.k]) < 2 * Math.hypot(p.x[k] - o.x, p.y[k] - o.y) + 1) continue;          // its own spot; a line that went away and came back (its other track) still joins its first pass
            p.tw[k] = o.k; p.twp[k] = P.ix;
            var bx = o.x, by = o.y, bd = Infinity;
            var q0 = o.k, q1 = o.k;          // the representative's track within reach along it, however dense its points
            while (q0 > 0 && P.s[o.k] - P.s[q0] < 2 * SAME_M) q0--;
            while (q1 < P.n - 1 && P.s[q1] - P.s[o.k] < 2 * SAME_M) q1++;
            for (var q = q0; q < q1; q++) {
                var ax = P.x[q], ay = P.y[q], dx = P.x[q + 1] - ax, dy = P.y[q + 1] - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((p.x[k] - ax) * dx + (p.y[k] - ay) * dy) / L2)) : 0;
                var cx = ax + t * dx, cy = ay + t * dy, d = Math.hypot(cx - p.x[k], cy - p.y[k]);
                if (d < bd) { bd = d; bx = cx; by = cy; }
            }

            p.sx[k] = bx - p.x[k]; p.sy[k] = by - p.y[k];
        }

        var sg = new Float32Array(p.n);          // each stretch beside its mode's track, its average distance from it (metres): the whole stretch joins that track once it is that near on screen, so a double track never half merges (see GlowRings)
        for (var k0 = 0; k0 < p.n;) {
            if (!p.sx[k0] && !p.sy[k0]) { k0++; continue; }
            var k1 = k0, tot = 0, ln = 0;
            while (k1 < p.n && (p.sx[k1] || p.sy[k1])) { var w = (p.s[Math.min(p.n - 1, k1 + 1)] - p.s[Math.max(0, k1 - 1)]) || 1; tot += Math.hypot(p.sx[k1], p.sy[k1]) * w; ln += w; k1++; }
            sg.fill(tot / ln, k0, k1);
            k0 = k1;
        }

        var last = -1;          // between stretches, the nearest stretch's distance, so the choice between one stroke and two changes smoothly along the track, never in a jump
        for (var k = 0; k < p.n; k++) { if (p.sx[k] || p.sy[k]) last = sg[k]; else if (last >= 0) sg[k] = last; }
        last = -1;
        for (var k = p.n - 1; k >= 0; k--) { if (p.sx[k] || p.sy[k]) last = sg[k]; else if (last >= 0 && !sg[k]) sg[k] = last; }
        p.sg = smooth(p, sg, 40); p.sx = smooth(p, p.sx, 40); p.sy = smooth(p, p.sy, 40);
    });

    // beside each path: every other mode alongside, its signed distance at each point (NaN where it is not)
    var modeIx = {}, modeList = [];
    own.forEach(function(p) { if (!(p.mode in modeIx)) { modeIx[p.mode] = modeList.length; modeList.push(p.mode); } });
    var bd = new Float64Array(modeList.length).fill(R), bs = new Float64Array(modeList.length), ba = new Float64Array(modeList.length), bo = new Array(modeList.length).fill(null), seen = [];          // nearest of each mode at the point being looked at (only the modes found there are reset after)
    own.forEach(function(p) {
        var per = new Map();
        for (var k = 0; k < p.n; k++) {
            var px = p.x[k], py = p.y[k], pdx = p.dx[k], pdy = p.dy[k], cx = Math.floor(px / R), cy = Math.floor(py / R);
            seen.length = 0;
            for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
                var list = grid.get(key(cx + i, cy + j)); if (!list) continue;
                for (var q = 0; q < list.length; q++) {
                    var o = list[q]; if (o.mode === p.mode || Math.abs(o.dx * pdx + o.dy * pdy) < 0.75) continue;
                    var d = Math.hypot(o.x - px, o.y - py), mi = modeIx[o.mode];
                    if (d < bd[mi]) { if (!bo[mi]) seen.push(mi); bd[mi] = d; bs[mi] = pdx * (o.y - py) - pdy * (o.x - px); ba[mi] = Math.abs(o.dx * pdx + o.dy * pdy); bo[mi] = o; }
                }
            }

            seen.sort(function(a, b) { return a - b; });
            for (var si = 0; si < seen.length; si++) {
                var mi = seen[si], o = bo[mi]; bo[mi] = null;
                var bx = o.x, by = o.y, best = Infinity, at = function(o) {          // measured to that line's track itself near its representative (the representative can be well along a bend), where it runs this way too (not a street it crosses)
                    var P = o.part, q0 = o.k, q1 = o.k, nearer = false;
                    while (q0 > 0 && P.s[o.k] - P.s[q0] < SAME_M) q0--;
                    while (q1 < P.n - 1 && P.s[q1] - P.s[o.k] < SAME_M) q1++;
                    for (var q = q0; q < q1; q++) {
                        var ax = P.x[q], ay = P.y[q], ex = P.x[q + 1] - ax, ey = P.y[q + 1] - ay, L2 = ex * ex + ey * ey; if (Math.abs(ex * pdx + ey * pdy) < 0.75 * Math.sqrt(L2)) continue;
                        var t = Math.max(0, Math.min(1, ((px - ax) * ex + (py - ay) * ey) / L2)), d = Math.hypot(ax + t * ex - px, ay + t * ey - py);
                        var c = Math.abs(ex * pdx + ey * pdy) / Math.sqrt(L2); if (d < best - 1 || (d < best + 1 && c > ba[mi])) { best = d; bx = ax + t * ex; by = ay + t * ey; ba[mi] = c; nearer = true; }          // (at a corner point both legs are as near: the one running more this way)
                    }
                    return nearer;
                };
                at(o);
                if (best > 2 * GLOW_CROSS_M) {          // that spot's track led off down another street (a loop, just past where its two ways meet): any other spot close by may be on the track that is really beside this one
                    var spots = [], X = Math.floor(px / R), Y = Math.floor(py / R);
                    for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (grid.get(key(X + i, Y + j)) || []).forEach(function(z) { if (z.mode === o.mode && z !== o && Math.abs(z.x - px) < SAME_M && Math.abs(z.y - py) < SAME_M) spots.push(z); });
                    spots.forEach(function(z) { if (at(z)) o = z; });
                }

                if (best === Infinity || Math.abs(pdx * (bx - px) + pdy * (by - py)) > 2 * GLOW_CROSS_M) { bd[mi] = R; continue; }          // its track only further along this way (it carries on past a junction) is not beside this one
                bd[mi] = best; bs[mi] = pdx * (by - py) - pdy * (bx - px);
                if (!per.has(o.mode)) per.set(o.mode, {s: new Float32Array(p.n).fill(NaN), al: new Float32Array(p.n), at: new Array(p.n), rank: o.rank, mode: o.mode});
                var f = Math.min(1, Math.max(0, (ba[mi] - 0.9) / 0.08, (25 - bd[mi]) / 15 * Math.min(1, Math.max(0, (ba[mi] - 0.75) / 0.15)))), a = per.get(o.mode);          // how alongside: a line crossing, or parting at an angle, hardly counts (on the same track it always does, unless that is a junction it turns at)
                a.s[k] = bs[mi]; a.al[k] = f * f * (3 - 2 * f); a.at[k] = o; bd[mi] = R;
            }
        }

        per.forEach(function(a) {          // short gaps closed
            for (var k = 0, last = -1; k < p.n; k++) if (!isNaN(a.s[k])) { if (last >= 0 && k - last > 1 && p.s[k] - p.s[last] <= 2 * p.step) for (var q = last + 1; q < k; q++) { a.s[q] = a.s[last]; a.al[q] = a.al[last]; } last = k; }
            for (var k = 1; k < p.n; k++) {          // round a sharp corner the two face apart for a moment: where both follow one track in and out of it, over the same length, they were together all the way round
                var k0 = k - 1; if (!(a.al[k0] > 0.9) || a.al[k] > 0.9 || Math.abs(a.s[k0]) > GLOW_APART_M || p.brk[k0]) continue;
                var k1 = k; while (k1 < p.n - 1 && !(a.al[k1] > 0.9 && !isNaN(a.s[k1])) && !p.brk[k1] && p.s[k1] - p.s[k0] < GLOW_PART_M) k1++;
                var u = a.at[k0], v = a.at[k1]; if (!(a.al[k1] > 0.9) || Math.abs(a.s[k1]) > GLOW_APART_M || !u || !v || u.part !== v.part) continue;
                var P = u.part, on = function(o, k) { return P.s[o.k] + ((p.x[k] - o.x) * o.dx + (p.y[k] - o.y) * o.dy); }, went = Math.abs(on(v, k1) - on(u, k0)), len = p.s[k1] - p.s[k0];
                if (Math.abs(went - len) > 20 + 0.1 * len) continue;
                for (var q = k; q < k1; q++) { a.s[q] = a.s[k0] + (a.s[k1] - a.s[k0]) * (p.s[q] - p.s[k0]) / len; a.al[q] = 1; if (!a.at[q]) a.at[q] = p.s[q] - p.s[k0] < len / 2 ? u : v; }
            }
        });

        p.per = per;
    });

    // Which side two modes take is decided once, by the higher-ranked of the two, and the other follows that decision, so they can never both move the same way
    var decides = function(p, a) { return p.rank < a.rank || (p.rank === a.rank && String(p.mode) < String(a.mode)); };
    var stopSide = function(p, a, k0, k1) {          // two modes on one track, beside a third mode off to one side: whichever stops at more of that mode's stops along the stretch takes the lane next to it (so a stop's lines lie together); +1 the other mode left, -1 right, 0 no telling
        var score = 0;
        p.per.forEach(function(c, m) {
            if (m === a.mode) return;
            var seen = new Set();
            for (var k = k0; k <= k1; k++) {
                if (isNaN(c.s[k]) || c.al[k] < 0.5 || Math.abs(c.s[k]) < GLOW_APART_M) continue;          // where it runs alongside on a track of its own
                var sg = c.s[k] > 0 ? 1 : -1;
                stopsNear(m, p.x[k], p.y[k], 100).forEach(function(q) {
                    if (seen.has(q)) return; seen.add(q);
                    score += sg * ((stopsNear(p.mode, q[0], q[1], 150).length ? 1 : 0) - (stopsNear(a.mode, q[0], q[1], 150).length ? 1 : 0));
                });
            }
        });

        return score > 0 ? -1 : score < 0 ? 1 : 0;
    };
    var parted = function(p, a, k, way) {          // where the other mode leaves this path at point k (way +1 onward, -1 back), the side its own track heads off to: +1 left, -1 right, 0 it does not part there
        var j = k + way, o = a.at[k]; if (j < 0 || j >= p.n || !isNaN(a.s[j]) || !o) return 0;
        for (var q = j; q >= 0 && q < p.n && Math.abs(p.s[q] - p.s[k]) < 2 * GLOW_PART_M; q += way) if (!isNaN(a.s[q])) return 0;          // only apart a little way, then alongside again: no parting
        var P = o.part, dir = (P.dx[o.k] * p.dx[k] + P.dy[o.k] * p.dy[k] > 0 ? 1 : -1) * way, q = o.k;
        while (q + dir >= 0 && q + dir < P.n && !P.brk[Math.min(q, q + dir)] && Math.abs(P.s[q + dir] - P.s[o.k]) < GLOW_PART_M) q += dir;
        if (Math.abs(P.s[q] - P.s[o.k]) < 0.9 * GLOW_PART_M) return 0;          // its line ends there (another platform at a terminus): no parting
        var c = p.dx[k] * (P.y[q] - p.y[k]) - p.dy[k] * (P.x[q] - p.x[k]);
        return Math.abs(c) > 2 * GLOW_CROSS_M ? (c > 0 ? 1 : -1) : 0;
    };
    var decide = function(p, a) {          // per point: +1 the other mode is on this path's left, -1 its right, 0 not alongside; one side for each whole stretch (one way along the line), so the lanes never weave; with each stretch's length
        var s = a.s, n = p.n, out = new Int8Array(n), lens = new Float32Array(n);
        var end = function(k, way) { return Math.abs(p.s[way > 0 ? n - 1 : 0] - p.s[k]) < GLOW_PART_M || p.brk[way > 0 ? k : k - 1]; };          // the path ends or turns round just past point k
        for (var k0 = 0; k0 < n;) {
            if (isNaN(s[k0])) { k0++; continue; }
            var k1 = k0, clear = Math.abs(s[k0]) > GLOW_CROSS_M ? (s[k0] > 0 ? 1 : -1) : 0;
            while (k1 + 1 < n && !isNaN(s[k1 + 1]) && !(p.brk[k1] && k1 > k0)) {          // a stretch ends where the other mode clearly crosses to this path's other side
                var v = s[k1 + 1], sg = Math.abs(v) > GLOW_CROSS_M ? (v > 0 ? 1 : -1) : 0;
                if (sg && clear && sg !== clear) break;
                if (sg) clear = sg;
                k1++;
            }

            var len = p.s[k1] - p.s[k0]; lens.fill(len, k0, k1 + 1);
            if (len >= Math.min(2 * p.step, 300)) {
                var tot = 0, wt = 0, ax = 0, ay = 0, turn = 0, near = 0;
                for (var k = k0; k <= k1; k++) {          // where the tracks really are, counting most where they part at either end; how far the path turns in all; and how much of it the two share one street
                    var u = Math.abs((p.s[k] - p.s[k0]) / len - 0.5) * 2, g = (1 + 3 * u * u) * ((p.s[Math.min(k1, k + 1)] - p.s[Math.max(k0, k - 1)]) || 1);
                    tot += s[k] * g; wt += g; ax += p.dx[k]; ay += p.dy[k]; if (Math.abs(s[k]) < 15) near++;
                    if (k > k0) turn += Math.atan2(p.dx[k - 1] * p.dy[k] - p.dy[k - 1] * p.dx[k], p.dx[k - 1] * p.dx[k] + p.dy[k - 1] * p.dy[k]);
                }

                var pa0 = parted(p, a, k0, -1), pa1 = parted(p, a, k1, 1), ps = (pa0 || end(k0, -1)) && (pa1 || end(k1, 1)) && pa0 + pa1, mean = tot / wt, loop = near * 2 >= k1 - k0 + 1 && Math.abs(turn) >= Math.PI / 4 * (ps ? Math.max(1, len / GLOW_LOOP_M) : 1);          // where they part, only a tight one
                var sd = loop ? ((turn > 0) === decides(p, a) ? -1 : 1)          // along one street that turns one way overall (a loop, a long curve): the lower-ranked mode on the outside all the way
                    : ps && Math.abs(mean) < 2 * GLOW_CROSS_M ? (ps > 0 ? 1 : -1)          // on one track or a pair of tracks, the side the other mode leaves to where they part, so they never cross there
                    : Math.abs(mean) > 2 * GLOW_APART_M ? (mean > 0 ? 1 : -1) : stopSide(p, a, k0, k1) || ((ax + 0.3 * ay) >= 0 ? 1 : -1);          // else where they really are; on one shared track, the one stopping with a mode alongside goes next to it, or else by which way the stretch runs
                out.fill(sd, k0, k1 + 1);
            }

            k0 = k1 + 1;
        }

        return {sd: out, len: lens};
    };

    // each spot of a mode keeps the decision of the line that runs alongside the other mode the longest there, so one line's decision holds along a whole shared stretch
    var keep = function(o, m, v, len) { var b = o.dec || (o.dec = {}), c = b[m]; if (!c || len > c.len) b[m] = {v: v, len: len}; };
    own.forEach(function(p) {
        p.per.forEach(function(a, m) {
            if (!decides(p, a)) return;
            var d = decide(p, a);
            for (var k = 0; k < p.n; k++) if (d.sd[k]) keep(p.rep[k], m, d.sd[k] * p.rsg[k], d.len[k]);
        });
    });

    // a pair's decided side at (x, y), seen along direction (dx, dy): +1 when mode Y is to the left of mode X, -1 right, 0 not known here
    var rankOf = {}, widthOf = {};
    own.forEach(function(p) { rankOf[p.mode] = p.rank; widthOf[p.mode] = modeW[p.mode] || 3; });
    var repsNear = function(x, y, dx, dy) {          // mode -> the representatives with decisions on this track near (x, y), nearest first
        var out = new Map(), cx = Math.floor(x / R), cy = Math.floor(y / R);
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) {
            var list = grid.get(key(cx + i, cy + j)); if (!list) continue;
            for (var q = 0; q < list.length; q++) {
                var o = list[q]; if (!o.dec || Math.abs(o.dx * dx + o.dy * dy) < 0.75 || Math.abs(o.dx * (y - o.y) - o.dy * (x - o.x)) > 40) continue;          // on this track, not the next street over
                var d = Math.hypot(o.x - x, o.y - y); if (d >= R) continue;
                (out.get(o.mode) || out.set(o.mode, []).get(o.mode)).push([d, o]);
            }
        }

        out.forEach(function(l) { l.sort(function(a, b) { return a[0] - b[0]; }); });
        return out;
    };
    var relAt = function(X, Y, x, y, dx, dy, near) {          // near: repsNear(x, y, dx, dy), when already gathered
        var X1 = rankOf[X] < rankOf[Y] || (rankOf[X] === rankOf[Y] && String(X) < String(Y)), D = X1 ? X : Y, O = X1 ? Y : X, best = null;
        var l = (near || repsNear(x, y, dx, dy)).get(D) || [];
        for (var i = 0; i < l.length && !best; i++) if (l[i][1].dec[O]) best = l[i][1];
        if (!best) return 0;
        var v = best.dec[O].v * (best.dx * dx + best.dy * dy < 0 ? -1 : 1);          // the other mode to the decider's left, seen along (dx, dy)
        return X1 ? v : -v;
    };

    // every spot of a mode reads each other mode alongside from that pair's one decision there, so the two always agree on who is where; where none was made, the higher-ranked keeps left along a fixed way
    own.forEach(function(p) {
        p.per.forEach(function(a, m) {
            for (var k = 0; k < p.n; k++) {
                if (isNaN(a.s[k])) continue;
                var o = p.rep[k], b = o.rel || (o.rel = {}), c = b[m], g = p.rsg[k];
                if (!c) {
                    var v = -relAt(o.mode, m, o.x, o.y, o.dx, o.dy, o.near || (o.near = repsNear(o.x, o.y, o.dx, o.dy))), gs = a.s[k] * g;          // no decision in reach (the other mode's track is further off than its spots are looked for): the side it really runs on
                    c = b[m] = {v: v || (Math.abs(gs) > GLOW_APART_M ? (gs > 0 ? -1 : 1) : (rankOf[o.mode] < rankOf[m] || (rankOf[o.mode] === rankOf[m] && String(o.mode) < String(m)) ? 1 : -1) * (o.dx > 1e-6 || (o.dx > -1e-6 && o.dy > 0) ? 1 : -1)), d: Infinity};
                }

                var d = Math.hypot(p.x[k] - o.x, p.y[k] - o.y); if (d < c.d) { c.d = d; c.s = a.s[k] * g; c.al = a.al[k]; }          // read where the spot itself is
            }
        });
    });

    // the pairs' sides at one spot can go round in a circle (C left of E, E left of D, D left of C on one double track), and two lines would then share a lane: each spot puts its modes in one order, by how many of the others are left of each, and every pair there follows it
    var seenRep = new Set();          // each spot's modes in one order left to right, so every mode there reads the same sides; where the decisions leave it open, the order just before it along the track holds (a fixed way would flip on a curve)
    own.forEach(function(p) {
        var prev = null;
        p.rep.forEach(function(o) {
            if (!o.rel) return;
            if (seenRep.has(o)) { if (o.pos) prev = o; return; } seenRep.add(o);
            var ms = [String(o.mode)].concat(Object.keys(o.rel)), n = ms.length, sc = new Array(n).fill(0); if (n < 3) return;
            var off = function(m) { return m === ms[0] ? 0 : o.rel[m].s; };          // where each mode really runs, across this spot's track
            for (var i = 0; i < n; i++) for (var j = i + 1; j < n; j++) { var d = off(ms[j]) - off(ms[i]), v = relAt(ms[i], ms[j], o.x, o.y, o.dx, o.dy, o.near) || (Math.abs(d) > GLOW_APART_M ? (d > 0 ? 1 : -1) : 0); sc[i] += v; sc[j] -= v; }          // v +1: the second left of the first; a pair with no decision in reach goes by where the two really are, never into the middle of the others
            var way = o.dx > 1e-6 || (o.dx > -1e-6 && o.dy > 0) ? 1 : -1, back = prev && prev.dx * o.dx + prev.dy * o.dy < 0 ? -1 : 1;
            var was = function(m) { return prev && prev.pos[m] != null ? back * (prev.pos[m] - prev.mid) : null; };
            var ix = ms.map(function(m, i) { return i; }).sort(function(a, b) { var pa = was(ms[a]), pb = was(ms[b]); return sc[a] - sc[b] || (pa !== null && pb !== null && pa - pb) || way * ((rankOf[ms[a]] - rankOf[ms[b]]) || (ms[a] < ms[b] ? -1 : 1)); });          // left to right; ties as just before, else as the fixed fallback has them
            o.pos = {}; o.mid = (n - 1) / 2; ix.forEach(function(i, at) { o.pos[ms[i]] = at; }); prev = o;
        });
    });
    seenRep.forEach(function(o) {          // and every mode there takes the order the highest-ranked one there settled, so all of them agree
        if (!o.pos) return;
        var ms = Object.keys(o.pos), me = String(o.mode), lead = ms.reduce(function(a, b) { return rankOf[b] < rankOf[a] || (rankOf[b] === rankOf[a] && b < a) ? b : a; }), L = o;
        if (lead !== me) { var l = (o.near || (o.near = repsNear(o.x, o.y, o.dx, o.dy))).get(lead); L = l && l[0] && l[0][1]; if (!L || !L.pos || ms.some(function(m) { return L.pos[m] == null; })) L = o; }
        var f = L.dx * o.dx + L.dy * o.dy < 0 ? -1 : 1;
        for (var m in o.rel) o.rel[m].v = f * (L.pos[m] - L.pos[me]) > 0 ? 1 : -1;          // +1: that mode is to this one's right
    });

    var ends = {}, END_M = 400, END_RUN_M = 2000;          // where each mode's lines end: on the last stretch in to a terminal, the lanes keep the order they came in with instead of weaving into the order of its platforms
    own.forEach(function(p) { (ends[p.mode] = ends[p.mode] || []).push([p.x[0], p.y[0]], [p.x[p.n - 1], p.y[p.n - 1]]); });
    var endsNear = function(p, m, k) { return Math.min(p.s[k] - p.s[0], p.s[p.n - 1] - p.s[k]) < END_M || ends[m].some(function(e) { return Math.hypot(e[0] - p.x[k], e[1] - p.y[k]) < END_M; }); };
    var Lanes = function(p, m, o, n) {          // one other mode beside path p, over its points o .. o + n - 1: which side, how far, how alongside, eased along the track
        var a = {s: new Float32Array(n).fill(NaN), r: new Float32Array(n), al: new Float32Array(n)};
        for (var i = 0; i < n; i++) { var x = p.rep[o + i], c = x.rel && x.rel[m], g = p.rsg[o + i]; if (c) { a.r[i] = c.v * g; a.s[i] = c.s * g; a.al[i] = c.al; } }
        var turns = function(a, b) { for (var q = Math.max(0, a); q <= Math.min(n - 1, b); q++) if (p.brk[o + q]) return true; return false; };          // a turn-round in between: the sides really do swap there
        for (var k0 = 0; k0 < n;) {          // a side held for only a short way, with the other side either way of it, is a stray reading: it takes the side around it, so the lanes never cross and cross back
            if (!a.r[k0]) { k0++; continue; }
            var k1 = k0; while (k1 + 1 < n && a.r[k1 + 1] && (a.r[k1 + 1] > 0) === (a.r[k0] > 0)) k1++;
            var before = k0 > 0 ? a.r[k0 - 1] : 0, after = k1 + 1 < n ? a.r[k1 + 1] : 0;
            if (before && after && (before > 0) === (after > 0) && (before > 0) !== (a.r[k0] > 0) && p.s[o + Math.min(n - 1, k1 + 1)] - p.s[o + Math.max(0, k0 - 1)] < GLOW_FLIP_M && !turns(k0 - 1, k1 + 1)) for (var q = k0; q <= k1; q++) a.r[q] = before;
            else if (!before !== !after && (before || after) * a.r[k0] < 0 && p.s[o + k1] - p.s[o + k0] < END_RUN_M && !(before ? turns(k0 - 1, k1 - 1) : turns(k0 + 1, k1 + 1)) && endsNear(p, m, o + (before ? k1 : k0))) for (var q = k0; q <= k1; q++) a.r[q] = before || after;
            k0 = k1 + 1;
        }

        var al0 = a.al.slice(), D = 2 * GLOW_EASE_M;          // a short dip where the mode is alongside, on the same side, either way of it (a curve traced point by point, its points facing apart) is still alongside
        for (var k = 0; k < n; k++) if (al0[k] < 1) {
            var b = 0, f = 0, rb = 0, rf = 0;
            for (var q = k - 1; q >= 0 && p.s[o + k] - p.s[o + q] <= D; q--) if (al0[q] > b) { b = al0[q]; rb = a.r[q]; }
            for (var q = k + 1; q < n && p.s[o + q] - p.s[o + k] <= D; q++) if (al0[q] > f) { f = al0[q]; rf = a.r[q]; }
            if (rb && rf && (rb > 0) === (rf > 0) && Math.min(b, f) > al0[k] && !turns(k - 1, k + 1)) { a.al[k] = Math.min(b, f); a.r[k] = rb; }
        }

        var s = a.s, last = NaN;          // where the mode is not alongside (or only crosses), its distance held from the nearest point where it is; each stretch where it is eased on its own, so a far reading never bleeds across a gap into a near one
        for (var k = 0; k < n; k++) if (a.al[k] < 0.3) s[k] = NaN;
        for (var k0 = 0; k0 < n;) { if (isNaN(s[k0])) { k0++; continue; } var k1 = k0; while (k1 + 1 < n && !isNaN(s[k1 + 1])) k1++; s.set(smooth(p, s.subarray(k0, k1 + 1), GLOW_EASE_M, o + k0), k0); k0 = k1 + 1; }
        for (var k = 0; k < n; k++) { if (isNaN(s[k])) s[k] = last; else last = s[k]; }
        last = NaN;
        for (var k = n - 1; k >= 0; k--) { if (isNaN(s[k])) s[k] = last; else last = s[k]; }
        return {m: m, w: widthOf[m], k0: o, s: s, r: smooth(p, a.r, GLOW_EASE_M, o), al: smooth(p, a.al, GLOW_EASE_M * 0.3, o)};          // the distance and the side ease over a longer way (so a ribbon's spacing stays even where the tracks wander), and a crossing lets go at once
    };

    // every line of a mode at one spot reads its neighbours from that spot's representative, so lines of one mode stay on top of each other; each neighbour eased in and out along the track, kept only over the stretches where it runs alongside (from point k0 of the path)
    var NB_MARGIN_M = 6 * GLOW_EASE_M;          // this far either side of where a neighbour is alongside, its easing has died away; further apart, two such stretches are kept apart
    own.forEach(function(p) {
        var live = new Map();          // other mode -> the points where it runs alongside
        for (var k = 0; k < p.n; k++) { var o = p.rep[k]; if (o.rel) for (var m in o.rel) if (o.rel[m].al > 0.01) (live.get(m) || live.set(m, []).get(m)).push(k); }
        p.nb = [];
        live.forEach(function(ks, m) {
            for (var i = 0; i < ks.length;) {
                var j = i; while (j + 1 < ks.length && (ks[j + 1] - ks[j] <= 4 || p.s[ks[j + 1]] - p.s[ks[j]] < 2 * NB_MARGIN_M)) j++;          // a few points apart (where they are sparse) counts as near too
                var k0 = Math.max(0, ks[i] - 1), k1 = Math.min(p.n - 1, ks[j] + 1);          // at least a point either side, so the lane eases off to nothing
                while (k0 > 0 && p.s[ks[i]] - p.s[k0 - 1] < NB_MARGIN_M) k0--;
                while (k1 < p.n - 1 && p.s[k1 + 1] - p.s[ks[j]] < NB_MARGIN_M) k1++;
                p.nb.push(Lanes(p, m, k0, k1 - k0 + 1));
                i = j + 1;
            }
        });
    });

    var byLine = new Map();
    parts.forEach(function(p) { if (!byLine.has(p.id)) byLine.set(p.id, []); byLine.get(p.id)[p.pi] = p.same || p; });
    return {reg: reg, detail: LineDetail, lines: byLine};
}

// A line's points in screen pixels at the map's zoom, straight from its layout: its own track, drawn on its mode's shared track while their strokes would overlap, and when interlined pushed into its lane and pulled into the bundle while the modes are close on screen
var GLOW_SAME_PX = [1.5, 2.5];        // the least a line's tracks are merged under and apart over (on screen); wider lines merge while their strokes would overlap
var GLOW_OWN_M = 2;              // on the detailed map a line's own tracks further apart than this are each drawn where they are, as the tracer shows them
var BUNDLE_PX = [10, 1.45], BUNDLE_M = [480, 100, 1.6], BUNDLE_ONE_M = [60, 120], BUNDLE_TWO_M = [25, 40];          // interlined: a corridor’s lanes together no wider than BUNDLE_PX[0] at zoom 9, growing BUNDLE_PX[1] times each zoom in, nor, three lines or more within BUNDLE_M[1] of each other on the ground, than BUNDLE_M[0] there (so a downtown loop keeps its shape zoomed out) though never narrower than BUNDLE_M[2] lanes of its widest line, so a few lines side by side still show; past that the lanes close up and overlap, every line keeping its own width
// (where lines run together each is one stripe of the bundle, never red, purple, red, purple: its own tracks up to this far apart are drawn as one, easing apart again by the second; BUNDLE_ONE_M for three lines or more, BUNDLE_TWO_M for two; zoomed in to where its tracks stand clearly apart on screen, BUNDLE_TWIN_PX, only while the other line runs on both of them, BUNDLE_BOTH_M)
var BUNDLE_TWIN_PX = [12, 16], BUNDLE_BOTH_M = [3, 8], BUNDLE_RUN = [100, 40];          // BUNDLE_RUN: how far either side a line must keep alongside (metres, or this many pixels)
function GlowPlacer(z, inter, w) {          // where a layout point is drawn at zoom z (projected metres), for lines and for the platforms and stops on them alike; -> [x, y, how far it was moved sideways into its lane, how far it is drawn on its line's other track]
    w = LineWidthAt(w || 3, z);          // lanes as wide as the lines are drawn at this zoom
    var sameLo = Math.max(GLOW_SAME_PX[0], w - 0.5), sameHi = Math.max(GLOW_SAME_PX[1], w + 0.5);          // a line's tracks are drawn as one while their strokes would overlap, and as a double track once they part
    var mpp = 2 * Math.PI * 6378137 / (256 * Math.pow(2, z));
    var ease = function(v, a, b) { var f = v <= a ? 1 : v >= b ? 0 : 1 - (v - a) / (b - a); return f * f * (3 - 2 * f); };
    var gap = GLOW_GAP_PX[GlowMode ? 0 : 1], cap = BUNDLE_PX[0] * Math.pow(BUNDLE_PX[1], z - 9), fs = [], close = 0, wide = 0;
    var widths = new Map(), widthOf = function(aw) { var v = widths.get(aw); if (v === undefined) widths.set(aw, v = LineWidthAt(aw, z)); return v; };          // each weight's width and each mode's place in the lanes, worked out once
    var laned = new Map(), lanes = function(m) { var v = laned.get(m); if (v === undefined) laned.set(m, v = !LaneModes || LaneModes.has(String(m))); return v; };
    var beside = function(p, k, a) {          // how far to the side line a is at point k: the layout measures it from the first of a line's two tracks, so on the other one it is whichever is nearer, as measured or from where this track really is
        var s = a.s[k - a.k0]; if (p.twp[k] < 0 || p.all[p.twp[k]].id !== p.id || !(p.sx[k] || p.sy[k])) return s;
        var t = s - p.sx[k] * p.dy[k] + p.sy[k] * p.dx[k]; return Math.abs(t) < Math.abs(s) / 2 ? 0 : Math.abs(t) < Math.abs(s) ? t : s;          // (round a curve that is out by a few metres: nearly on it is on it)
    };
    var spread = function(p, k) {          // the other modes alongside at point k (into fs) -> how wide the bundle is there
        var tot = w; fs.length = 0; close = 0; wide = w;
        if (inter) for (var i = 0; i < p.nb.length; i++) {          // interlined, each other mode alongside counts while it is near on screen: it takes a lane beside this one and pulls the two together (through stations too: the platforms follow the lanes)
            var a = p.nb[i], j = k - a.k0; if (j < 0 || j >= a.r.length) continue;          // only near its own stretch of this path
            var r = a.r[j]; if (!r || !lanes(a.m)) continue;
            var aw = widthOf(a.w), t = (w + aw) / 2 + gap, sj = Math.abs(beside(p, k, a)), off = sj / mpp; if (off >= t * GLOW_PULL[1]) continue;
            var f = ease(off, t * GLOW_PULL[0], t * GLOW_PULL[1]) * Math.min(1, Math.abs(r) * LANE_SWAP) * a.al[j]; if (!f) continue;
            fs.push(i, f); tot += f * (aw + gap); wide = Math.max(wide, aw); if (sj < BUNDLE_M[1]) close++;
        }

        return tot;
    };
    var shared = function(p, k, a) {          // how surely line a runs along this line's two tracks here, so they are drawn as one stripe beside it
        var run = 0, j0 = k - a.k0, reach = Math.max(BUNDLE_RUN[0], BUNDLE_RUN[1] * mpp);          // the furthest it gets from this track a little way either side: a line only crossing here does not count
        for (var d = -1; d <= 1; d += 2) for (var j = j0; j >= 0 && j < a.r.length && a.r[j]; j += d) { run = Math.max(run, Math.abs(beside(p, a.k0 + j, a))); if (Math.abs(p.s[a.k0 + j] - p.s[k]) > reach) break; }
        var by = ease(p.sg[k] / mpp, BUNDLE_TWIN_PX[0], BUNDLE_TWIN_PX[1]) * ease(run / mpp, BUNDLE_TWIN_PX[0], BUNDLE_TWIN_PX[1]); if (by === 1) return 1;
        var P = p.all[p.twp[k]], t = p.tw[k], far = Infinity;
        for (var i = 0; t >= 0 && i < P.nb.length; i++) { var b = P.nb[i], j = t - b.k0; if (b.m === a.m && j >= 0 && j < b.r.length && b.r[j]) far = Math.min(far, Math.abs(b.s[j])); }
        return Math.max(by, ease(Math.max(far, run), BUNDLE_BOTH_M[0], BUNDLE_BOTH_M[1]));
    };
    var place = function(p, k) {
        var sd = Math.hypot(p.sx[k], p.sy[k]), own = sd > GLOW_OWN_M && LineDetail === 'detailed' && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id, g = own ? 0 : sd ? ease(p.sg[k] / mpp, sameLo, sameHi) * ease(sd / mpp, sameHi, sameHi * 2.5) * (1 - p.pin[k] * (1 - ease(sd / mpp, sameLo, sameHi))) : 1, lane = 0, mid = 0, wt = 1, many = 0;          // decided by the stretch's own distance (so a stretch is all one stroke or all two), letting go only where the tracks clearly part, and each track kept on its own platform once the two are apart on screen
        var tot = spread(p, k), lim = close >= 2 ? Math.min(cap, Math.max(BUNDLE_M[0] / mpp, BUNDLE_M[2] * (wide + gap))) : cap, q = tot > lim ? lim / tot : 1;          // a crowded corridor closes its lanes up to fit
        for (var j = 0; j < fs.length; j += 2) { var a = p.nb[fs[j]], f = fs[j + 1], i = k - a.k0, r = a.r[i]; lane += r / Math.abs(r) * f * (widthOf(a.w) + gap) * q / 2; mid += beside(p, k, a) * f; wt += f; }
        if (sd && fs.length && p.twp[k] >= 0 && p.all[p.twp[k]].id === p.id) for (var j = 0; j < fs.length; j += 2) many += fs[j + 1] * shared(p, k, p.nb[fs[j]]);
        if (many) g = Math.max(g, Math.min(1, many) * ease(sd, BUNDLE_TWO_M[0], BUNDLE_TWO_M[1]), Math.min(1, Math.max(0, many - 1)) * ease(sd, BUNDLE_ONE_M[0], BUNDLE_ONE_M[1]));
        var o = mid / wt + lane * mpp, c = 0;
        for (var j = k - 1; j <= k + 1; j += 2) if (j >= 0 && j < p.n) { var ex = p.x[j] - p.x[k], ey = p.y[j] - p.y[k], el = Math.hypot(ex, ey); if (el) c = Math.max(c, Math.abs(ex * p.dx[k] + ey * p.dy[k]) / el); }
        var mo = o / Math.max(0.5, c || 1);          // at a corner point (its direction the diagonal between the tracks either side) the lane goes out to the mitre, so each lane keeps its width round the corner instead of pinching in
        return [p.x[k] + p.sx[k] * g - p.dy[k] * mo, p.y[k] + p.sy[k] * g + p.dx[k] * mo, o, g];
    };
    return function(p, k) {          // a track drawn as one with another (its own way out, or another line of its mode) is moved just as that one is, lane and all, from the nearest spot on it (its representative point can be well along the track, and a curve would be cut short)
        var q = place(p, k), t = p.tw ? p.tw[k] : -1, P = t < 0 ? null : p.all[p.twp[k]]; if (!P || !q[3]) return q;
        var r = place(P, t), g = q[3], s = P.dx[t] * p.dx[k] + P.dy[t] * p.dy[k] < 0 ? -1 : 1; r[2] *= s;
        var x = p.x[k] + p.sx[k] + r[0] - P.x[t], y = p.y[k] + p.sy[k] + r[1] - P.y[t];
        return [q[0] + (x - q[0]) * g, q[1] + (y - q[1]) * g, q[2] + (r[2] - q[2]) * g, g];
    };
}

var LANE_SWAP = 5;          // lines changing places keep their full lanes right up to the crossing: the side is eased over GLOW_EASE_M, and only the last fifth of that closes the lanes up
var LANE_EASE_PX = 8;          // lanes part and join over about this far on screen
var GLOW_SCRAP_PX = 12;           // a line's other pass shows on its own no shorter than this on screen
var GLOW_ROUND = 0.5, GLOW_CHUNK = 32;
function GlowChunks(p) {          // the box of every GLOW_CHUNK points of a part, and whether it turns round in them: worked out once
    if (p._ch) return p._ch;
    var C = GLOW_CHUNK, m = Math.ceil(p.n / C), out = p._ch = new Float64Array(m * 5);
    for (var i = 0; i < m; i++) {
        var a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, e = 0;
        for (var k = i * C, end = Math.min(p.n, k + C); k < end; k++) { var x = p.x[k], y = p.y[k]; if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y; if (p.brk[k]) e = 1; }
        out.set([a, b, c, d, e], i * 5);
    }
    return out;
}

function GlowRings(parts, z, origin, inter, w) {
    var scale = 256 * Math.pow(2, z), k1 = 0.5 / (Math.PI * 6378137), mpp = 1 / (scale * k1), gap = 1.5 * mpp, at = GlowPlacer(z, inter, w), rings = [], bounds = L.bounds([]);
    var pb = LMap.getPixelBounds(), view = [pb.min.x - origin.x - 300, pb.min.y - origin.y - 300, pb.max.x - origin.x + 300, pb.max.y - origin.y + 300];
    var W = GLOW_ROUND * Math.max(pb.max.x - pb.min.x, pb.max.y - pb.min.y), near = [pb.min.x - origin.x - W, pb.min.y - origin.y - W, pb.max.x - origin.x + W, pb.max.y - origin.y + W], farGap = GLOW_FAR_PX * mpp;          // within half a screen of the view every point in its lane; further off a rough outline, worked out again when the map is moved there (see ApplyGlowGeometry)
    GlowDetail = {z: z, min: L.point(pb.min.x - W, pb.min.y - W), max: L.point(pb.max.x + W, pb.max.y + W)};
    parts.forEach(function(p) {
        if (!p) return;
        var ring = [], hard = [], hd = [], us = [], ss = [], os = [], dp = [], cut = [], ks = [], qs = [], n = p.n, last = -Infinity;
        var ch = GlowChunks(p), C = GLOW_CHUNK, near4 = [near[0] + origin.x, near[1] + origin.y, near[2] + origin.x, near[3] + origin.y].map(function(v, i) { return i % 2 ? (0.5 - v / scale) / k1 : (v / scale - 0.5) / k1; });          // the same box in the layout's metres (y upwards)
        for (var k = 0, out = false, X = p.x, Y = p.y, PS = p.s, B = p.brk, least = Math.min(gap, farGap); k < n; k++) {
            if (k % C === 0) {          // a stretch wholly off (or wholly on) screen with no point due in it is passed over at once
                var c = k / C * 5; out = ch[c] > near4[2] || ch[c + 1] < near4[0] || ch[c + 2] > near4[1] || ch[c + 3] < near4[3];
                if (k && k + C < n && !ch[c + 4] && PS[k + C - 1] - last < (out ? farGap : gap) - 1e-6 && (out || gap <= farGap)) { k += C - 1; continue; }
            }
            var must = k === 0 || k === n - 1 || B[k], step = PS[k] - last; if (!must && step < (out ? farGap : least)) continue;          // no point due yet, wherever this one is
            var rx = scale * (k1 * X[k] + 0.5) - origin.x, ry = scale * (-k1 * Y[k] + 0.5) - origin.y, far = out || rx < near[0] || rx > near[2] || ry < near[1] || ry > near[3];
            if (!must && step < (far ? farGap : gap)) continue;          // about one point per pixel and a half, and every turn-round
            hard.push(!!must || far);          // line ends and turn-rounds are not rounded off
            last = p.s[k]; ks.push(k); qs.push(far ? [p.x[k], p.y[k], 0, 0] : at(p, k));
        }

        var dup = function(q, i) { var t = p.twp[ks[i]]; return q[3] > 0.98 && t >= 0 && p.all[t].id === p.id; };          // drawn on its own line's other pass, which draws it already (on another line's, it is still its own line's only way there)
        if (qs.every(dup)) return;
        var S = ks.map(function(k) { return p.s[k]; }); if (inter) GlowHold(p, ks, qs, hard, S, mpp);
        var o = qs.map(function(q) { return q[2]; }), fw = o.slice(), bw = o.slice(), tau = LANE_EASE_PX * mpp;          // the lane offsets eased along the line over a few pixels on screen, so lanes part and join in smooth curves at any zoom
        for (var i = 1; i < o.length; i++) if (!hard[i - 1]) fw[i] += (fw[i - 1] - o[i]) * Math.exp(-(S[i] - S[i - 1]) / tau);
        for (var i = o.length - 2; i >= 0; i--) if (!hard[i + 1]) bw[i] += (bw[i + 1] - o[i]) * Math.exp(-(S[i + 1] - S[i]) / tau);
        qs.forEach(function(q, i) {
            var k = ks[i], d = hard[i] ? 0 : (fw[i] + bw[i]) / 2 - o[i], x = q[0] - p.dy[k] * d, y = q[1] + p.dx[k] * d, pt = L.point(scale * (k1 * x + 0.5) - origin.x, scale * (-k1 * y + 0.5) - origin.y), prev = ring[ring.length - 1];
            if (prev && !hard[i] && (pt.x - prev.x) * p.dx[k] - (pt.y - prev.y) * p.dy[k] < 0) { cut[ring.length - 1].push(L.point(pt.x + p.dy[k] * (fw[i] + bw[i]) / 2 / mpp, pt.y + p.dx[k] * (fw[i] + bw[i]) / 2 / mpp)); return; }          // a lane pushed further in than a tight curve is round runs backwards there: those points go, so it turns the corner rather than looping round
            ring.push(pt); bounds.extend(pt); hd.push(hard[i]); us.push([p.dx[k], -p.dy[k]]); ss.push(S[i]); os.push((fw[i] + bw[i]) / 2 / mpp); dp.push(dup(q, i)); cut.push([]);
        });

        for (var a = 0, b; a < ring.length; a = b) {          // stretches on its own other pass are left to that pass: drawn twice, their corners rounded from opposite ends, the two would part
            while (a < ring.length && dp[a]) a++;
            for (b = a; b < ring.length && !dp[b]; b++);
            var i0 = Math.max(0, a - 1), i1 = Math.min(ring.length, b + 1), h = hd.slice(i0, i1), seg = ring.slice(i0, i1); if (seg.length < 2) continue;
            if (i0 < a && i1 > b && seg.reduce(function(t, q, j) { return j ? t + q.distanceTo(seg[j - 1]) : 0; }, 0) < GLOW_SCRAP_PX) continue;          // a scrap of its own other pass, between stretches drawn there, where this pass's rounded corner has already cut across it
            h[0] = h[0] || i0 < a; h[h.length - 1] = h[h.length - 1] || i1 > b;
            rings.push(GlowSmooth(inter ? GlowCorners(seg, h, us.slice(i0, i1), ss.slice(i0, i1), os.slice(i0, i1), mpp, cut.slice(i0, i1)) : seg, h, view));
        }
    });

    return {rings: rings, bounds: bounds};
}

// Where the layout's points are far apart on screen, a lane that moves over between two of them holds its place and moves only over the last few pixels, at the point where its neighbours change (or midway, when it cannot tell), rather than drifting across the whole gap
var LANE_HOLD_PX = 16;
function GlowHold(p, ks, qs, hard, S, mpp) {
    var E = LANE_HOLD_PX * mpp, K = [], Q = [], H = [], T = [], o = qs.map(function(q) { return q[2]; });
    var base = function(q, k) { return [q[0] + p.dy[k] * q[2], q[1] - p.dx[k] * q[2]]; };
    for (var i = 0; i < qs.length; i++) {
        K.push(ks[i]); Q.push(qs[i]); H.push(hard[i]); T.push(S[i]);
        var j = i + 1, len = S[j] - S[i]; if (j >= qs.length || hard[i] || hard[j] || len < 2 * E || Math.abs(o[j] - o[i]) < mpp) continue;
        var sa = i > 0 && Math.abs(o[i] - o[i - 1]) < mpp, sb = j + 1 < qs.length && Math.abs(o[j + 1] - o[j]) < mpp;          // which end keeps its place on its far side
        var ts = sa && !sb ? [[1 - E / len, o[i]]] : sb && !sa ? [[E / len, o[j]]] : [[0.5 - E / 2 / len, o[i]], [0.5 + E / 2 / len, o[j]]];
        var A = base(qs[i], ks[i]), B = base(qs[j], ks[j]);
        ts.forEach(function(t) {
            var k = t[0] < 0.5 ? ks[i] : ks[j], x = A[0] + (B[0] - A[0]) * t[0], y = A[1] + (B[1] - A[1]) * t[0];
            K.push(k); Q.push([x - p.dy[k] * t[1], y + p.dx[k] * t[1], t[1], qs[i][3]]); H.push(false); T.push(S[i] + len * t[0]);
        });
    }

    [[ks, K], [qs, Q], [hard, H], [S, T]].forEach(function(a) { a[0].length = 0; a[0].push.apply(a[0], a[1]); });
}

// A lane round a sharp corner: straight on, round an arc and straight off, every lane of a corridor round the same centre (outer lanes wider, inner ones tighter), rather than mitred or cutting across the bundle's middle; a curve already rounder is left as it is, unless the lane changes sides there
var LANE_CORNER_PX = [32, 10, 2, 0.25], LANE_CORNER_M = [300, 1200], LANE_ROUND_M = 40;          // a turn this tight on screen (or on the ground: a traced curve) counts as a corner; the corridor's middle rounded this wide on screen (or on the ground); a lane moving over this much is rounded, and none tighter than that; any lane this far out of the middle (one of a bundle: all its lanes round the corner together, so none cuts across another); never longer than LANE_CORNER_M[1] on the ground (zoomed out, a bend kilometres long is the track's shape, not a corner)
var LANE_CORNER_OFF_PX = 10;
function GlowCorners(P, H, U, S, O, mpp, cut) {          // cut: the corridor's middle under the points trimmed after each one
    var D = Math.min(Math.max(LANE_CORNER_PX[0] * mpp, LANE_CORNER_M[0]), LANE_CORNER_M[1]), cmin = Math.cos(Math.PI * 5 / 18), R0 = Math.max(LANE_CORNER_PX[1], LANE_ROUND_M / mpp), out = [], oh = [];
    var M = P.map(function(q, k) { return L.point(q.x - U[k][1] * O[k], q.y + U[k][0] * O[k]); });          // the corridor's middle under each point, the same for every lane of it, so all its lanes decide alike
    for (var i = 0; i < P.length; i++) {
        out.push(P[i]); oh.push(H[i]);
        var j = i; while (j + 1 < P.length && S[j + 1] - S[i] <= D && !H[j + 1]) j++;
        if (j < i + 2 && i + 2 < P.length && S[i + 1] - S[i] > LANE_CORNER_PX[0] * mpp / 2 && !H[i + 1] && !H[i + 2]) j = i + 2;          // where the points are sparse on screen (simplified lines), a corner is one point: the points either side of it
        var sw = Math.abs(O[j] - O[i]) >= LANE_CORNER_PX[2]; if (H[i] || j < i + 2 || U[i][0] * U[j][0] + U[i][1] * U[j][1] > cmin || (!sw && Math.max(Math.abs(O[i]), Math.abs(O[j])) < LANE_CORNER_PX[3])) continue;
        var a = M[i], b = M[j], ux = U[i][0], uy = U[i][1], vx = U[j][0], vy = U[j][1], cr = ux * vy - uy * vx; if (Math.abs(cr) < 0.3) continue;
        var t = ((b.x - a.x) * vy - (b.y - a.y) * vx) / cr, X = L.point(a.x + ux * t, a.y + uy * t), t2 = (b.x - X.x) * vx + (b.y - X.y) * vy;
        var ab = 1.5 * Math.hypot(b.x - a.x, b.y - a.y); if (t < 0 || t2 < 0 || t > ab || t2 > ab) continue;          // the two legs meet ahead, between the two
        var th = Math.acos(Math.max(-1, Math.min(1, ux * vx + uy * vy))), tn = Math.tan(th / 2), sg = cr > 0 ? 1 : -1, oi = sg * O[i], oj = sg * O[j];          // how far the lane is out from the corridor's middle, toward the outside of the turn, at either end
        var d = Math.min(R0 * tn, t, t2), r = d / tn, dm = Infinity;
        for (var k = i; k <= j; k++) { dm = Math.min(dm, Math.hypot(M[k].x - X.x, M[k].y - X.y)); if (k < j) cut[k].forEach(function(q) { dm = Math.min(dm, Math.hypot(q.x - X.x, q.y - X.y)); }); }
        if (sw && dm - r * (1 / Math.cos(th / 2) - 1) > LANE_CORNER_OFF_PX) continue;          // a wide curve on screen, not a corner: its own shape stays, and the lane moves over along it
        if (!sw && dm >= r * (1 / Math.cos(th / 2) - 1)) continue;          // the corridor's middle already rounder than this: every lane left as it is
        var n = cr > 0 ? [-uy, ux] : [uy, -ux], A = L.point(X.x - ux * d, X.y - uy * d), C = L.point(A.x + n[0] * r, A.y + n[1] * r), a0 = Math.atan2(A.y - C.y, A.x - C.x), m = Math.max(6, Math.ceil((r + Math.max(oi, oj, 0)) * th / 2));
        for (var k = 0; k <= m; k++) { var ang = a0 + sg * th * k / m, rr = Math.max(LANE_CORNER_PX[2], r + oi + (oj - oi) * k / m); out.push(L.point(C.x + rr * Math.cos(ang), C.y + rr * Math.sin(ang))); oh.push(false); }          // every lane round the same centre, outer lanes wider
        i = j - 1;
    }

    H.length = 0; H.push.apply(H, oh);
    return out;
}

// A drawn line rounded on screen, so its curves stay smooth at any zoom: where it is in view, filled in to a point every couple of pixels, then each point eased toward its neighbours a few pixels either way, never further than GLOW_SMOOTH_MAX_PX from where it was (line ends and turn-rounds stay put)
var GLOW_SMOOTH_MAX_PX = 0.6, GLOW_FAR_PX = 200, GlowDetail = null;          // far off screen a line keeps a point about every GLOW_FAR_PX; GlowDetail: the area last drawn in full (pixels, at its zoom)
function GlowSmooth(pts, hard, v) {
    var inV = function(q) { return q.x >= v[0] && q.x <= v[2] && q.y >= v[1] && q.y <= v[3]; }, P = [], H = [];
    for (var i = 0; i < pts.length; i++) {
        P.push(pts[i]); H.push(hard[i]);
        if (i + 1 < pts.length && (inV(pts[i]) || inV(pts[i + 1]))) {
            var a = pts[i], b = pts[i + 1], m = Math.min(600, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2.5));
            for (var j = 1; j < m; j++) { var q = L.point(a.x + (b.x - a.x) * j / m, a.y + (b.y - a.y) * j / m); P.push(q); H.push(false); }
        }
    }

    var O = P;
    for (var pass = 0; pass < 2; pass++) {
        var Q = P.slice();
        for (var i = 0; i < P.length; i++) {
            if (H[i] || !inV(P[i])) continue;
            var w = 0;          // as far either way as both sides allow, never past a line end or a turn-round
            while (w < 5 && i - w - 1 >= 0 && i + w + 1 < P.length && !H[i - w - 1] && !H[i + w + 1]) w++;
            if (!w) continue;
            var sx = 0, sy = 0;
            for (var j = -w; j <= w; j++) { sx += P[i + j].x; sy += P[i + j].y; }
            var mx = sx / (2 * w + 1) - O[i].x, my = sy / (2 * w + 1) - O[i].y, md = Math.hypot(mx, my), c = md > GLOW_SMOOTH_MAX_PX ? GLOW_SMOOTH_MAX_PX / md : 1;          // never more than GLOW_SMOOTH_MAX_PX off the traced line, so only the faceting goes and real corners, loops and junctions keep their shape
            Q[i] = L.point(O[i].x + mx * c, O[i].y + my * c);
        }

        P = Q;
    }

    return P;
}

// Installed as every line's projection: Leaflet then draws the line's clean shape (interlined or not) at every zoom it draws, mid-zoom included, and the line keeps its own coordinates
function GlowProject() {
    var parts = GlowLayout && GlowLayout.lines.get(this._glowId);
    if (!parts) return L.Polyline.prototype._project.call(this);
    var r = GlowRings(parts, this._map.getZoom(), this._map.getPixelOrigin(), InterlineMode, this.options.weight);
    this._rings = r.rings;
    if (this._bounds.isValid() && r.bounds.isValid()) { this._rawPxBounds = r.bounds; this._updateBounds(); }
}

// The layout is worked out on a background thread, so the page never freezes: the lines show as they are meanwhile and take their clean shape when it is ready
var GlowWorker = null, GlowPending = null;
function GlowWorkerSource() {
    return ['var GLOW_REACH_M = ' + GLOW_REACH_M + ', GLOW_APART_M = ' + GLOW_APART_M + ', GLOW_EASE_M = ' + GLOW_EASE_M + ', GLOW_CROSS_M = ' + GLOW_CROSS_M + ', GLOW_FLIP_M = ' + GLOW_FLIP_M + ', GLOW_PART_M = ' + GLOW_PART_M + ', GLOW_LOOP_M = ' + GLOW_LOOP_M + ', ModesOrder = {}, LineDetail = "";',
        'function P(x, y) { return {x: x, y: y, distanceTo: function(o) { return Math.hypot(o.x - x, o.y - y); }}; }',
        'var L = {latLng: function(a, b) { return {lat: a, lng: b}; }, CRS: {EPSG3857: {project: function(ll) { var d = Math.PI / 180, lat = Math.max(Math.min(85.0511287798, ll.lat), -85.0511287798), s = Math.sin(lat * d); return P(6378137 * ll.lng * d, 6378137 * Math.log((1 + s) / (1 - s)) / 2); }}}};',          // Web Mercator, as Leaflet projects it
        BuildGlowLayout.toString(),
        'onmessage = function(e) { ModesOrder = e.data.modes; LineDetail = e.data.detail; var out = BuildGlowLayout(e.data.reg, e.data.plat), parts = [], ix = new Map(), lines = [], bufs = [];',
        '  out.lines.forEach(function(ps, id) { lines.push([id, ps.map(function(p) { if (!p) return -1; if (!ix.has(p)) { ix.set(p, parts.length); var nb = new Float32Array(3 * p.nb.reduce(function(t, a) { return t + a.s.length; }, 0)), at = 0, q = {n: p.n, x: p.x, y: p.y, s: p.s, brk: p.brk, dx: p.dx, dy: p.dy, sx: p.sx, sy: p.sy, sg: p.sg, pin: p.pin, tw: p.tw, twp: p.twp, ix: p.ix, id: p.id, nbAll: nb, nb: p.nb.map(function(a) { var o = at; [a.s, a.r, a.al].forEach(function(v) { nb.set(v, at); at += v.length; }); return {m: a.m, w: a.w, k0: a.k0, o: o, n: a.s.length}; })}; parts.push(q); [q.x, q.y, q.s, q.brk, q.dx, q.dy, q.sx, q.sy, q.sg, q.pin, q.tw, q.twp, nb].forEach(function(a) { bufs.push(a.buffer); }); } return ix.get(p); })]); });',
        '  postMessage({job: e.data.job, parts: parts, lines: lines}, bufs); };'].join('\n');
}

function GlowLayoutFits() { return !!GlowLayout && GlowLayout.reg === Registry && GlowLayout.detail === LineDetail && GlowLayout.routes === LaneKey(); }
function RequestGlowLayout() {
    var reg = Registry, detail = LineDetail, routes = LaneKey();
    if (GlowPending && GlowPending.reg === reg && GlowPending.detail === detail && GlowPending.routes === routes) return;
    var kept = GlowLayoutsKept.find(function(l) { return l.reg === reg && l.detail === detail && l.routes === routes; });          // laid out before (switching back and forth between views): used again at once
    if (kept) { GlowPending = null; GlowLayout = kept; ApplyGlowGeometry(); ScheduleStationDots(); return; }
    var order = {}; Object.keys(ModesOrder || {}).forEach(function(m, i) { order[m] = i; });
    var lanes = reg.map(function(e, i) { var split = SplitRoute(e); return {Id: e.Id, ModeId: split ? e.Id : e.ModeId, Rank: routes ? (order[e.ModeId] || 0) * 100000 + (split ? i + 1 : 0) : null, Weight: e.Weight, Geometry: e.Geometry && {Coords: e.Geometry.Coords}, Stops: GlowStops(e)}; });          // the lanes are kept by mode, or by line for a mode broken out (ranked by mode, then as listed)
    var job = {reg: reg, detail: detail, routes: routes, id: (GlowPending ? GlowPending.id : 0) + 1}, done = function(layout) {
        if (GlowPending !== job) return;          // a newer set of lines was asked for meanwhile
        GlowPending = null; GlowLayout = layout; layout.reg = reg; layout.routes = routes;
        GlowLayoutsKept = [layout].concat(GlowLayoutsKept.filter(function(l) { return l.reg !== reg || l.detail !== detail || l.routes !== routes; })).slice(0, GLOW_LAYOUTS_KEPT);
        ApplyGlowGeometry(); ScheduleStationDots();          // stops and platforms move onto the lines as now drawn
    };

    GlowPending = job;
    try { GlowWorker = GlowWorker || new Worker(URL.createObjectURL(new Blob([GlowWorkerSource()], {type: 'text/javascript'}))); }
    catch (e) { GlowWorker = false; }
    var plat = [];          // every platform's track, as [lat, lng, lat, lng]
    Object.keys(Stations || {}).forEach(function(k) { var sp = Stations[k] && Stations[k].Span; if (sp && sp.length === 2 && sp[0] && sp[1]) plat.push([sp[0][0], sp[0][1], sp[1][0], sp[1][1]]); });
    if (!GlowWorker) { setTimeout(function() { done(BuildGlowLayout(lanes, plat)); }, 0); return; }          // no background threads here: worked out on the page instead
    GlowWorker.onmessage = function(e) {
        if (e.data.job !== job.id) return;
        var all = []; e.data.parts.forEach(function(q) { all[q.ix] = q; q.all = all; q.nb.forEach(function(a) { var v = function(i) { return q.nbAll.subarray(a.o + i * a.n, a.o + (i + 1) * a.n); }; a.s = v(0); a.r = v(1); a.al = v(2); }); });          // each line's neighbours come packed in one buffer: views onto it
        var lines = new Map(e.data.lines.map(function(l) { return [l[0], l[1].map(function(i) { return i < 0 ? null : e.data.parts[i]; })]; }));
        done({reg: reg, detail: detail, lines: lines});
    };

    GlowWorker.onerror = function(ev) { ev.preventDefault(); GlowWorker = false; done(BuildGlowLayout(lanes, plat)); };
    GlowWorker.postMessage({job: job.id, detail: detail, plat: plat, modes: Object.keys(ModesOrder || {}).reduce(function(o, m) { o[m] = 1; return o; }, {}),
        reg: lanes});
}

function ApplyGlowGeometry() {
    if (!LMap) return;
    if (!GlowLayoutFits()) { RequestGlowLayout(); return; }
    var fresh = ApplyGlowGeometry.drawn !== GlowLayout;          // a new layout reshapes the lines already drawn too, as it moves their stops
    var pb = LMap.getPixelBounds(), D = GlowDetail;
    if (D && D.z === LMap.getZoom() && (pb.min.x < D.min.x || pb.min.y < D.min.y || pb.max.x > D.max.x || pb.max.y > D.max.y)) fresh = true;          // moved beyond the area drawn in full
    GlowLayout.lines.forEach(function(parts, id) { var Ly = LineLayers[id]; if (Ly && Ly._project !== GlowProject) { Ly._glowId = id; Ly._project = GlowProject; fresh = true; } });
    ApplyGlowGeometry.drawn = GlowLayout;
    if (fresh) RedrawGlowLines();
}

function ScheduleGlowGeometry() { clearTimeout(_glowApplyT); _glowApplyT = setTimeout(ApplyGlowGeometry, 30); }

function RedrawGlowLines() {          // every line canvas projects its lines at this zoom first, then draws them; a plain reset would draw the last zoom's shapes
    Object.values(LMap._layers).forEach(function(l) {
        if (!(l instanceof L.Canvas)) return;
        for (var id in l._layers) l._layers[id]._project();
        l._update(); l._updateTransform(l._center, l._zoom);
    });

    ScheduleLineBadges();
}

// Line badges: each line's short name on a tag of its colour, set along it every so often as transit maps label their lines; lines running side by side share one row of tags, in their lane order
var BADGE_MIN_ZOOM = 10, BADGE_SAME_PX = 480, BADGE_STEP_PX = 40, BADGE_FILL_PX = 10, BADGE_END_PX = [34, 50, 70, 90, 115, 140], BADGE_EDGE_PX = 30, BADGE_BESIDE_PX = 32, BADGE_END_GAP = [420, 0.5], BADGE_HUB_PX = 50, BADGE_ON_MAX_W = 10, BADGE_HUB_LINES = 5, BADGE_MIN_SPAN_PX = 80, BADGE_SAME_VIEW = 0.7, BADGE_MAX = 80, BADGE_GROUP_MAX = 3, BADGE_ALL_ZOOM = 14, BADGE_BUSY_SKIP_PX = 75, LineBadges = null, _badgeT = null;          // one tag at least SAME apart from itself; tried every STEP along a line, and first these far in from its ends
function BadgeText(Ln) {          // a number if it has one (509 Harbourfront Streetcar), the name without "Line", or the initials of a long one
    if (Ln.Short) return Ln.Short;          // chosen in the tracer
    var n = String(Ln.Name || '').trim(), num = /^(\d+[A-Za-z]?)\b/.exec(n);
    if (num) return num[1];
    n = n.replace(/\s+line$/i, '');
    if (n.length <= 14) return n;
    return n.split(/[\s\-\/]+/).filter(function(w) { return /^[A-Za-z]/.test(w) && !/^(of|the|and|de|del|la|le)$/i.test(w); }).map(function(w) { return w[0].toUpperCase(); }).join('');
}

// What a line's tag says: its own short name, or for a mode badged by operator (Badge: 'Operator', as intercity and high-speed rail are) the operator, one tag for all its routes
function BadgeOf(Ln) {
    var md = Modes[Ln.ModeId] || {};
    if (md.Badge === 'Operator' && !SplitRoute(Ln)) return {key: 'op|' + Ln.Operator, text: Ln.Operator, color: Ln.Color, title: Ln.Operator + ' · ' + (md.Name || Ln.ModeName || ''), id: null};
    return {key: 'ln|' + BadgeText(Ln) + '|' + Ln.Color, text: BadgeText(Ln), color: Ln.Color, title: Ln.Operator + ' · ' + Ln.Name, id: Ln.Id};
}

function BadgeInk(c) {          // white or near-black, whichever reads on the colour
    var v = HexRgb(c); return v && Luminance(v) > 0.4 ? '#111827' : '#fff';
}

function ScheduleLineBadges() { clearTimeout(_badgeT); _badgeT = setTimeout(RefreshLineBadges, 80); }
function RefreshLineBadges() {
    if (!LMap) return;
    if (!LineBadges) {
        LMap.createPane('lineBadgePane').style.zIndex = 1050;
        LineBadges = L.layerGroup().addTo(LMap);
        LMap.on('moveend zoomend', ScheduleLineBadges);
    }

    LineBadges.clearLayers(); BadgeBoxes = []; ScheduleStationNames();
    if (LMap.getZoom() < BADGE_MIN_ZOOM) return;
    var o = LMap.containerPointToLayerPoint([0, 0]), size = LMap.getSize(), CELL = 24, grid = new Map(), lines = [];
    var inView = function(x, y, m) { return x >= -m && y >= -m && x <= size.x + m && y <= size.y + m; };
    var collect = function(me, Ly) {          // a line's stretches on or near the screen, filled in to a point every few pixels
        var keep = function(pts) { if (pts.length < 2) return; pts.forEach(function(q, i) { if (!inView(q.x, q.y, 40)) return; var k = Math.floor(q.x / CELL) + ',' + Math.floor(q.y / CELL); (grid.get(k) || grid.set(k, []).get(k)).push({line: me, pts: pts, i: i}); }); me.rings.push(pts); };
        Ly._rings.forEach(function(r) {          // only its stretches on or near the screen, filled in to a point every few pixels (a stretch running off screen ends there, and is no line end)
            var pts = [];
            for (var i = 0; i < r.length; i++) {
                var x = r[i].x - o.x, y = r[i].y - o.y, prev = pts[pts.length - 1], nxt = r[i + 1];
                if (!inView(x, y, 60) && !(prev && inView(prev.x, prev.y, 60)) && !(nxt && inView(nxt.x - o.x, nxt.y - o.y, 60))) { keep(pts); pts = []; continue; }
                if (prev) for (var d = Math.hypot(x - prev.x, y - prev.y), n = Math.ceil(d / BADGE_FILL_PX), j = 1; j < n; j++) pts.push({x: prev.x + (x - prev.x) * j / n, y: prev.y + (y - prev.y) * j / n});
                pts.push({x: x, y: y});
            }

            keep(pts);
        });
    };
    ForEachVisibleLine(function(Ln, Ly) {          // every line drawn in full, as points on screen a few pixels apart
        if (!LMap.hasLayer(Ly) || !(Ly.options.opacity >= 1) || !Ly._rings) return;
        var pb = Ly._pxBounds; if (pb && (pb.max.x - o.x < -60 || pb.min.x - o.x > size.x + 60 || pb.max.y - o.y < -60 || pb.min.y - o.y > size.y + 60)) return;          // wholly off screen
        if (pb && Math.hypot(pb.max.x - pb.min.x, pb.max.y - pb.min.y) < BADGE_MIN_SPAN_PX) return;          // too small on screen at this zoom to be worth a tag (an airport people mover, zoomed out)
        var me = {Ln: Ln, tag: BadgeOf(Ln), w: Ly.options.weight || 3, rings: [], span: pb ? Math.hypot(pb.max.x - pb.min.x, pb.max.y - pb.min.y) : Infinity};
        collect(me, Ly);
        if (me.rings.length) lines.push(me);
    });
    [Trip.layer, Roam && Roam.layer].forEach(function(T) { if (T) T.eachLayer(function(Ly) { if (Ly._rings) collect({tag: {key: '__trip'}, w: Ly.options.weight || 3, rings: []}, Ly); }); });          // the trip's own route: no tag over it

    var dir = function(pts, i) { var a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 3)], l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return {x: (b.x - a.x) / l, y: (b.y - a.y) / l}; };
    var dots = new Map();          // the stops on screen (each with how far its dot reaches), by cell
    Object.keys(StationMarkers).forEach(function(k) { var m = StationMarkers[k]; if (m && m.getLatLng) { var p = LMap.latLngToContainerPoint(m.getLatLng()), ic = m.options.icon && m.options.icon.options.iconSize; p.r = m._dotR != null ? m._dotR : ic ? Math.max(ic[0], ic[1]) / 2 : 0; if (inView(p.x, p.y, 10 + p.r)) { var c = Math.floor(p.x / CELL) + ',' + Math.floor(p.y / CELL); (dots.get(c) || dots.set(c, []).get(c)).push(p); } } });
    ForEachDestinationMarker(function(cat, name, l) {          // and the places
        if (!l.on || !LMap.hasLayer(l.marker)) return;
        var p = LMap.latLngToContainerPoint(l.marker.getLatLng()); p.x += l.shift; p.y -= l.shift; p.r = l.r;
        if (inView(p.x, p.y, 20)) { var c = Math.floor(p.x / CELL) + ',' + Math.floor(p.y / CELL); (dots.get(c) || dots.set(c, []).get(c)).push(p); }
    });
    var dotIn = function(b, m) {
        for (var gx = Math.floor((b[0] - m) / CELL) - 2; gx <= Math.floor((b[2] + m) / CELL) + 2; gx++) for (var gy = Math.floor((b[1] - m) / CELL) - 2; gy <= Math.floor((b[3] + m) / CELL) + 2; gy++) if ((dots.get(gx + ',' + gy) || []).some(function(p) { var e = m + p.r; return p.x > b[0] - e && p.x < b[2] + e && p.y > b[1] - e && p.y < b[3] + e; })) return true;
        return false;
    };
    var same = Math.max(BADGE_SAME_PX, BADGE_SAME_VIEW * Math.hypot(size.x, size.y));          // one tag this far from itself at least: more of the screen on a bigger one
    var gap = function(A, t, end) { return end ? Math.max(BADGE_END_GAP[0], same * BADGE_END_GAP[1]) : same * (t.id ? 1 : 2); };          // an operator's tag twice as far; at a line's end, telling where it goes, half as far, so a line with several branches is not named over and over
    var z = LMap.getZoom(), cap = z >= BADGE_ALL_ZOOM ? Infinity : BADGE_GROUP_MAX + 2 * Math.max(0, Math.floor(z) - 12);          // zoomed in there is room to name every line on a shared track
    var boxes = PanelBoxes(), count = 0, placed = {};          // each tag's spots so far, so one tag (an operator's, say) is not repeated close by
    lines.sort(function(a, b) { return b.w - a.w || (b.Ln.ZIndex || 0) - (a.Ln.ZIndex || 0); });          // the widest lines are labelled first
    var ends = [], along = [];          // where a tag may go: first a little way in from each end of a line in view (where it is told apart from the rest), then anywhere along it
    lines.forEach(function(A) {
        A.rings.forEach(function(pts) {
            var n = pts.length, tips = [[0, 1], [n - 1, -1]];
            for (var i = 4; i < n - 4; i++) { var u = dir(pts, i - 3), v = dir(pts, i + 3); if (u.x * v.x + u.y * v.y < -0.6) { tips.push([i, 1], [i, -1]); i += 8; } }          // a route drawn out and back turns round at its far end
            tips.forEach(function(t) {
                var T = pts[t[0]], others = new Set(); if (!inView(T.x, T.y, -BADGE_EDGE_PX)) return;
                for (var cx = Math.floor((T.x - BADGE_HUB_PX) / CELL); cx <= Math.floor((T.x + BADGE_HUB_PX) / CELL); cx++) for (var cy = Math.floor((T.y - BADGE_HUB_PX) / CELL); cy <= Math.floor((T.y + BADGE_HUB_PX) / CELL); cy++) (grid.get(cx + ',' + cy) || []).forEach(function(h) { if (h.line !== A && h.line.tag.key !== A.tag.key) others.add(h.line.tag.key); });
                if (others.size >= BADGE_HUB_LINES) return;          // an end at a hub, where many lines meet, tells little: the line's other end is named instead
                for (var i = t[0], run = 0, k = 0; i + t[1] >= 0 && i + t[1] < n && k < BADGE_END_PX.length; i += t[1]) {
                    run += Math.hypot(pts[i + t[1]].x - pts[i].x, pts[i + t[1]].y - pts[i].y);
                    if (run >= BADGE_END_PX[k]) { ends.push({A: A, pts: pts, i: i + t[1], end: true}); k++; }
                }
            });
            for (var i = 1, run = 0; i < n; i++) { run += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y); if (run >= BADGE_STEP_PX) { along.push({A: A, pts: pts, i: i}); run = 0; } }
        });
    });

    ends.concat(along).forEach(function(cand) {
        if (count >= BADGE_MAX) return;
        var A = cand.A, pts = cand.pts, P = pts[cand.i]; if (!inView(P.x, P.y, -BADGE_EDGE_PX)) return;
        if (A.busy && A.busy.pts === pts && Math.abs(cand.i - A.busy.i) * BADGE_FILL_PX < BADGE_BUSY_SKIP_PX) return;          // just found busy a little way back: still busy
        var far = gap(A, A.tag, cand.end);          // its own tag already close by: nothing more to work out here
        if ((placed[A.tag.key] || []).some(function(q) { return Math.hypot(q.x - P.x, q.y - P.y) < far; }) || boxes.some(function(b) { return P.x > b[0] && P.x < b[2] && P.y > b[1] && P.y < b[3]; })) return;          // or under a tag already placed
        var d = dir(pts, cand.i), near = new Map();
        near.set(A, {line: A, x: P.x, y: P.y});
        for (var cx = Math.floor(P.x / CELL) - 1; cx <= Math.floor(P.x / CELL) + 1; cx++) for (var cy = Math.floor(P.y / CELL) - 1; cy <= Math.floor(P.y / CELL) + 1; cy++) (grid.get(cx + ',' + cy) || []).forEach(function(h) {          // the other lines alongside here, running the same way
            if (h.line === A || !h.line.Ln) return;
            var D = Math.hypot(h.pts[h.i].x - P.x, h.pts[h.i].y - P.y); if (D > (A.w + h.line.w) / 2 + 3) return;
            var e = dir(h.pts, h.i); if (Math.abs(e.x * d.x + e.y * d.y) < 0.85) return;
            var c = near.get(h.line); if (!c || D < c.D) near.set(h.line, {line: h.line, x: h.pts[h.i].x, y: h.pts[h.i].y, D: D});
        });
        var group = Array.from(near.values());          // the tags side by side in a row, in the order their lines run across or down the screen
        group.sort(function(a, b) { return Math.abs(d.y) > Math.abs(d.x) ? a.x - b.x : a.y - b.y; });
        var first = {}; group.forEach(function(g, i) { var m = g.line.Ln.ModeId; if (!(m in first)) first[m] = i; g.o = i; });
        group.sort(function(a, b) { return first[a.line.Ln.ModeId] - first[b.line.Ln.ModeId] || a.o - b.o; });          // lines of one mode kept together, the modes in the order they first come
        var seen = {}, tags = group.map(function(g) { return g.line.tag; }).filter(function(t) { if (seen[t.key]) return false; seen[t.key] = 1; return true; });          // lines with the same tag on one track (an operator's routes) show it once
        if (tags.length > cap) { A.busy = {pts: pts, i: cand.i}; return; }          // a busy corridor is left unlabelled: each of its lines is labelled where it runs with fewer others
        tags = tags.filter(function(t) { return t.key === A.tag.key || !(placed[t.key] || []).some(function(q) { return Math.hypot(q.x - P.x, q.y - P.y) < gap(A, t, cand.end); }); });          // the lines alongside already named close by are left out of this tag
        var sz = tags.map(function(t) { return {w: 10 + 6.4 * t.text.length, h: 17}; });
        var W = sz.reduce(function(s, z) { return s + z.w + 2; }, -2), H = 17;
        var fits = function(Q, onLine) {          // on its lines: no stop under it, and no other line (a junction or a crossing), so it reads as the line it sits on; beside them: no line or stop under it at all
            var box = [Q.x - W / 2 - 6, Q.y - H / 2 - 6, Q.x + W / 2 + 6, Q.y + H / 2 + 6], m = onLine ? 4 : 5, dm = onLine ? 2 : -4;          // the padding keeps tags apart; lines and stops are checked against the tag itself (and a little round it on its line), a line beside it by its whole stroke and a stop by its whole dot
            if (boxes.some(function(b) { return b[0] < box[2] && box[0] < b[2] && b[1] < box[3] && box[1] < b[3]; }) || dotIn(box, dm)) return null;
            for (var gx = Math.floor(box[0] / CELL); gx <= Math.floor(box[2] / CELL); gx++) for (var gy = Math.floor(box[1] / CELL); gy <= Math.floor(box[3] / CELL); gy++) {
                if ((grid.get(gx + ',' + gy) || []).some(function(h) { var q = h.pts[h.i]; var e = onLine ? m : m - h.line.w / 2; return (!onLine || !near.has(h.line)) && q.x > box[0] + e && q.x < box[2] - e && q.y > box[1] + e && q.y < box[3] - e; })) return null;
            }

            return box;
        };
        var nx = -d.y, ny = d.x, off = Math.abs(nx) * W / 2 + Math.abs(ny) * H / 2 + group.reduce(function(s, g) { return s + g.line.w + 2; }, 0) / 2 + 2;          // just beside the lines, where its stops leave no room on them
        var wide = A.w > BADGE_ON_MAX_W, spots = (wide ? [] : [[P, true]]).concat(off <= BADGE_BESIDE_PX || wide ? [[{x: P.x + nx * off, y: P.y + ny * off}, false], [{x: P.x - nx * off, y: P.y - ny * off}, false]] : []), box = null;          // only close beside: further off, a tag no longer reads as its line's; a line drawn wide (the selected one) has it beside, never over it
        for (var si = 0; si < spots.length && !box; si++) if (inView(spots[si][0].x, spots[si][0].y, -BADGE_EDGE_PX) && (box = fits(spots[si][0], spots[si][1]))) P = spots[si][0];
        if (!box) return;
        boxes.push(box); count++; BadgeBoxes.push(box);
        tags.forEach(function(t) { (placed[t.key] || (placed[t.key] = [])).push({x: P.x, y: P.y}); });
        var html = tags.map(function(t) { var c = GlowMode ? GlowColor(t.color) : t.color; return '<span class="LineBadge' + (t.id ? '' : ' LineBadgeOp') + '"' + (t.id ? ' data-id="' + t.id + '"' : '') + ' title="' + EscapeHtml(t.title) + '" style="background:' + c + ';color:' + BadgeInk(c) + '">' + EscapeHtml(t.text) + '</span>'; }).join('');
        var mk = L.marker(LMap.containerPointToLatLng([P.x, P.y]), {pane: 'lineBadgePane', keyboard: false, icon: L.divIcon({className: 'LineBadgeWrap', html: html, iconSize: [W, H]})});
        mk.on('click', function(ev) { var t = ev.originalEvent && ev.originalEvent.target.closest('.LineBadge[data-id]'); if (t) { L.DomEvent.stopPropagation(ev); SelectLine(t.getAttribute('data-id')); } });
        LineBadges.addLayer(mk);
    });
}

var DEST_CATEGORY_CONFIG = {
    "Airports": {
        icon: '<path transform="rotate(45 12 12)" d="M21.5 15v-1.5l-8-5V4a1.5 1.5 0 0 0-3 0v4.5l-8 5V15l8-2.5V18l-2 1.5V21l3.5-1 3.5 1v-1.5L13.5 18v-5.5z" fill="white"/>',
        bg: "#0369a1", border: "#0c4a6e", label: "Airport"
    },
    "Universities": {
        icon: '<path d="M12 4 1.5 9 12 14l8.5-4.05V16H22V9z" fill="white"/><path d="M6 12.2v3.3c0 1.7 2.7 3 6 3s6-1.3 6-3v-3.3l-6 2.9z" fill="white"/>',
        bg: "#7c3aed", border: "#4c1d95", label: "University"
    },
    "Venues": {
        icon: '<ellipse cx="12" cy="8.6" rx="8.2" ry="3.1" fill="none" stroke="white" stroke-width="1.8"/><path d="M3.8 8.8v5.6c0 1.9 3.7 3.4 8.2 3.4s8.2-1.5 8.2-3.4V8.8c0 1.9-3.7 3.4-8.2 3.4s-8.2-1.5-8.2-3.4z" fill="white"/>',
        bg: "#b45309", border: "#78350f", label: "Venue"
    }
};

var DEST_CATEGORY_FALLBACK = {icon: '<circle cx="12" cy="12" r="3" fill="white"/>', bg: "#374151", border: "#111827"};
var DEST_CATEGORY_KEYWORDS = [
    [/airport/i, "Airports"],
    [/univer|college|campus|institute/i, "Universities"],
    [/venue|stadium|arena|park\b/i, "Venues"]
];

function GetDestCategoryConfig(cat) {
    if (DEST_CATEGORY_CONFIG[cat]) return DEST_CATEGORY_CONFIG[cat];
    var match = DEST_CATEGORY_KEYWORDS.find(function(k) { return k[0].test(cat); });
    var base = match ? DEST_CATEGORY_CONFIG[match[1]] : DEST_CATEGORY_FALLBACK;
    return Object.assign({label: cat}, base);
}

var DestinationsHidden = true;
var ProjectsHidden = true;
var StationDotsHidden = false;

var MARKER_SIZE_PERCENT = 9;
var MARKER_SIZE_MIN_PX = 28;
var MARKER_SIZE_MIN_ZOOM = 9;
var MARKER_SIZE_MAX_ZOOM = 14;
var MARKER_SELECTED_SCALE = 1.25;
var MARKER_BADGE_RATIO = 0.16;
var MARKER_LABEL_MIN_SIZE = 70;
var MARKER_BADGE_MIN_SIZE = 46;
var MARKER_IMAGE_MIN_SIZE = 64;

function GetMarkerMaxSize() {
    var mapEl = LMap && LMap.getContainer ? LMap.getContainer() : null;
    var w = mapEl ? mapEl.clientWidth : window.innerWidth;
    var h = mapEl ? mapEl.clientHeight : window.innerHeight;
    var longest = Math.max(w, h, 1);
    return Math.round(longest * MARKER_SIZE_PERCENT / 100);
}

function GetMarkerBaseSize() {
    var maxSize = GetMarkerMaxSize();
    var zoom = LMap ? LMap.getZoom() : MARKER_SIZE_MAX_ZOOM;
    var t = (zoom - MARKER_SIZE_MIN_ZOOM) / (MARKER_SIZE_MAX_ZOOM - MARKER_SIZE_MIN_ZOOM);
    t = Math.max(0, Math.min(1, t));
    return Math.round(MARKER_SIZE_MIN_PX + t * (maxSize - MARKER_SIZE_MIN_PX));
}

function ForEachDestinationMarker(fn) {
    Object.keys(DestinationMarkers).forEach(function(cat) {
        Object.keys(DestinationMarkers[cat]).forEach(function(name) { fn(cat, name, DestinationMarkers[cat][name]); });
    });
}

// Sets a marker's icon unless it would look the same as the one it has
function SetMarkerIcon(layers, key, make) {
    if (layers.iconKey === key) return;
    layers.iconKey = key;
    layers.marker.setIcon(make());
}

function RefreshAllMarkerSizes() {
    Object.keys(InfoMarkers).forEach(function(key) {
        var layers = InfoMarkers[key], info = InfoPoints[key];
        SetMarkerIcon(layers, GetProjectIconSize(info) + (layers.selected ? 'S' : ''), function() { return MakeProjectMarkerIcon(key, info, layers.selected); });
    });

    ArrangePlaces();
}

function EscapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');          // safe between tags and inside a quoted attribute
}

// Places: small tiles sitting on their spots; those that would overlap stand as one tile holding an icon for each kind (numbered when there are several of that kind), opened by zooming in on them. Names come with the stations' (web/tools.js)
var PLACE_PX = 26, PLACE_PX_PICKED = 36, PLACE_APART_ZOOM = 16, PLACE_NAME_ZOOM = 12;
var PLACE_FAR = [[6, 15, 74, 27], [8, 16, 80, 34], [9, 17, 84, 44], [10, 18, 72, 44], [11, 19, 58, 42], [12, 21, 42, 36]];          // zoomed out: [up to this zoom, tile size, how near on screen places join into one, the same with a single kind of place showing], so few stand on the map at once
var _placeKinds = {ver: -1, n: 0};
function PlaceKindsOn() { if (_placeKinds.ver !== _placesVer) _placeKinds = {ver: _placesVer, n: CountPlaceKinds()}; return _placeKinds.n; }
function CountPlaceKinds() { return Object.keys(DestinationMarkers).filter(function(c) { return Object.keys(DestinationMarkers[c]).some(function(n) { return DestinationMarkers[c][n].on; }); }).length; }
function PlaceLook() { var z = LMap.getZoom(), f = PLACE_FAR.find(function(r) { return z <= r[0]; }); if (f) return {px: f[1], join: PlaceKindsOn() > 1 ? f[2] : f[3]};
    return {px: PLACE_PX, join: PLACE_PX + 4}; }

// A photo at the size it is shown (Wikimedia's originals run to many megabytes: its small version is asked for instead), or null
function SmallPhoto(url, px) {
    var m = /^(https:\/\/upload\.wikimedia\.org\/wikipedia\/[a-z]+)\/(\w\/\w\w)\/([^\/?#]+\.(?:jpe?g|png|webp))(?:[?#]|$)/i.exec(url);
    return /^(https?:|data:)/.test(url) ? {src: m ? m[1] + '/thumb/' + m[2] + '/' + m[3] + '/' + px + 'px-' + m[3] : url, full: m ? url : ''} : null;
}

var PLACE_KINDS = 3;          // icons on one tile at most: any further kinds are a plain "+ how many"
function PlaceTile(kinds) {          // kinds: [[category, how many], ...], the commonest first -> its width and what is on it
    var S = PlaceLook().px, W = 0, wide = function(t) { return 4 + 7 * t.length; }, html = kinds.slice(0, PLACE_KINDS).map(function(k) {
        var c = GetDestCategoryConfig(k[0]); W += S + (k[1] > 1 ? wide(String(k[1])) : 0);
        return '<i style="--c:' + c.bg + '"><svg viewBox="0 0 24 24">' + c.icon + '</svg>' + (k[1] > 1 ? '<b>' + k[1] + '</b>' : '') + '</i>';
    }).join(''), rest = kinds.slice(PLACE_KINDS).reduce(function(a, k) { return a + k[1]; }, 0);
    if (rest) { W += wide('+' + rest) + 4; html += '<i class="rest"><b>+' + rest + '</b></i>'; }
    return {w: W, html: html};
}

function MakePlaceIcon(kinds, selected, shift) {
    var t = PlaceTile(kinds), S = selected ? PLACE_PX_PICKED : PlaceLook().px, W = selected ? S : t.w, c = GetDestCategoryConfig(kinds[0][0]);
    var html = '<div class="PlaceMark' + (selected ? ' selected' : '') + '" style="--c:' + c.bg + '">' + t.html + '</div>';
    return L.divIcon({html: html, className: 'DestMarkerIcon', iconSize: [W, S], iconAnchor: [W / 2 - shift, S / 2 + shift]});
}

function BuildDestinationMarker(cat, name, dest) {
    var layers = {cat: cat, name: name, ll: [dest.Location[0], dest.Location[1]], selected: false, on: false, group: null, r: 12}, tip = function() {
        if (!layers.group) return PlaceCard(cat, name, dest);
        var g = layers.group; return g.slice(0, 5).map(function(m) { return EscapeHtml(m.name); }).join('<br>') + (g.length > 5 ? '<br>and ' + (g.length - 5) + ' more' : '');
    };
    layers.marker = L.marker(layers.ll, {icon: MakePlaceIcon([[cat, 1]], false, 0), zIndexOffset: 500, pane: 'destMarkerPane'});
    layers.marker.on('click', function(e) {
        L.DomEvent.stopPropagation(e);
        if (layers.group) LMap.flyToBounds(L.latLngBounds(layers.group.map(function(m) { return m.ll; })), Object.assign(LineFitPadding(), {maxZoom: PLACE_APART_ZOOM, duration: 0.6}));
        else ShowDestinationPopup(cat, name);
    });
    layers.marker.on('mouseover', function() { PlaceTipSide(layers); });          // before the tooltip opens: which side of the place has room for it
    layers.marker.bindTooltip(tip, {direction: 'top', className: 'ProjectTooltip', sticky: false, pane: 'hoverTooltipPane'});
    return layers;
}

function PlaceCard(cat, name, dest) {          // what hovering a place shows: its picture, name and kind
    var ph = SmallPhoto(DestImageFile(dest) || '', 500);
    return '<div class="PlaceCard' + (ph ? '' : ' plain') + '">' + (ph ? '<img src="' + EscapeHtml(ph.src) + '" data-full="' + EscapeHtml(ph.full) + '" alt="" referrerpolicy="no-referrer" onerror="PlacePhotoFailed(this)">' : '') + '<b>' + EscapeHtml(name) + '</b><small>' + EscapeHtml(GetDestCategoryConfig(cat).label) + '</small></div>';
}

// The small version could not be had: the original; not that either: the card goes without
function PlacePhotoFailed(img) { var full = img.dataset.full; if (full) { img.dataset.full = ''; img.src = full; } else { img.parentNode.classList.add('plain'); img.remove(); } }

function PlaceTipSide(layers) {
    var tip = layers.marker.getTooltip(), p = LMap.latLngToContainerPoint(layers.marker.getLatLng()), W = LMap.getSize().x, side = document.getElementById('Sidebar'), left = IsPhone() || !side || document.body.classList.contains('side-collapsed') ? 0 : side.getBoundingClientRect().right;
    var x = p.x + layers.shift, r = PLACE_PX / 2 + 6, card = !layers.group, dir = card && x - 155 < left ? 'right' : card && x + 155 > W ? 'left' : 'top', o = tip.options;          // above it (or below, where there is more room), or beside it near the sidebar or the edge
    o.direction = dir; o.aside = dir !== 'top'; o.className = card ? 'PlaceTip' : 'ProjectTooltip';
    o.offset = L.point(layers.shift + (dir === 'right' ? r : dir === 'left' ? -r : 0), -layers.shift - (dir === 'top' ? r : 0)); o.above = o.offset;
    if (tip._container) tip._container = null;          // its look is set when it is made: made again
}

// Which places stand alone, which as a group, and which step aside from a station under them
// Grouped once per zoom and set of places shown; only those in and around the view are on the map
var PLACE_VIEW_PAD = 0.35, _placeGroups = null, _placesOn = new Set(), _placesVer = 0;
function ArrangePlaces() {
    if (!LMap) return;
    var z = LMap.getZoom(), look = PlaceLook(), at = function(ll) { return LMap.project(ll, z); }, key = [z, look.join, _placesVer].join('|');
    if (!_placeGroups || _placeGroups.key !== key) { _placeGroups = GroupPlaces(z, look.join, at); _placeGroups.key = key; }
    var o = LMap.getPixelBounds(), size = LMap.getSize(), px = size.x * PLACE_VIEW_PAD, py = size.y * PLACE_VIEW_PAD, now = new Set();
    var near = _placeGroups.filter(function(g) { return g.all[0].selected || (g.mid.x > o.min.x - px && g.mid.x < o.max.x + px && g.mid.y > o.min.y - py && g.mid.y < o.max.y + py); });
    var stops = near.length ? ShownStops.map(function(k) { return StationMarkers[k]; }).filter(Boolean).map(function(M) { return at(M.getLatLng()); }) : [];
    near.forEach(function(g) {
        var lead = g.all[0], many = g.all.length > 1, kinds = g.kinds, p = g.mid;
        var half = PLACE_PX / 2;
        var aside = !lead.selected && stops.some(function(s) { return Math.abs(s.x - p.x) < half + 6 && Math.abs(s.y - p.y) < half + 6; });
        lead.shift = aside ? half + 4 : 0; lead.r = lead.selected ? PLACE_PX_PICKED / 2 : many ? Math.max(17, PlaceTile(kinds).w / 2) : half;          // r: how far it reaches, kept clear by names and line tags
        if (lead.at !== g.ll) { lead.at = g.ll; lead.marker.setLatLng(g.ll); }
        SetMarkerIcon(lead, [kinds.join(';'), lead.selected, lead.shift, look.px].join('|'), function() { return MakePlaceIcon(kinds, lead.selected, lead.shift); });
        now.add(lead); if (!_placesOn.has(lead)) lead.marker.addTo(LMap);
    });

    _placesOn.forEach(function(l) { if (!now.has(l)) LMap.removeLayer(l.marker); });
    _placesOn = now;
}

function GroupPlaces(z, cell, at) {
    var groups = [], grid = {};
    ForEachDestinationMarker(function(cat, name, l) {
        l.group = null;
        if (!l.on) return;
        var p = at(l.ll), gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell), hit = null;
        if (!l.selected && z < PLACE_APART_ZOOM) for (var i = -1; i <= 1 && !hit; i++) for (var j = -1; j <= 1 && !hit; j++) hit = (grid[(gx + i) + ',' + (gy + j)] || []).find(function(g) { return Math.hypot(g.p.x - p.x, g.p.y - p.y) < cell; }) || null;
        if (hit) { hit.all.push(l); return; }
        var g = {p: p, all: [l]}; groups.push(g);
        if (!l.selected) (grid[gx + ',' + gy] = grid[gx + ',' + gy] || []).push(g);
    });

    groups.forEach(function(g) {
        var n = {}, lead = g.all[0], many = g.all.length > 1; g.all.forEach(function(l) { n[l.cat] = (n[l.cat] || 0) + 1; });
        g.kinds = Object.keys(n).sort(function(a, b) { return n[b] - n[a] || a.localeCompare(b); }).map(function(c) { return [c, n[c]]; });
        g.ll = many ? MeanLocation(g.all.map(function(l) { return l.ll; })) : lead.ll; g.mid = at(g.ll);
        lead.group = many ? g.all : null;
    });
    return groups;
}

// Shared final assembly step for project marker icons (still the photo-circle style)
function WrapMarkerIcon(size, photoHtml, badgeHtml, labelHtml, minWidth, labelExtra, className) {
    var w = Math.max(size, minWidth);
    var totalHeight = labelHtml ? size + labelExtra : size;
    var html =
        '<div style="position:relative;width:' + size + 'px;height:' + size + 'px;cursor:pointer;margin:0 auto;">' + photoHtml + badgeHtml + '</div>' +
        (labelHtml ? '<div style="display:flex;justify-content:center;margin-top:6px;">' + labelHtml + '</div>' : '');
    return L.divIcon({html: html, className: className, iconSize: [w, totalHeight], iconAnchor: [w / 2, size / 2]});
}

// Real ground radius (km) of a project's circle per size code
var PROJECT_RADIUS_KM = {S: 0.2, M: 1.0, L: 5.0, X: 10.0};

// Project icon scale per size code
var PROJECT_ICON_SCALE_BY_RADIUS = {S: 0.8, M: 1.0, L: 1.25, X: 1.5};

// Zoom at which each project size code appears; projects are not pushed aside by the collision sim
var PROJECT_MIN_ZOOM_BY_RADIUS = {X: 4, L: 7, M: 9, S: 12};

function GetProjectIconSize(info) {
    return GetMarkerBaseSize() * (PROJECT_ICON_SCALE_BY_RADIUS[info.Radius] || 1.0);
}

function AddMarkerLayers(layers) {
    if (layers.circle) layers.circle.addTo(LMap);
    layers.dot.addTo(LMap);
    layers.marker.addTo(LMap);
}

function RemoveMarkerLayers(layers) {
    if (LMap.hasLayer(layers.marker)) LMap.removeLayer(layers.marker);
    if (LMap.hasLayer(layers.dot)) LMap.removeLayer(layers.dot);
    if (layers.circle && LMap.hasLayer(layers.circle)) LMap.removeLayer(layers.circle);
}

function SetDestinationSelected(cat, name, selected) {
    var layers = DestinationMarkers[cat] && DestinationMarkers[cat][name];
    if (!layers) return;
    layers.selected = selected; _placesVer++; ArrangePlaces(); ScheduleStationNames();
}

function RenderDestinationMarkers() {
    ClearDestinationMarkers();
    Object.keys(Destinations).forEach(function(cat) {
        Object.keys(Destinations[cat]).forEach(function(name) {
            var dest = Destinations[cat][name];
            var layers = BuildDestinationMarker(cat, name, dest);
            if (!DestinationMarkers[cat]) DestinationMarkers[cat] = {};
            DestinationMarkers[cat][name] = layers;
        });
    });

    UpdateDestinationMarkersVisibility();
}

function ClearDestinationMarkers() {
    _placesOn.forEach(function(l) { LMap.removeLayer(l.marker); });
    _placesOn = new Set(); _placesVer++;

    DestinationMarkers = {};
}

// The stations serving a destination on the map being shown (the detailed map keeps one list per map; the simplified map has just one).
function DestStationList(dest) {
    if (dest.StationsByMode) return dest.StationsByMode[CurrentMapMode] || [];
    return dest.Stations || [];
}

function DestExists(dest, mode) {
    if (Array.isArray(dest.Exists)) return dest.Exists.includes(mode);
    return !!dest[mode];
}

var IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
var DEST_IMAGE_BASE = 'data/images/destinations';
var PROJECT_IMAGE_BASE = 'data/images/projects';
var FLAG_IMAGE_BASE = 'data/images/flags';
var FLAG_ICON_BASE = FLAG_IMAGE_BASE + '/small';          // small, sharp copies for lists and panels (builder/flag_icons.py)

// The 23 sovereign states of North America, clockwise around the splash ring; codes name the flag files
var NORTH_AMERICA_FLAG_CODES = [
    'ATG', 'BHS', 'BLZ', 'BRB', 'CAN', 'CRI', 'CUB', 'DMA',
    'DOM', 'GRD', 'GTM', 'HND', 'HTI', 'JAM', 'KNA', 'LCA',
    'MEX', 'NIC', 'PAN', 'SLV', 'TTO', 'USA', 'VCT'
];

// Wraps each flag around the ring as rotated vertical strips, each wedge clipped to its own sector
var FlagWedges = {};      // country code -> <div class="FlagWedge">
var FLAG_POP_DISTANCE = 16;   // ring units (720 viewBox) a hovered flag moves outward

// Each wedge is its own layer so popping one out is a cheap GPU transform
function BuildFlagRing() {
    var host = document.getElementById('FlagRing');
    if (!host) return;

    var SIZE = 720;
    var cx = SIZE / 2, cy = SIZE / 2;
    var rOuter = SIZE / 2 - 4;
    var rInner = rOuter * 0.83;
    var rMid = (rOuter + rInner) / 2;
    var count = NORTH_AMERICA_FLAG_CODES.length;
    var wedgeDeg = 360 / count;
    var SLICES = 10;
    var PAD = 34;   // room around a wedge for its glow and outline
    var rad = Math.PI / 180;
    var pct = function(v) { return (v / SIZE * 100).toFixed(4) + '%'; };

    function xy(r, deg) { return [cx + r * Math.sin(deg * rad), cy - r * Math.cos(deg * rad)]; }
    function pt(r, deg) { var p = xy(r, deg); return p[0].toFixed(2) + ' ' + p[1].toFixed(2); }

    var base = ['<svg class="FlagRingBase" viewBox="0 0 ' + SIZE + ' ' + SIZE + '" aria-hidden="true">',
        '<defs><filter id="FlagGlowBlur" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="9"></feGaussianBlur></filter></defs>',
        '<circle class="FlagWedgeArcs" cx="' + cx + '" cy="' + cy + '" r="' + rOuter + '"></circle>',
        '<circle class="FlagWedgeArcs" cx="' + cx + '" cy="' + cy + '" r="' + rInner + '"></circle>'];
    var wedges = [];
    var hits = ['<svg id="FlagRingSvg" class="FlagRingHits" viewBox="0 0 ' + SIZE + ' ' + SIZE + '" aria-hidden="true"><g id="FlagHitLayer">'];

    NORTH_AMERICA_FLAG_CODES.forEach(function(code, k) {
        var a0 = k * wedgeDeg, a1 = a0 + wedgeDeg, aMid = a0 + wedgeDeg / 2;
        var href = FLAG_IMAGE_BASE + '/' + encodeURIComponent(code) + '.webp';
        var large = wedgeDeg > 180 ? 1 : 0;
        var sector =
            'M' + pt(rOuter, a0) + ' A' + rOuter + ' ' + rOuter + ' 0 ' + large + ' 1 ' + pt(rOuter, a1) +
            ' L' + pt(rInner, a1) + ' A' + rInner + ' ' + rInner + ' 0 ' + large + ' 0 ' + pt(rInner, a0) + ' Z';
        var arcs =
            'M' + pt(rOuter, a0) + ' A' + rOuter + ' ' + rOuter + ' 0 ' + large + ' 1 ' + pt(rOuter, a1) +
            ' M' + pt(rInner, a1) + ' A' + rInner + ' ' + rInner + ' 0 ' + large + ' 0 ' + pt(rInner, a0);
        var sides = 'M' + pt(rInner, a0) + ' L' + pt(rOuter, a0) + ' M' + pt(rInner, a1) + ' L' + pt(rOuter, a1);

        base.push('<line class="FlagWedgeDivider" x1="' + pt(rInner, a0).replace(' ', '" y1="') + '" x2="' + pt(rOuter, a0).replace(' ', '" y2="') + '"></line>');
        hits.push('<path class="FlagHit" data-code="' + code + '" d="' + sector + '"></path>');

        // This wedge's bounding box (sampled along both arcs), padded.
        var xs = [], ys = [];
        for (var j = 0; j <= 8; j++) {
            var a = a0 + (a1 - a0) * j / 8;
            [rOuter, rInner].forEach(function(r) { var p = xy(r, a); xs.push(p[0]); ys.push(p[1]); });
        }

        var x0 = Math.min.apply(null, xs) - PAD, y0 = Math.min.apply(null, ys) - PAD;
        var w = Math.max.apply(null, xs) + PAD - x0, h = Math.max.apply(null, ys) + PAD - y0;
        var origin = xy(rMid, aMid);

        var vb = 'viewBox="' + x0.toFixed(2) + ' ' + y0.toFixed(2) + ' ' + w.toFixed(2) + ' ' + h.toFixed(2) + '"';
        // The glow is a separate layer so fading it in doesn't re-render the blurred flag
        var glow = '<svg class="FlagWedgeGlowLayer" ' + vb + '><path class="FlagWedgeGlow" d="' + sector + '" filter="url(#FlagGlowBlur)"></path></svg>';
        var svg = ['<svg class="FlagWedgeFlag" ' + vb + '>',
            '<clipPath id="FlagClip' + k + '"><path d="' + sector + '"></path></clipPath>',
            '<g clip-path="url(#FlagClip' + k + ')">'];
        for (var i = 0; i < SLICES; i++) {
            var s0 = a0 + (i / SLICES) * wedgeDeg;
            var s1 = a0 + ((i + 1) / SLICES) * wedgeDeg;
            var mid = (s0 + s1) / 2;
            // Chord across this slice at mid-ring, padded 12% so neighbouring slices overlap without gaps
            var chord = 2 * rMid * Math.sin(((s1 - s0) * rad) / 2) * 1.12;
            svg.push(
                '<g transform="translate(' + cx + ',' + cy + ') rotate(' + mid.toFixed(3) + ')">' +
                    '<svg x="' + (-chord / 2).toFixed(3) + '" y="' + (-rOuter).toFixed(3) +
                        '" width="' + chord.toFixed(3) + '" height="' + (rOuter - rInner).toFixed(3) +
                        '" viewBox="' + (i * 100 / SLICES).toFixed(3) + ' 0 ' + (100 / SLICES).toFixed(3) + ' 100" preserveAspectRatio="none">' +
                        '<image href="' + href + '" x="0" y="0" width="100" height="100" preserveAspectRatio="none"></image>' +
                    '</svg>' +
                '</g>'
            );
        }

        svg.push('</g>',
            '<path class="FlagWedgeArcs" d="' + arcs + '"></path>',
            '<path class="FlagWedgeSides" d="' + sides + '"></path>',
            '</svg>');

        wedges.push(
            '<div class="FlagWedge" data-code="' + code + '" style="' +
                'left:' + pct(x0) + ';top:' + pct(y0) + ';width:' + pct(w) + ';height:' + pct(h) + ';' +
                '--pop-x:' + (FLAG_POP_DISTANCE * Math.sin(aMid * rad) / SIZE).toFixed(5) + ';' +
                '--pop-y:' + (-FLAG_POP_DISTANCE * Math.cos(aMid * rad) / SIZE).toFixed(5) + ';' +
                'transform-origin:' + ((origin[0] - x0) / w * 100).toFixed(2) + '% ' + ((origin[1] - y0) / h * 100).toFixed(2) + '%">' +
                glow + svg.join('') +
            '</div>'
        );
    });

    base.push('</svg>');
    hits.push('</g></svg>');
    host.innerHTML = base.join('') + wedges.join('') + hits.join('');

    host.querySelectorAll('.FlagWedge').forEach(function(el) {
        FlagWedges[el.getAttribute('data-code')] = el;
    });
}

// Ring sheen: a CSS-animated highlight sweeping round the flag band

function BuildRingEffects() {
    var ring = document.getElementById('FlagRing');
    if (!ring) return;
    var sheen = document.createElement('div');
    sheen.id = 'FlagRingSheen';
    sheen.setAttribute('aria-hidden', 'true');
    ring.insertBefore(sheen, ring.querySelector('.FlagRingHits'));
}

// View title: the pill naming the country or subdivision being viewed, doubling as the back button

function SetViewFlag(img, code) {
    if (!img) return;
    if (code) {
        var src = FLAG_ICON_BASE + '/' + encodeURIComponent(code) + '.webp';
        if (img.getAttribute('src') !== src) img.setAttribute('src', src);
        img.style.display = '';
    } else {
        img.style.display = 'none';
    }
}

function UpdateSplashViewTitle() {
    var code = SplashFocusCode;
    if (!code || !SplashData) return;   // hidden with the country view; keep the last text while it fades
    var country = SplashData.Countries[code];
    var sub = SplashSubZoom && SplashSubZoom.code === code ? country.Subs[SplashSubZoom.index] : null;
    var title = document.getElementById('SplashViewTitleText');
    var subtitle = document.getElementById('SplashViewSubtitleText');
    var back = document.getElementById('SplashBack');
    if (sub) {
        title.textContent = sub.Name;
        SetViewFlag(document.getElementById('SplashViewTitleFlag'), null);
        subtitle.textContent = country.Name;
        SetViewFlag(document.getElementById('SplashViewSubtitleFlag'), code);
        back.classList.add('two-line');
        back.setAttribute('aria-label', 'Back to ' + country.Name);
    } else {
        title.textContent = country.Name;
        SetViewFlag(document.getElementById('SplashViewTitleFlag'), code);
        back.classList.remove('two-line');
        back.setAttribute('aria-label', 'Back to North America');
    }

    back.setAttribute('title', back.getAttribute('aria-label'));
}

// Splash map: countries from data/regions, pre-projected at build time; click a country to zoom into its subdivisions

var SplashData = null;
var SplashContentEl = null;              // #SplashContent: state classes (focused / settled / isolated) live here
var SplashSvg = null, SplashLand = null, SplashSubLayer = null;   // invisible pointer targets
var SplashCountryEls = {};               // code -> [path, optional island hit circle]
var SplashHits = { country: [], sub: [] };   // [{key, x, y}] for nearest-centre resolution
var SplashHoverCode = null;              // hovered country (continent view)
var SplashSubHover = null;               // hovered subdivision index (country view)
var SplashFocusCode = null;              // country currently zoomed into
var SplashFlagHover = null;              // flag under the pointer on the ring
var SplashFlagClicked = null;            // flag just clicked (not re-popped until the pointer leaves it)
var SplashSubZoom = null;                // {code, index, s, fx, fy, isolated} while zoomed onto one subdivision
var SplashStationFocus = false;          // current zoom was driven by the selected station
var SPLASH_SUB_ZOOM_MS = 650;
var SPLASH_SUB_ZOOM_RADIUS = 330;        // station's subdivision (neighbours visible) framed to about this radius (of 500)
var SPLASH_ISOLATE_RADIUS = 410;         // a clicked subdivision, shown on its own, fills a bit more
var SplashZoomToken = 0;                 // invalidates in-flight animations
var SplashZoomFrame = null;
var SPLASH_ZOOM_MS = 900;

// Everything in the disc is drawn on one canvas; an invisible svg on top holds the pointer targets

var Scene = {
    canvas: null, ctx: null, dpr: 1,
    countries: [],                // [{code, path: Path2D}] continent view
    continentLines: null,         // line set, continent coordinates
    subs: [],                     // [{path, fine}] focused country's subdivisions
    countryLines: null,           // line set, focused country's coordinates
    land: [1, 0, 0, 1, 0, 0],     // transform of the continent layer   (canvas-style a b c d e f)
    sub:  [1, 0, 0, 1, 0, 0],     // transform of the subdivision layer (may include rotation)
    focusOutline: null,           // Path2D: focused country, continent coords (masks its lines)
    countryOutline: null,         // Path2D: all its subdivisions, country coords (masks country lines)
    selected: null,               // subdivision index with the heavy outline (station)
    isolated: null,               // subdivision index shown on its own
    dot: null,                    // [x, y] station dot, subdivision coordinates
    anim: {},                     // key -> [current, target]
    style: {},
    frame: null, last: 0
};

var SPLASH_COLORS = { land: '#ffffff', hover: '#0f172a', border: '#8a9bb3', selected: '#0f172a' };

// Eased values. A missing key starts at `initial` (default 0).
function A(key, initial) {
    var a = Scene.anim[key];
    return a ? a[0] : (initial === undefined ? 0 : initial);
}

function AnimTo(key, target, initial) {
    var a = Scene.anim[key];
    if (!a) {
        Scene.anim[key] = [initial === undefined ? target : initial, target];
    } else {
        if (a[1] === target) return;
        a[1] = target;
    }

    RequestSplashDraw();
}

function AnimSnap(key, value) {
    Scene.anim[key] = [value, value];
}

// Hover highlights ease quickly, fades a little slower.
function AnimRate(key) { return key.charAt(1) === ':' && (key.charAt(0) === 'h' || key.charAt(0) === 's') ? 55 : 110; }

function RequestSplashDraw() {
    if (Scene.frame === null && Scene.ctx) Scene.frame = requestAnimationFrame(SceneFrame);
}

function SceneFrame(now) {
    Scene.frame = null;
    if (StepScene(now)) RequestSplashDraw();
    else Scene.last = 0;
}

// Advances the eased values one frame and redraws. True while anything moves.
function StepScene(now) {
    var dt = Scene.last ? Math.min(64, now - Scene.last) : 16;
    Scene.last = now;
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var moving = false;
    Object.keys(Scene.anim).forEach(function(key) {
        var a = Scene.anim[key];
        if (a[0] === a[1]) return;
        a[0] += (a[1] - a[0]) * (reduce ? 1 : 1 - Math.exp(-dt / AnimRate(key)));
        if (Math.abs(a[1] - a[0]) < 0.004) a[0] = a[1];
        else moving = true;
    });

    DrawSplash();
    return moving;
}

function MixColor(a, b, t) {
    if (t <= 0) return a;
    if (t >= 1) return b;
    var pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
    var r = Math.round(((pa >> 16) & 255) * (1 - t) + ((pb >> 16) & 255) * t);
    var g = Math.round(((pa >> 8) & 255) * (1 - t) + ((pb >> 8) & 255) * t);
    var bl = Math.round((pa & 255) * (1 - t) + (pb & 255) * t);
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
}

function MatrixScale(m) { return Math.hypot(m[0], m[1]); }

// Canvas transform for a layer matrix, in canvas pixels.
function ApplyLayer(m, base) {
    Scene.ctx.setTransform(base * m[0], base * m[1], base * m[2], base * m[3], base * m[4], base * m[5]);
}

function DrawSplash() {
    var ctx = Scene.ctx;
    if (!ctx) return;
    var c = Scene.canvas;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    var base = c.width / (SplashData.Size || 1000);
    var px = Scene.dpr;   // one CSS pixel, in canvas pixels
    ctx.lineJoin = 'round';

    // Continent layer
    var cont = A('cont', 1);
    if (cont > 0.003) {
        var m = Scene.land, k = base * MatrixScale(m);
        var countryAlpha = function(code) { return code === '_' ? 1 - A('focused') : A('c:' + code, 1); };
        ApplyLayer(m, base);
        Scene.countries.forEach(function(cn) {
            var a = cont * countryAlpha(cn.code);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.fillStyle = MixColor(SPLASH_COLORS.land, SPLASH_COLORS.hover, A('h:' + cn.code));
            ctx.fill(cn.path, 'evenodd');
        });

        // '+CODE' groups are lines crossing into CODE, drawn only while it is focused so lines reach its border
        DrawLineSet(Scene.continentLines, m, cont, function(key) {
            if (key.charAt(0) === '+') return key.slice(1) === SplashFocusCode ? A('c:' + SplashFocusCode, 1) : 0;
            return countryAlpha(key);
        }, base, function(key) {
            var region = key.charAt(0) === '+' ? key.slice(1) : key;
            return region === SplashFocusCode ? Scene.focusOutline : null;
        });

        ApplyLayer(m, base);
        ctx.strokeStyle = SPLASH_COLORS.border;
        ctx.lineWidth = 1.1 * px / k;
        Scene.countries.forEach(function(cn) {
            var a = cont * countryAlpha(cn.code);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.stroke(cn.path);
        });

        // Rings around hovered island nations (their round pointer targets).
        DrawHitRings(SplashHits.country, 'h:', cont * (1 - A('focused')), base, IDENTITY);
    }

    // Subdivision layer
    var subA = A('sub');
    if (subA > 0.003 && Scene.subs.length) {
        var n = Scene.sub, ks = base * MatrixScale(n);
        var subAlpha = function(i) { return Scene.isolated === null || Scene.isolated === +i ? 1 : A('iso'); };
        var subPath = function(i) { return (Scene.isolated === i && Scene.subs[i].fine) || Scene.subs[i].path; };
        ApplyLayer(n, base);
        Scene.subs.forEach(function(sb, i) {
            var a = subA * subAlpha(i);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.fillStyle = MixColor(SPLASH_COLORS.land, SPLASH_COLORS.hover, A('s:' + i));
            ctx.fill(subPath(i), 'evenodd');
        });

        // '+i' groups are lines crossing into subdivision i, drawn only while it is isolated
        DrawLineSet(Scene.countryLines, n, subA, function(key) {
            if (key.charAt(0) === '+') return Scene.isolated !== null && +key.slice(1) === Scene.isolated ? 1 : 0;
            return subAlpha(key);
        }, base, function(key) {
            var region = key.charAt(0) === '+' ? +key.slice(1) : +key;
            return Scene.isolated !== null && region === Scene.isolated ? subPath(Scene.isolated) : Scene.countryOutline;
        });

        ApplyLayer(n, base);
        ctx.strokeStyle = SPLASH_COLORS.border;
        ctx.lineWidth = 1.1 * px / ks;
        Scene.subs.forEach(function(sb, i) {
            var a = subA * subAlpha(i);
            if (a < 0.003) return;
            ctx.globalAlpha = a;
            ctx.stroke(subPath(i));
        });

        if (Scene.selected !== null && Scene.subs[Scene.selected]) {
            ctx.globalAlpha = subA;
            ctx.strokeStyle = SPLASH_COLORS.selected;
            ctx.lineWidth = 2.6 * px / ks;
            ctx.stroke(subPath(Scene.selected));
        }

        DrawHitRings(SplashHits.sub, 's:', subA * (1 - A('iso')), base, n);

        if (Scene.dot) {
            // Screen-space dot: white ring, dark core.
            var dx = base * (n[0] * Scene.dot[0] + n[2] * Scene.dot[1] + n[4]);
            var dy = base * (n[1] * Scene.dot[0] + n[3] * Scene.dot[1] + n[5]);
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalAlpha = subA;
            ctx.beginPath(); ctx.arc(dx, dy, 6.5 * px, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
            ctx.beginPath(); ctx.arc(dx, dy, 4 * px, 0, Math.PI * 2); ctx.fillStyle = SPLASH_COLORS.selected; ctx.fill();
        }
    }

    ctx.globalAlpha = 1;
}

function DrawHitRings(hits, prefix, alpha, base, m) {
    if (alpha < 0.003) return;
    var ctx = Scene.ctx;
    var sc = MatrixScale(m);
    hits.forEach(function(h) {
        var a = A(prefix + h.key);
        if (a < 0.01) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalAlpha = alpha * a * 0.85;
        ctx.strokeStyle = SPLASH_COLORS.selected;
        ctx.lineWidth = 1.6 * Scene.dpr;
        ctx.beginPath();
        ctx.arc(base * (m[0] * h.x + m[2] * h.y + m[4]), base * (m[1] * h.x + m[3] * h.y + m[5]), base * sc * h.r, 0, Math.PI * 2);
        ctx.stroke();
    });
}

// Lines grouped by region, each fading with its region and clipped to clipFor(key) when that gives an outline
function DrawLineSet(set, m, alpha, regionAlpha, base, clipFor) {
    if (!set) return;
    var ctx = Scene.ctx;
    var k = base * MatrixScale(m);
    ['Fantasy', 'Present'].forEach(function(category) {
        var catA = alpha * A(category);
        if (catA < 0.003 || !set[category]) return;
        var batches = [];   // [{clip, keys}]
        Object.keys(set[category]).forEach(function(key) {
            if (catA * regionAlpha(key) < 0.003) return;
            var clip = clipFor ? clipFor(key) : null;
            var batch = batches.filter(function(bt) { return bt.clip === clip; })[0];
            if (!batch) batches.push(batch = { clip: clip, keys: [] });
            batch.keys.push(key);
        });

        batches.forEach(function(batch) {
            ctx.save();
            ApplyLayer(m, base);
            if (batch.clip) ctx.clip(batch.clip, 'nonzero');
            ctx.strokeStyle = Scene.style.lineColor;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            batch.keys.forEach(function(key) {
                ctx.globalAlpha = catA * regionAlpha(key) * Scene.style.lineAlpha;
                set[category][key].forEach(function(group) {
                    // Widths are screen px, whatever the zoom.
                    ctx.lineWidth = group.w * Scene.style.lineScale * 0.8 * Scene.dpr / k;
                    for (var i = 0; i < group.paths.length; i++) ctx.stroke(group.paths[i]);
                });
            });

            ctx.restore();
        });
    });
}

// {Fantasy: {region: [{w, paths}]}, Present: ...} from the build's path strings, one Path2D per stretch
function BuildLineSet(lines) {
    var modes = SplashData.LineModes || {};
    var set = {};
    ['Fantasy', 'Present'].forEach(function(category) {
        var byRegion = lines && lines[category];
        if (!byRegion) return;
        set[category] = {};
        Object.keys(byRegion).forEach(function(key) {
            var byMode = byRegion[key];
            set[category][key] = Object.keys(modes).filter(function(m) { return byMode[m]; }).map(function(m) {
                return { w: modes[m][1], paths: byMode[m].split(/(?=M)/).map(function(d) { return new Path2D(d); }) };
            });
        });
    });

    return set;
}

// Line colour, alpha and width scale come from CSS custom properties so they stay tweakable in styles.css
function RefreshSplashStyle() {
    if (!SplashContentEl) return;
    var cs = getComputedStyle(SplashContentEl);
    Scene.style.lineColor = cs.getPropertyValue('--line-color').trim() || '#475569';
    Scene.style.lineAlpha = parseFloat(cs.getPropertyValue('--line-alpha')) || 0.22;
    Scene.style.lineScale = parseFloat(cs.getPropertyValue('--line-scale')) || 1;
    RequestSplashDraw();
}

function ResizeSplashCanvas() {
    var c = Scene.canvas;
    if (!c) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = Math.max(1, Math.round(c.clientWidth * dpr));
    if (c.width !== w || c.height !== w) { c.width = w; c.height = w; }
    Scene.dpr = dpr;
    RefreshSplashStyle();
    DrawSplash();
}

// The splash shows the Future Vision; once docked the globe follows the map's view switch
function SetSplashLineMode(mode) {
    AnimTo('Fantasy', mode === 'Fantasy' ? 1 : 0);
    AnimTo('Present', mode === 'Present' ? 1 : 0);
    var f = document.getElementById('GlobeModeFantasy');
    var p = document.getElementById('GlobeModePresent');
    if (f) f.classList.toggle('active', mode === 'Fantasy');
    if (p) p.classList.toggle('active', mode === 'Present');
}

var IDENTITY = [1, 0, 0, 1, 0, 0];

// Moves a layer to matrix m; pointer targets follow except mid-animation
function SetSplashLayer(which, m, moveTargets) {
    Scene[which] = m;
    if (moveTargets !== false) {
        var el = which === 'land' ? SplashLand : SplashSubLayer;
        if (m.join(' ') === '1 0 0 1 0 0') el.removeAttribute('transform');
        else el.setAttribute('transform', 'matrix(' + m.join(' ') + ')');
    }

    RequestSplashDraw();
}

// State classes drive the pointer targets via CSS; drawing follows through eased values
function SetSplashState(name, on) {
    SplashContentEl.classList.toggle(name, on);
    if (name === 'focused') AnimTo('focused', on ? 1 : 0, 0);
}

function BuildSplashMap() {
    var host = document.getElementById('SplashContent');
    SplashData = (typeof SplashRegions !== 'undefined') ? SplashRegions : null;
    if (!host || !SplashData || !SplashData.Countries) return;
    SplashContentEl = host;

    var size = SplashData.Size || 1000;
    var out = [];
    out.push('<canvas id="SplashCanvas" class="SplashLayer" aria-hidden="true"></canvas>');
    out.push('<svg id="SplashMapSvg" class="SplashLayer" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="Map of North America">');
    out.push('<g id="SplashLand">');
    Object.keys(SplashData.Countries).forEach(function(code) {
        out.push('<path class="SplashCountry" data-code="' + code + '" d="' + SplashData.Countries[code].D + '"></path>');
    });

    out.push('</g>');
    // Island nations too small to point at get an invisible round target
    out.push('<g id="SplashIslandHitLayer">');
    Object.keys(SplashData.Countries).forEach(function(code) {
        var hit = SplashData.Countries[code].Hit;
        if (!hit) return;
        SplashHits.country.push({ key: code, x: hit[0], y: hit[1], r: hit[2] });
        out.push('<circle class="SplashHit" data-code="' + code + '" cx="' + hit[0] + '" cy="' + hit[1] + '" r="' + hit[2] + '"></circle>');
    });

    out.push('</g>');
    out.push('<g id="SplashSubLayer"></g>');
    out.push('</svg>');

    host.innerHTML = out.join('');
    SplashSvg = document.getElementById('SplashMapSvg');
    SplashLand = document.getElementById('SplashLand');
    SplashSubLayer = document.getElementById('SplashSubLayer');
    SplashSvg.querySelectorAll('[data-code]').forEach(function(el) {
        var code = el.getAttribute('data-code');
        (SplashCountryEls[code] = SplashCountryEls[code] || []).push(el);
    });

    Scene.canvas = document.getElementById('SplashCanvas');
    Scene.ctx = Scene.canvas.getContext('2d');
    Scene.countries = Object.keys(SplashData.Countries).map(function(code) {
        return { code: code, path: new Path2D(SplashData.Countries[code].D) };
    });

    Scene.continentLines = BuildLineSet(SplashData.Lines);
    AnimSnap('Fantasy', 1);
    AnimSnap('Present', 0);
    if (window.ResizeObserver) new ResizeObserver(ResizeSplashCanvas).observe(Scene.canvas);
    ResizeSplashCanvas();

    // Pointer moves are handled at most once per frame.
    var pending = null;
    function handle(e) {
        PositionSplashLabel(e);
        var t = ResolveSplashTarget(e);
        if (SplashFocusCode) SetSplashSubHover(t && t.kind === 'sub' ? t.key : null);
        else SetSplashHover(t && t.kind === 'country' ? t.key : null);
    }

    SplashSvg.addEventListener('pointermove', function(e) {
        if (!pending) requestAnimationFrame(function() { var ev = pending; pending = null; if (ev) handle(ev); });
        pending = e;
    });

    SplashSvg.addEventListener('pointerdown', handle);   // taps on touch screens: right away
    SplashSvg.addEventListener('pointerleave', function(e) {
        pending = null;
        // A finger "leaves" as soon as it lifts; keep a tapped name showing.
        if (e.pointerType === 'touch') return;
        SetSplashHover(null);
        SetSplashSubHover(null);
    });
}

// The country or subdivision under the pointer; overlapping round targets go to the nearest centre
function ResolveSplashTarget(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return null;
    var kind = t.hasAttribute('data-sub') ? 'sub' : (t.hasAttribute('data-code') ? 'country' : null);
    if (!kind) return null;
    var key = kind === 'sub' ? +t.getAttribute('data-sub') : t.getAttribute('data-code');
    if (!t.classList.contains('SplashHit')) return { kind: kind, key: key };

    // Subdivision targets live in the (possibly zoomed) subdivision layer.
    var ctm = (kind === 'sub' ? SplashSubLayer : SplashSvg).getScreenCTM();
    if (!ctm) return { kind: kind, key: key };
    var p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    var best = key, bestD = Infinity;
    SplashHits[kind].forEach(function(h) {
        var d = (h.x - p.x) * (h.x - p.x) + (h.y - p.y) * (h.y - p.y);
        if (d < bestD) { bestD = d; best = h.key; }
    });

    return { kind: kind, key: best };
}

// Keeps the name tooltip above the pointer, clamped inside the patch
var SplashLabelHalf = 60;
function PositionSplashLabel(e) {
    var label = document.getElementById('SplashLabel');
    var patch = document.getElementById('SplashPatch');
    if (!label || !patch) return;
    var rect = patch.getBoundingClientRect();
    var x = Math.min(Math.max(e.clientX - rect.left, SplashLabelHalf + 8), rect.width - SplashLabelHalf - 8);
    var y = Math.max(e.clientY - rect.top, 44);
    // Undo any FLIP scale on the patch so the label tracks the pointer.
    var scale = rect.width / (patch.offsetWidth || rect.width);
    label.style.transform = 'translate(' + (x / scale) + 'px,' + (y / scale) + 'px) translate(-50%, calc(-100% - 10px))';
}

function SetSplashLabel(text) {
    var label = document.getElementById('SplashLabel');
    if (!label) return;
    if (text && label.textContent !== text) {
        label.textContent = text;
        requestAnimationFrame(function() { SplashLabelHalf = label.offsetWidth / 2 || 60; });
    }

    label.classList.toggle('visible', !!text);
}

// A flag lifts while its country is hovered or zoomed into
function UpdateFlagWedges() {
    Object.keys(FlagWedges).forEach(function(code) {
        // The viewed country's flag stays put, and a just-clicked flag waits for the pointer to leave
        var on = (code === SplashHoverCode || code === SplashFlagHover) &&
                 code !== SplashFocusCode && code !== SplashFlagClicked;
        FlagWedges[code].classList.toggle('active', on);
    });
}

function SplashCountryName(code) {
    var c = code && SplashData && SplashData.Countries[code];
    return c ? c.Name : null;
}

function SetSplashHover(code) {
    if (code === SplashHoverCode) return;
    if (SplashHoverCode) AnimTo('h:' + SplashHoverCode, 0);
    SplashHoverCode = code;
    if (code) AnimTo('h:' + code, 1, 0);
    UpdateFlagWedges();
    if (!SplashFocusCode) SetSplashLabel(SplashCountryName(code));
}

function SetSplashSubHover(index) {
    if (index === SplashSubHover) return;
    if (SplashSubHover !== null) AnimTo('s:' + SplashSubHover, 0);
    SplashSubHover = index;
    if (index !== null) AnimTo('s:' + index, 1, 0);
    if (SplashFocusCode) SetSplashLabel(index !== null ? SplashData.Countries[SplashFocusCode].Subs[index].Name : null);
}

// Matrix zooming a layer by up to k around (fx, fy) and turning it by rot, at progress t (log-scaled)
function FocusMatrix(k, fx, fy, rot, t) {
    var half = (SplashData.Size || 1000) / 2;
    var s = Math.exp(Math.log(k) * t);
    var r = (rot || 0) * t * Math.PI / 180;
    var a = s * Math.cos(r), b = s * Math.sin(r);
    var px = fx + (half - fx) * t, py = fy + (half - fy) * t;
    return [a, b, -b, a, px - (a * fx - b * fy), py - (b * fx + a * fy)];
}

function AnimateFocusZoom(layer, k, fx, fy, from, to, token, duration, done, rot) {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) duration = 0;
    var start = null;
    var patch = document.getElementById('SplashPatch');

    function frame(now) {
        if (token !== SplashZoomToken) return;
        if (start === null) start = now;
        var u = duration ? Math.min(1, (now - start) / duration) : 1;
        var eased = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;   // ease-in-out cubic
        SetSplashLayer(layer, FocusMatrix(k, fx, fy, rot, from + (to - from) * eased), u >= 1);
        cancelAnimationFrame(Scene.frame);
        Scene.frame = null;
        StepScene(now);
        if (u < 1) SplashZoomFrame = requestAnimationFrame(frame);
        else {
            if (patch) patch.classList.remove('zooming');
            RequestSplashDraw();   // let any fades finish
            if (done) done();
        }
    }

    if (patch) patch.classList.add('zooming');
    cancelAnimationFrame(SplashZoomFrame);
    SplashZoomFrame = requestAnimationFrame(frame);
}

// Continent layer <-> a country's view.
function AnimateSplashZoom(code, from, to, token, done) {
    var view = SplashData.Countries[code].View;   // [k, tx, ty]: p' = k*p + t
    var half = (SplashData.Size || 1000) / 2;
    var k = view[0];
    // The country's centre in continent coordinates (it lands on the disc centre).
    AnimateFocusZoom('land', k, (half - view[1]) / k, (half - view[2]) / k, from, to, token, SPLASH_ZOOM_MS, done);
}

// A [lat, lon] in a country's view, mirroring the build's projection, landmass shift and fit
function ProjectToCountryView(code, latLon) {
    var country = SplashData.Countries[code];
    var proj = SplashData.Projection;
    if (!country || !country.Fit || !proj || !latLon) return null;
    var n = proj[0], F = proj[1], lon0 = proj[2];
    var rad = Math.PI / 180;
    var d = (((latLon[1] - lon0 + 180) % 360) + 360) % 360 - 180;
    var theta = n * d * rad;
    var lat = Math.max(Math.min(latLon[0], 89.9), -89.9);
    var r = F / Math.pow(Math.tan(Math.PI / 4 + lat * rad / 2), n);
    var x = r * Math.sin(theta), y = r * Math.cos(theta);

    if (country.Clusters) {
        var best = null, bestGap = Infinity;
        country.Clusters.forEach(function(cl) {
            var gx = Math.max(cl[0] - x, x - cl[2], 0), gy = Math.max(cl[1] - y, y - cl[3], 0);
            var gap = Math.hypot(gx, gy);
            if (gap < bestGap) { bestGap = gap; best = cl; }
        });

        if (best) { x += best[4]; y += best[5]; }
    }

    var half = (SplashData.Size || 1000) / 2;
    return [half + (x - country.Fit[0]) * country.Fit[2], half + (y - country.Fit[1]) * country.Fit[2]];
}

// The selected station's dot, in the subdivision layer's coordinates.
function DrawSplashStationDot(point) {
    Scene.dot = point || null;
    RequestSplashDraw();
}

// Zooms onto one subdivision: for a station (neighbours stay) or isolated (it fills the disc alone)
function ZoomSplashSub(index, token, done, stationPoint, isolated) {
    var target = SplashSubLayer.querySelector('.SplashSub[data-sub="' + index + '"]');
    if (!target || token !== SplashZoomToken) return;
    var sub = SplashData.Countries[SplashFocusCode].Subs[index];

    if (isolated) {
        // Small subdivisions are magnified a long way: use the finer outline.
        if (sub.DFine) target.setAttribute('d', sub.DFine);
        target.classList.add('iso');
        SetSplashState('isolated', true);
        Scene.isolated = index;
        AnimSnap('iso', 1);
        AnimTo('iso', 0);
    } else {
        Scene.selected = index;
    }

    DrawSplashStationDot(stationPoint);

    var box = target.getBBox();
    var radius = Math.max(Math.hypot(box.width, box.height) / 2, 0.5);
    var scale = isolated
        ? Math.min(Math.max(SPLASH_ISOLATE_RADIUS / radius, 1), 80)
        : Math.min(Math.max(SPLASH_SUB_ZOOM_RADIUS / radius, 1), 14);
    var fx = box.x + box.width / 2, fy = box.y + box.height / 2;
    // An isolated subdivision is also turned north-up
    var rot = isolated ? (sub.Rot || 0) : 0;
    SplashSubZoom = { code: SplashFocusCode, index: index, s: scale, fx: fx, fy: fy, rot: rot, isolated: !!isolated };
    UpdateSplashViewTitle();
    AnimateFocusZoom('sub', scale, fx, fy, 0, 1, token, SPLASH_SUB_ZOOM_MS, done, rot);
}

function UnzoomSplashSub(token, done) {
    var z = SplashSubZoom;
    if (z && z.isolated) {
        var sub = SplashData.Countries[z.code] && SplashData.Countries[z.code].Subs[z.index];
        SplashSubLayer.querySelectorAll('.SplashSub[data-sub="' + z.index + '"]').forEach(function(el) {
            el.classList.remove('iso');
            if (sub && sub.DFine) el.setAttribute('d', sub.D);
        });
    }

    SetSplashState('isolated', false);
    if (Scene.isolated !== null) AnimTo('iso', 1);   // neighbours fade back in...
    var wasIsolated = Scene.isolated;
    Scene.selected = null;
    DrawSplashStationDot(null);
    if (!z) { Scene.isolated = null; if (done) done(); return; }
    AnimateFocusZoom('sub', z.s, z.fx, z.fy, 1, 0, token, SPLASH_SUB_ZOOM_MS * 0.7, function() {
        if (Scene.isolated === wasIsolated) Scene.isolated = null;   // ...then it's an ordinary subdivision again
        SetSplashLayer('sub', IDENTITY);
        SplashSubZoom = null;
        UpdateSplashViewTitle();
        if (done) done();
    });
}

function EnterSplashCountry(code, onSettled) {
    var country = SplashData && SplashData.Countries[code];
    if (!country || SplashFocusCode) return;
    var token = ++SplashZoomToken;
    SetSplashLayer('sub', IDENTITY);
    SplashSubZoom = null;
    SetSplashState('isolated', false);
    Scene.isolated = Scene.selected = Scene.dot = null;

    SetSplashHover(null);
    SplashFocusCode = code;
    SplashSubHover = null;
    UpdateFlagWedges();

    var targets = [];
    SplashHits.sub = [];
    country._subPaths = country._subPaths || country.Subs.map(function(sub) {
        return { path: new Path2D(sub.D), fine: sub.DFine ? new Path2D(sub.DFine) : null };
    });

    country.Subs.forEach(function(sub, i) {
        targets.push('<path class="SplashSub" data-sub="' + i + '" d="' + sub.D + '"></path>');
        AnimSnap('s:' + i, 0);
    });

    country.Subs.forEach(function(sub, i) {
        if (!sub.Hit) return;
        SplashHits.sub.push({ key: i, x: sub.Hit[0], y: sub.Hit[1], r: sub.Hit[2] });
        targets.push('<circle class="SplashHit" data-sub="' + i + '" cx="' + sub.Hit[0] + '" cy="' + sub.Hit[1] + '" r="' + sub.Hit[2] + '"></circle>');
    });

    SplashSubLayer.innerHTML = targets.join('');

    // The country's own finer lines; neighbours' lines fade with their countries
    country._lineSet = country._lineSet || BuildLineSet(country.Lines);
    if (!country._outlineAll) {
        country._outlineAll = new Path2D();
        country._subPaths.forEach(function(sp) { country._outlineAll.addPath(sp.path); });
    }

    Scene.subs = country._subPaths;
    Scene.countryLines = country._lineSet;
    Scene.countryOutline = country._outlineAll;
    Scene.focusOutline = Scene.countries.filter(function(c) { return c.code === code; })[0].path;
    Object.keys(SplashData.Countries).forEach(function(c) { if (c !== code) AnimTo('c:' + c, 0, 1); });

    SetSplashState('focused', true);
    UpdateSplashViewTitle();
    document.getElementById('SplashPatch').classList.add('country-view');
    SetSplashLabel(null);

    AnimateSplashZoom(code, 0, 1, token, function() {
        // Cross-fade continent -> subdivisions.
        SetSplashState('settled', true);
        AnimTo('cont', 0, 1);
        AnimTo('sub', 1, 0);
        if (onSettled) onSettled();
    });
}

function ExitSplashCountry(onDone) {
    var code = SplashFocusCode;
    if (!code) { if (onDone) onDone(); return; }
    var token = ++SplashZoomToken;

    SetSplashSubHover(null);
    SplashFocusCode = null;
    UpdateFlagWedges();
    SetSplashLabel(null);
    document.getElementById('SplashPatch').classList.remove('country-view');

    // Back out of a subdivision, fade back to the country outline, then zoom out
    UnzoomSplashSub(token, function() {
        if (token !== SplashZoomToken) return;
        SetSplashState('settled', false);
        AnimTo('cont', 1);
        AnimTo('sub', 0);
        setTimeout(function() {
            if (token !== SplashZoomToken) return;
            SetSplashState('focused', false);
            Object.keys(SplashData.Countries).forEach(function(c) { AnimTo('c:' + c, 1); });
            AnimateSplashZoom(code, 1, 0, token, function() {
                SetSplashLayer('land', IDENTITY);
                SplashSubLayer.innerHTML = '';
                SplashHits.sub = [];
                Scene.subs = [];
                Scene.countryLines = Scene.countryOutline = Scene.focusOutline = null;
                Scene.isolated = Scene.selected = Scene.dot = null;
                RequestSplashDraw();
                if (onDone) onDone();
            });
        }, 220);
    });
}

// One level back: subdivision to country, country to continent
function StepBackSplash() {
    SplashStationFocus = false;
    if (SplashSubZoom) {
        SetSplashSubHover(null);
        UnzoomSplashSub(++SplashZoomToken);
    } else {
        ExitSplashCountry();
    }
}

// Clicking a subdivision shows it on its own.
function IsolateSplashSub(index) {
    if (SplashSubZoom && SplashSubZoom.isolated) return;
    SplashStationFocus = false;
    SetSplashSubHover(null);
    var token = ++SplashZoomToken;
    UnzoomSplashSub(token, function() { ZoomSplashSub(index, token, null, null, true); });
}

// Following the selected station: the globe zooms to its subdivision via the build's RegionIndex

function NormalizeRegionName(name) {
    return String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function StationSubdivision(key) {
    var index = SplashData && SplashData.RegionIndex;
    if (!index) return null;
    var keys = [key].concat(SelectedStationGroup || []);
    for (var i = 0; i < keys.length; i++) {
        var entry = StationSearchIndex[keys[i]];
        var region = entry && entry.Region;
        if (!region || region.length < 3) continue;
        var hit = index[region[2]] && index[region[2]][NormalizeRegionName(region[1])];
        if (hit) return { code: hit[0], index: hit[1], key: keys[i], location: entry.Location };
    }

    return null;
}

function FocusSplashOnStation(key) {
    FocusSplashOnTarget(StationSubdivision(key));
}

// The country and subdivision a coordinate falls in, found geometrically; null at sea
function SplashTargetForPoint(latLon) {
    if (!SplashData || !Scene.ctx || !latLon) return null;
    var c = ProjectToContinent(latLon);
    if (!c) return null;
    var ctx = Scene.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    var target = null, code = null;
    Scene.countries.some(function(cn) { if (ctx.isPointInPath(cn.path, c[0], c[1], 'evenodd')) { code = cn.code; return true; } });
    if (code) {
        var country = SplashData.Countries[code];
        country._subPaths = country._subPaths || country.Subs.map(function(sub) {
            return { path: new Path2D(sub.D), fine: sub.DFine ? new Path2D(sub.DFine) : null };
        });

        var q = ProjectToCountryView(code, latLon);
        if (q) country._subPaths.some(function(sp, i) {
            if (ctx.isPointInPath(sp.path, q[0], q[1], 'nonzero')) { target = { code: code, index: i, location: latLon }; return true; }
        });
    }

    ctx.restore();
    return target;
}

// Zooms the globe to a target's subdivision with a dot, or releases the focus when there is none
function FocusSplashOnTarget(target) {
    if (!SplashData || GlobeDockState === 'none') return;
    if (!target) { ReleaseSplashStationFocus(); return; }
    SplashStationFocus = true;

    var point = ProjectToCountryView(target.code, target.location);
    var zoomIn = function() { ZoomSplashSub(target.index, SplashZoomToken, null, point); };
    if (SplashFocusCode === target.code) {
        if (SplashSubZoom && SplashSubZoom.index === target.index && !SplashSubZoom.isolated) {
            DrawSplashStationDot(point);   // same subdivision: just move the dot
            return;
        }

        var token = ++SplashZoomToken;
        UnzoomSplashSub(token, function() { ZoomSplashSub(target.index, token, null, point); });
    } else if (SplashFocusCode) {
        ExitSplashCountry(function() { EnterSplashCountry(target.code, zoomIn); });
    } else {
        EnterSplashCountry(target.code, zoomIn);
    }
}

// Station deselected: zoom back out if the globe only zoomed in for it
function ReleaseSplashStationFocus() {
    if (!SplashStationFocus) return;
    SplashStationFocus = false;
    ExitSplashCountry();
}

function OnSplashClick(e) {
    var target = ResolveSplashTarget(e);
    if (SplashFocusCode) {
        if (target && target.kind === 'sub') IsolateSplashSub(target.key);
        else StepBackSplash();   // the ocean
        return;
    }

    SplashStationFocus = false;
    if (target && target.kind === 'country') EnterSplashCountry(target.key);
}

// Ring flags mirror their countries: hover lifts and highlights, click zooms in or back out
function OnFlagHover(code, e) {
    if (code !== SplashFlagClicked) SplashFlagClicked = null;
    SplashFlagHover = code;
    if (e) PositionSplashLabel(e);
    if (SplashFocusCode) {
        UpdateFlagWedges();
        SetSplashLabel(code && code !== SplashFocusCode ? SplashCountryName(code) : null);
    } else {
        SetSplashHover(code);
    }
}

function OnFlagClick(code) {
    if (!SplashData || !SplashData.Countries[code]) return;
    SplashFlagClicked = code;
    SplashStationFocus = false;
    if (SplashFocusCode === code) { ExitSplashCountry(); return; }
    if (SplashFocusCode) { ExitSplashCountry(function() { EnterSplashCountry(code); }); return; }
    EnterSplashCountry(code);
}

function InitFlagRingEvents() {
    var layer = document.getElementById('FlagHitLayer');
    if (!layer) return;
    var codeOf = function(e) { return e.target.getAttribute && e.target.getAttribute('data-code'); };
    layer.addEventListener('pointerover', function(e) { OnFlagHover(codeOf(e), e); });
    layer.addEventListener('pointermove', function(e) { PositionSplashLabel(e); });
    layer.addEventListener('pointerdown', function(e) { OnFlagHover(codeOf(e), e); });
    layer.addEventListener('pointerout', function(e) {
        if (e.pointerType === 'touch') return;
        if (e.relatedTarget && layer.contains(e.relatedTarget)) return;   // moving to the next flag
        OnFlagHover(null);
    });

    layer.addEventListener('click', function(e) {
        var code = codeOf(e);
        if (code) OnFlagClick(code);
    });
}

(function InitSplashEntry() {
    var content = document.getElementById('SplashContent');
    if (!content) return;
    content.addEventListener('click', OnSplashClick);
    var back = document.getElementById('SplashBack');
    if (back) back.addEventListener('click', function(e) { e.stopPropagation(); StepBackSplash(); });
    document.addEventListener('keydown', function(e) {
        var splash = document.getElementById('SplashScreen');
        var splashOpen = splash && !splash.classList.contains('hidden');
        var dockOpen = GlobeDockState === 'expanded';
        if (e.key === 'Escape') {
            if ((splashOpen || dockOpen) && SplashFocusCode) StepBackSplash();
            else if (dockOpen) CollapseGlobeDock();
        }

        // Enter from anywhere that isn't itself a control enters the map.
        if (e.key === 'Enter' && splashOpen && (document.activeElement === document.body || !document.activeElement)) CloseSplash();
    });
})();

// Globe dock: after the splash the patch shrinks into a corner widget that expands over the map

var GlobeDockState = 'none';   // 'none' (still in the splash) | 'mini' | 'expanded'
var GLOBE_DOCK_MS = 650;

// Moves the patch where mutate puts it, animating between the boxes (FLIP)
function MovePatchAnimated(mutate) {
    var patch = document.getElementById('SplashPatch');
    var first = patch.getBoundingClientRect();
    mutate();
    var last = patch.getBoundingClientRect();
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !last.width || !first.width) return;

    patch.style.transition = 'none';
    patch.style.transformOrigin = '0 0';
    patch.style.transform = 'translate(' + (first.left - last.left) + 'px,' + (first.top - last.top) + 'px) scale(' + (first.width / last.width) + ')';
    void patch.offsetWidth;
    patch.style.transition = 'transform ' + GLOBE_DOCK_MS + 'ms cubic-bezier(0.16, 1, 0.3, 1)';
    patch.style.transform = '';
    clearTimeout(patch._flipTimer);
    patch._flipTimer = setTimeout(function() {
        patch.style.transition = '';
        patch.style.transformOrigin = '';
    }, GLOBE_DOCK_MS + 50);
}

function ClearSplashPointerState() {
    SetSplashSubHover(null);
    OnFlagHover(null);
    SetSplashHover(null);
    SetSplashLabel(null);
}

function SetGlobeDockState(state) {
    var dock = document.getElementById('GlobeDock');
    var backdrop = document.getElementById('GlobeDockBackdrop');
    GlobeDockState = state;
    document.body.classList.toggle('globe-docked', state !== 'none');
    requestAnimationFrame(RefreshSplashStyle);
    dock.classList.toggle('mini', state === 'mini');
    dock.classList.toggle('expanded', state === 'expanded');
    if (backdrop) backdrop.classList.toggle('visible', state === 'expanded');
    // While mini the dock itself is the button; expanded, the controls inside take over
    if (state === 'mini') {
        dock.setAttribute('role', 'button');
        dock.setAttribute('tabindex', '0');
    } else {
        dock.removeAttribute('role');
        dock.removeAttribute('tabindex');
    }
}

function DockSplashPatch() {
    var dock = document.getElementById('GlobeDock');
    var patch = document.getElementById('SplashPatch');
    if (!dock || !patch || patch.parentNode === dock) return;
    ClearSplashPointerState();
    // The corner widget always starts on the whole continent
    SplashStationFocus = false;
    ExitSplashCountry();
    MovePatchAnimated(function() {
        dock.insertBefore(patch, dock.firstChild);
        SetGlobeDockState('mini');
    });

    SetSplashLineMode(CurrentMapMode);
}

function ExpandGlobeDock() {
    if (GlobeDockState !== 'mini') return;
    MovePatchAnimated(function() { SetGlobeDockState('expanded'); });
}

function CollapseGlobeDock() {
    if (GlobeDockState !== 'expanded') return;
    ClearSplashPointerState();
    SplashStationFocus = false;
    ExitSplashCountry();
    MovePatchAnimated(function() { SetGlobeDockState('mini'); });
    var dock = document.getElementById('GlobeDock');
    if (dock) dock.focus({ preventScroll: true });
}

(function InitGlobeDock() {
    var dock = document.getElementById('GlobeDock');
    var backdrop = document.getElementById('GlobeDockBackdrop');
    var collapse = document.getElementById('SplashCollapse');
    if (!dock) return;
    dock.addEventListener('click', function() { if (GlobeDockState === 'mini') ExpandGlobeDock(); });
    dock.addEventListener('keydown', function(e) {
        if (GlobeDockState === 'mini' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ExpandGlobeDock(); }
    });

    if (backdrop) backdrop.addEventListener('click', CollapseGlobeDock);
    if (collapse) collapse.addEventListener('click', function(e) { e.stopPropagation(); CollapseGlobeDock(); });
})();

BuildFlagRing();
BuildRingEffects();
BuildSplashMap();
InitFlagRingEvents();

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

function ToggleDestPopupMinimize() {
    var overlay = document.getElementById('StationPopupOverlay');
    if (!overlay.classList.contains('DestPopupCentered')) return;
    var backdrop = document.getElementById('DestPopupBackdrop');
    var btn = document.getElementById('PopupMinimizeBtn');
    var minimized = overlay.classList.toggle('DestPopupMinimized');
    if (backdrop) backdrop.classList.toggle('show', !minimized);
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
    if (popup && w > 768) right = 400 + 20;
    var dx = (right - left) / 2, dy = SheetVisible() / 2;          // phones: the middle of the map above the sheet
    var target = map.unproject(map.project(latlng, zoom).add([dx, dy]), zoom);
    map.flyTo(target, zoom, {animate: true, duration: 0.7});
}

// The stations around a place, nearest first: those within NEARBY_KM, or only the nearest one when it is farther than that (none past FAR_KM)
var NEARBY_KM = 8, FAR_KM = 80, NEARBY_MAX = 4;
function StationsNear(ll, keys) {
    var by = {};
    keys.forEach(function(k) {
        var S = Stations[k]; if (!S || !S.Location) return;
        var d = CalculateDistance(ll[0], ll[1], S.Location[0], S.Location[1]), base = StationGroupBase(k), G = by[base]; if (d > FAR_KM) return;
        if (!G) by[base] = {Base: base, Keys: [k], Km: d}; else { G.Keys.push(k); G.Km = Math.min(G.Km, d); }
    });
    var all = Object.values(by).sort(function(a, b) { return a.Km - b.Km; }), near = [];
    for (var i = 0; i < all.length && near.length < NEARBY_MAX && (all[i].Km <= NEARBY_KM || !near.length); i++) { all[i].Lines = LinesServing(all[i].Keys); if (all[i].Lines.length) near.push(all[i]); }
    return near;
}

function DistanceText(m) { var v = m / (MILES_FIRST ? 1609.344 : 1000); return (v < 0.1 ? 'under 0.1' : v.toFixed(v < 10 ? 1 : 0)) + (MILES_FIRST ? ' mi' : ' km'); }          // short and rough, as the crow flies
function NearbyStationsHtml(dest, near) {
    if (!near.length) return '<div class="NearbyNote">No stations within ' + DistanceText(FAR_KM * 1000) + ' on this map.</div>';
    var close = near[0].Km <= NEARBY_KM;
    return '<div class="NearbyNote">' + (close ? 'No station right here. Nearby:' : 'Nothing close by. The nearest station:') + '</div>' + near.map(function(G) {
        return '<button class="NearbyStation" onclick="SelectStationFromDestPopup(' + EscapeHtml(OmniJs(G.Keys[0])) + ', true)"><span><b>' + EscapeHtml(StationGroupLabel(G.Base)) + '</b><em>' + DistanceText(G.Km * 1000) + '</em></span>' + LineRows(G.Lines) + '</button>';
    }).join('');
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
    var destBackdrop = document.getElementById('DestPopupBackdrop');
    if (destBackdrop) destBackdrop.classList.add('show');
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
    document.getElementById('PopupStationType').innerText = cfg.label;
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
    } else {
        imgContainer.innerHTML = '';
        imgContainer.style.display = 'none';
    }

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
        ServingGroups.forEach(function(G, idx) {
            var byOperator = {};
            G.Lines.forEach(function(L) {
                var op = L.Operator || 'Other';
                if (!byOperator[op]) byOperator[op] = [];
                byOperator[op].push(L);
            });

            var bodyId = 'PopupStationBody_' + idx;
            html += `<div class="PopupStationCard">
                <div class="PopupStationHeader" onclick="SelectStationFromDestPopup(${EscapeHtml(OmniJs(G.Keys[0]))})">
                    <span class="PopupStationHeaderName">${EscapeHtml(G.Label)}</span>
                    <button class="PopupStationToggle" onclick="event.stopPropagation(); TogglePopupStationBody('${bodyId}', this)" title="Expand or collapse" aria-label="Expand or collapse">${Ico('down', 12)}</button>
                </div>
                <div class="PopupStationBody" id="${bodyId}">`;

            Object.keys(byOperator).sort().forEach(function(op) {
                html += `<div style="display:flex;flex-direction:column;gap:4px;">
                    <div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:0.5px;color:#94a3b8;">${EscapeHtml(op)}</div>
                    <div style="display:flex;flex-wrap:wrap;gap:4px;">`;
                byOperator[op].forEach(function(L) {
                    html += `<span onclick="event.stopPropagation(); SelectLine(${EscapeHtml(OmniJs(L.Id))})" style="cursor:pointer;background:${L.Color};color:#fff;font-size:10px;font-weight:700;padding:2px 7px;border-radius:99px;white-space:nowrap;">${EscapeHtml(L.Name)}</span>`;
                });

                html += `</div></div>`;
            });

            html += `</div></div>`;
        });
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
    var destBackdrop = document.getElementById('DestPopupBackdrop');
    if (destBackdrop) destBackdrop.classList.remove('show');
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
    var destBackdrop = document.getElementById('DestPopupBackdrop');
    if (destBackdrop) destBackdrop.classList.remove('show');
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
    var query = filterInput ? filterInput.value.trim().toLowerCase() : '';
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
            if (query && name.toLowerCase().indexOf(query) === -1) return false;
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
            G.Label = StationGroupLabel(G.Base);
            return G;
        })
        .filter(function(G) { return !qn || NormalizeSearchText(G.Label).includes(qn); })
        .map(function(G) {
            // Only lines of switched-on modes; stations served only by hidden modes drop out
            var lines = Array.from(G.LineIds).map(function(id) { return lineById[id]; })
                .filter(function(L) { return L && !LineSwitchedOff(L); });
            return {Label: G.Label, Key: G.Keys[0], Lines: lines, Region: G.Region};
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
    var sub = SplashData.Countries[code] && SplashData.Countries[code].Subs[index];
    if (!sub) return null;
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
    path.id = 'SubThumb-' + code + '-' + index; path.setAttribute('d', d); if (rot) path.setAttribute('transform', 'rotate(' + rot + ')');
    sprite.firstChild.appendChild(path);
    return SubThumbShapes[id] = { href: '#' + path.id, turn: turn, side: side, box: [cx - h, cy - h, 2 * h, 2 * h].map(function(v) { return +v.toFixed(2); }).join(' ') };
}

function SubThumbHtml(entry) {
    var region = entry && entry.Region, index = SplashData && SplashData.RegionIndex;
    var hit = region && region.length > 2 && index && index[region[2]] && index[region[2]][NormalizeRegionName(region[1])];
    var shape = hit && SubThumbShape(hit[0], hit[1]);
    if (!shape) return '<span class="SubThumb"></span>';
    var at = entry.Location, q = at && (at[0] || at[1]) && ProjectToCountryView(hit[0], at), dot = '';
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
    var html = [];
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
            var key = r[0] ? r[0] + '|' + (r[1] || '') : '';
            (cities[key] = cities[key] || { region: r, stations: [] }).stations.push(g);
        });

        Object.keys(cities).sort(function(a, b) {
            if (!a || !b) return a ? -1 : 1;   // stations with no city go last
            return cities[b].stations.length - cities[a].stations.length || a.localeCompare(b);
        }).forEach(function(key) {
            var c = cities[key];
            openGroup(key || '(none)', ' city',
                (key ? StationRegionHtml(c.region) : '<span class="StationBrowseAreaText">Elsewhere</span>') +
                '<span class="StationCityCount">' + c.stations.length + '</span>');
            c.stations.forEach(function(g) { html.push(StationRowHtml(g, false)); });
            html.push('</details>');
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
            byLetter[letter].forEach(function(g) { html.push(StationRowHtml(g, true)); });
            html.push('</details>');
        });
    }

    listEl.innerHTML = html.join('');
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

function EnsureRegistryLayersCreated(registryArray) {
    registryArray.forEach(function(entry) {
        if (LineLayers[entry.Id]) return;
        var layer = CreateLeafletLayer(entry);
        if (!layer) return;
        LineLayers[entry.Id] = layer;
    });
}

// The maps (simplified, detailed) share no data: each comes whole in its own dataset, and the switch swaps one for the other; the page opens with the first sent, and the choice is deliberately not remembered between visits
var LineDetail = 'simple';
var DataSets = {};
var LaterMaps = {};          // map -> the file it comes in, fetched the first time it is asked for

function AddDataSet(name, D) {
    D.Nodes = Object.assign({}, D.Stations, D.Nodes);          // the stations are sent once: the other nodes are added to them here
    DataSets[name] = D; delete LaterMaps[name];
}

// Lines sharing track share its points: a map's stretches of track come once, as text, and each line lists the ones it runs over (builder/js_bridge.py pack_lines)
var LINE_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', _lineDigit = null;
function LineNumbers(s) {          // whole numbers, 5 bits a character
    if (!_lineDigit) { _lineDigit = new Uint8Array(128); for (var d = 0; d < 64; d++) _lineDigit[LINE_DIGITS.charCodeAt(d)] = d; }
    var i = 0;
    return function() {
        if (i >= s.length) return null;
        var v = 0, shift = 0, c;
        do { c = _lineDigit[s.charCodeAt(i++)]; v |= (c & 31) << shift; shift += 5; } while (c & 32);
        return v & 1 ? -((v + 1) >>> 1) : v >>> 1;
    };
}

function DecodeLines(D) {
    var lat = 0, lng = 0;
    var stretches = D.Stretches.split(' ').map(function(s) {
        var next = LineNumbers(s), out = [], step;
        while ((step = next()) !== null) { lat += step; lng += next(); out.push([lat / 1e6, lng / 1e6]); }
        return out;
    });
    var path = function(s) {
        if (typeof s !== 'string') return s;
        var next = LineNumbers(s), out = [], n = 0, step;
        while ((step = next()) !== null) {
            n += step;
            var run = stretches[n < 0 ? -1 - n : n], len = run.length;
            for (var k = out.length ? 1 : 0; k < len; k++) out.push(run[n < 0 ? len - 1 - k : k]);          // a stretch starts on the point the last one ended on
            n++;
        }

        return out;
    };
    [D.Fantasy, D.Present].forEach(function(R) { (R || []).forEach(function(e) { if (e.Geometry) e.Geometry.Coords = e.Geometry.Coords.map(path); }); });
    delete D.Stretches;
}

function LoadDataSet(mode) {          // the globals the page reads, pointed at one map's data
    var D = DataSets[mode];
    LineDetail = mode; document.body.classList.toggle('simple-plan', mode === 'simple');          // no trips, exploring or interlining on the simplified plan
    RegistryFantasy = D.Fantasy; RegistryPresent = D.Present;
    NamedStations = D.Stations; AllNodes = D.Nodes; Stations = AllNodes;
    Modes = D.Modes; ModesOrder = Modes; StationSearchIndex = D.Search || (D.Search = BuildSearchIndex(D.Stations, [D.Fantasy, D.Present]));          // each map's search is built when it is first shown
    Destinations = D.Destinations || {};
    if (!D.toPlatformEnds) { D.toPlatformEnds = true; DecodeLines(D); LinesToPlatformEnds([D.Fantasy, D.Present], D.Nodes); }
}

// Each line that ends partway along a platform drawn on to the platform's far end
function LinesToPlatformEnds(regs, nodes) {
    var grid = {}, cell = function(p) { return Math.floor(p[0] * 100) + '|' + Math.floor(p[1] * 100); };
    Object.keys(nodes || {}).forEach(function(k) { var sp = nodes[k].Span; if (sp && sp.length === 2 && sp[0] && sp[1]) (grid[cell(sp[0])] = grid[cell(sp[0])] || []).push(sp); });
    var reach = function(e, n) {
        var c = Math.cos(e[0] * Math.PI / 180), m = 111320, ux = (e[1] - n[1]) * c, uy = e[0] - n[0], l = Math.hypot(ux, uy), best = 0, w = null; if (!l) return null;
        for (var i = -1; i <= 1; i++) for (var j = -1; j <= 1; j++) (grid[(Math.floor(e[0] * 100) + i) + '|' + (Math.floor(e[1] * 100) + j)] || []).forEach(function(sp) {
            var ax = (sp[1][1] - sp[0][1]) * c, ay = sp[1][0] - sp[0][0], al = Math.hypot(ax, ay); if (!al || Math.abs((ax * ux + ay * uy) / al / l) < 0.9) return;          // a platform along the line's last stretch
            var px = (e[1] - sp[0][1]) * c, py = e[0] - sp[0][0], along = (px * ax + py * ay) / al, off = Math.abs(px * ay - py * ax) / al;
            if (off * m > 20 || along * m < -20 || (along - al) * m > 20) return;          // the line ending on it
            var s = ax * ux + ay * uy > 0 ? 1 / al : -1 / al, wx = ax * s, wy = ay * s, far = Math.max((sp[0][1] - e[1]) * c * wx + (sp[0][0] - e[0]) * wy, (sp[1][1] - e[1]) * c * wx + (sp[1][0] - e[0]) * wy);
            if (far > best) { best = far; w = [wx, wy]; }
        });
        return best * m > 2 ? [e[0] + w[1] * best, e[1] + w[0] * best / c] : null;          // on along the platform itself, not the way the line's last step slants (a crossover onto it)
    };
    regs.forEach(function(R) { (R || []).forEach(function(Ln) { ((Ln.Geometry && Ln.Geometry.Coords) || []).forEach(function(pl) {
        if (pl.length < 2) return;
        for (var k = pl.length - 2; k > 0; k--) {          // a turn-round on a platform (a line traced out and back through its terminus) goes to the platform's far end too
            var c = Math.cos(pl[k][0] * Math.PI / 180), ux = (pl[k][1] - pl[k - 1][1]) * c, uy = pl[k][0] - pl[k - 1][0], vx = (pl[k + 1][1] - pl[k][1]) * c, vy = pl[k + 1][0] - pl[k][0], d = Math.hypot(ux, uy) * Math.hypot(vx, vy), t = d && (ux * vx + uy * vy) / d < -0.5 && reach(pl[k], pl[k - 1]);
            if (t) pl[k] = t;
        }

        var a = reach(pl[0], pl[1]), b = reach(pl[pl.length - 1], pl[pl.length - 2]);
        if (a) pl.unshift(a);
        if (b) pl.push(b);
    }); }); });
}

function SetLineDetail(mode) {
    if (mode === LineDetail || !DataSets[mode]) return;
    var map = LMap;
    if (mode === 'simple') { if (Roam) StopRoam(); if (RoamPicking) StopRoamPick(); if (Trip.ride) StopTripRide(); if (IsModalOpen('Trip')) CloseTripModal(); }
    Reset();
    if (CurrentStationPopup) CloseStationPopup();
    [RegistryFantasy, RegistryPresent].forEach(function(R) {
        (R || []).forEach(function(entry) {
            var layer = LineLayers[entry.Id];
            if (layer) { map.removeLayer(layer); delete LineLayers[entry.Id]; }
        });
    });

    Object.keys(StationMarkers).forEach(function(K) { map.removeLayer(StationMarkers[K]); delete StationMarkers[K]; });
    if (CurrentStationPopup === '__destination__') CloseDestinationPopup();
    LoadDataSet(mode); ColorDataSet(mode);
    DisabledModes = new Set(); DisabledOperators = new Set();
    _StationGroupIndex = null; _linesByStationCache = null; OmniIndex = null; _altGroups = null;
    RenderDestinationMarkers();          // the venues are the same places; each map has its own stations serving them (and its own Present / Future)

    UpdateLineDetailButtons();
    ApplySwitchedRegistry();
    if (mode === 'simple') SetLineStyle('plain'); else InitLineStyle();
    ApplyViewLabels();
    BuildByMode();
    RefreshStationDots();
    RefreshStationListings();      // the sidebar's station list and count belong to this map too, not the one just left
}

function ToggleLineDetail() {
    var to = LineDetail === 'simple' ? 'detailed' : 'simple', btn = document.getElementById('LineDetailToggle');
    if (DataSets[to]) { SetLineDetail(to); return; }
    if (!LaterMaps[to] || btn.disabled) return;
    btn.disabled = true; btn.classList.add('loading');
    var s = document.createElement('script');
    s.src = LaterMaps[to];
    s.onload = function() { btn.disabled = false; btn.classList.remove('loading'); SetLineDetail(to); };
    s.onerror = function() { s.remove(); btn.disabled = false; btn.classList.remove('loading'); Toast('The simplified plan could not be loaded. Try again.'); };
    document.head.appendChild(s);
}

function UpdateLineDetailButtons() {
    var btn = document.getElementById('LineDetailToggle');
    if (!btn) return;
    var simple = LineDetail === 'simple';
    btn.style.display = Object.keys(DataSets).concat(Object.keys(LaterMaps)).length > 1 ? '' : 'none';
    btn.textContent = simple ? 'Hide Simplified Plan' : 'Show Simplified Plan';
    btn.title = simple ? 'Back to the routes traced along the real track (only routes traced so far)' : 'Station-to-station lines, every route';
    RenderSplitModes();
}

var LINE_SIMPLIFY_PX = 0.3;          // Leaflet drops only points this close to straight: the glow shape is already a point every pixel and a half, and more would cut real curves into chords
function CreateLeafletLayer(entry) {
    if (!entry.Geometry || entry.Geometry.Type !== 'polyline') return null;
    var layer = L.polyline(entry.Geometry.Coords, {color: entry.Color, weight: entry.Weight, opacity: 1.0, lineJoin: 'round', lineCap: 'round', smoothFactor: LINE_SIMPLIFY_PX, interactive: false});
    layer.addTo(LMap);
    if (layer.setZIndex) layer.setZIndex(entry.ZIndex);
    return layer;
}

// Line hover: the line under the cursor is picked by screen distance, weighed by how much its mode matters at this zoom
var HOVER_GRID_PX = 48, HOVER_PAD_PX = 4, HOVER_MIN_PX = 6, HOVER_SETTLE_ZOOMS = 3, HOVER_NEW_MODE_PX = 3, HOVER_STICKY_PX = 6, HOVER_LEAVE_MS = 140;
var _hoverSegs = null, _hoverSegsRegistry = null, _hoverGrid = null, HoverLine = null, _hoverLayer = null, _hoverTip = null, _hoverRaf = null, _hoverEvent = null;

// Every segment of the current view's lines in zoom-0 Web Mercator pixels, built once per registry
function HoverSegments() {
    if (_hoverSegsRegistry === Registry && _hoverSegs) return _hoverSegs;
    var n = 0;
    Registry.forEach(function(Ln) { (Ln.Geometry ? Ln.Geometry.Coords : []).forEach(function(pl) { n += Math.max(0, pl.length - 1); }); });
    var xy = new Float64Array(n * 4), line = new Int32Array(n), k = 0;
    var px = function(p) { return [(p[1] + 180) / 360 * 256, (1 - Math.log(Math.tan(Math.PI / 4 + p[0] * Math.PI / 360)) / Math.PI) / 2 * 256]; };
    Registry.forEach(function(Ln, li) {
        (Ln.Geometry ? Ln.Geometry.Coords : []).forEach(function(pl) {
            var prev = pl.length ? px(pl[0]) : null;
            for (var i = 1; i < pl.length; i++) {
                var cur = px(pl[i]);
                xy[k * 4] = prev[0]; xy[k * 4 + 1] = prev[1]; xy[k * 4 + 2] = cur[0]; xy[k * 4 + 3] = cur[1]; line[k] = li; k++;
                prev = cur;
            }
        });
    });

    _hoverSegs = {xy: xy, line: line, n: k}; _hoverSegsRegistry = Registry; _hoverGrid = null;
    return _hoverSegs;
}

// The segments near the view, bucketed by screen cell; rebuilt when the map stops moving
function HoverGrid() {
    if (_hoverGrid && _hoverGrid.registry === Registry && _hoverGrid.zoom === LMap.getZoom()) return _hoverGrid;
    var S = HoverSegments(), zoom = LMap.getZoom(), scale = Math.pow(2, zoom), cell = HOVER_GRID_PX / scale, b = LMap.getPixelBounds();
    var pad = (b.max.x - b.min.x) * 0.5, x0 = (b.min.x - pad) / scale, y0 = (b.min.y - pad) / scale, x1 = (b.max.x + pad) / scale, y1 = (b.max.y + pad) / scale;
    var cells = new Map();
    for (var k = 0; k < S.n; k++) {
        var ax = S.xy[k * 4], ay = S.xy[k * 4 + 1], bx = S.xy[k * 4 + 2], by = S.xy[k * 4 + 3];
        var lx = Math.max(Math.min(ax, bx), x0), hx = Math.min(Math.max(ax, bx), x1), ly = Math.max(Math.min(ay, by), y0), hy = Math.min(Math.max(ay, by), y1);
        if (lx > hx || ly > hy) continue;
        for (var i = Math.floor(lx / cell); i <= Math.floor(hx / cell); i++)
            for (var j = Math.floor(ly / cell); j <= Math.floor(hy / cell); j++) {
                var key = i + ',' + j, list = cells.get(key);
                if (list) list.push(k); else cells.set(key, [k]);
            }
    }

    _hoverGrid = {registry: Registry, zoom: zoom, cell: cell, cells: cells, box: [x0, y0, x1, y1]};
    return _hoverGrid;
}

// How far below its own scale a mode is at this zoom: null = not hoverable yet, else extra pixels it must beat
function ModeHoverPenalty(modeId, zoom) {
    var md = Modes[modeId];
    if (!md || md.MajorZoom == null) return 0;
    var past = zoom - md.MajorZoom;
    if (past < -1) return null;
    return Math.max(0, HOVER_SETTLE_ZOOMS - past) * HOVER_NEW_MODE_PX;
}

// The line a pointer at latlng means, with the other lines running the same way there: {line, others} or null
function PickLine(latlng) {
    if (!LMap || !Registry || !Registry.length) return null;
    var G = HoverGrid(), S = _hoverSegs, zoom = LMap.getZoom(), scale = Math.pow(2, zoom), p = LMap.project(latlng, 0);
    if (p.x < G.box[0] || p.x > G.box[2] || p.y < G.box[1] || p.y > G.box[3]) return null;
    var best = {}, reach = (HOVER_MIN_PX + 12) / scale;
    for (var i = Math.floor((p.x - reach) / G.cell); i <= Math.floor((p.x + reach) / G.cell); i++)
        for (var j = Math.floor((p.y - reach) / G.cell); j <= Math.floor((p.y + reach) / G.cell); j++) (G.cells.get(i + ',' + j) || []).forEach(function(k) {
            var ax = S.xy[k * 4], ay = S.xy[k * 4 + 1], dx = S.xy[k * 4 + 2] - ax, dy = S.xy[k * 4 + 3] - ay, L2 = dx * dx + dy * dy;
            var t = L2 ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / L2)) : 0;
            var d = Math.hypot(p.x - ax - t * dx, p.y - ay - t * dy) * scale, li = S.line[k];
            if (best[li] === undefined || d < best[li]) best[li] = d;
        });

    var cands = [];
    Object.keys(best).forEach(function(li) {
        var Ln = Registry[li];
        if (!Ln || LineOff(Ln)) return;
        var pen = ModeHoverPenalty(Ln.ModeId, zoom), w = SelectedId === Ln.Id ? Ln.Weight * 3 : Ln.Weight, held = HoverLine && HoverLine.Id === Ln.Id ? HOVER_STICKY_PX : 0;
        if (pen === null || best[li] > Math.max(HOVER_MIN_PX, w / 2 + HOVER_PAD_PX) + held) return;          // the line already hovered holds on a little further, so its edge does not flicker
        cands.push({line: Ln, d: best[li], score: best[li] + pen - held / 2});
    });

    if (!cands.length) return null;
    cands.sort(function(a, b) { return a.score - b.score || a.line.ZIndex - b.line.ZIndex; });
    var top = cands[0];
    return {line: top.line, others: cands.slice(1).filter(function(c) { return c.line.ModeId === top.line.ModeId && Math.abs(c.d - top.d) < 2; }).map(function(c) { return c.line; })};
}

function LineHoverHtml(pick) {
    var Ln = pick.line, md = Modes[Ln.ModeId] || {};
    var row = function(L2) { return "<div class='HubLineContent'><span class='HubDot' style='background:" + L2.Color + "'></span><span><span class='OpTag'>" + EscapeHtml(L2.Operator) + "</span><span class='Separator'>•</span>" + EscapeHtml(L2.Name) + '</span></div>'; };
    var html = "<div class='LineTip' style='--line:" + Ln.Color + "'><div class='LineTipTop'><i></i><b>" + EscapeHtml(Ln.Name) + '</b></div><small>' + EscapeHtml(Ln.Operator) + ' · ' + EscapeHtml(md.Name || Ln.ModeName || '') + '</small>';
    if (pick.others.length) html += "<div class='ModeHeader'>Also on this track</div>" + pick.others.slice(0, 4).map(row).join('') + (pick.others.length > 4 ? "<div class='HubLineContent'>+" + (pick.others.length - 4) + ' more</div>' : '');
    return html + '</div>';
}

// While a line is hovered only its own stations stay on the map (Ln null: every station again)
function ShowHoverStations(Ln) {
    var on = Ln ? new Set(Ln.AllLineStations.map(StationGroupBase)) : null;
    Object.keys(StationMarkers).forEach(function(sn) {
        var m = StationMarkers[sn], el = m && m._icon;
        if (!el) return;
        var mine = !on || (m._members || [sn]).some(function(k) { return on.has(StationGroupBase(k)); });
        el.classList.toggle('hover-off', !mine);
    });
}

var _hoverHtml = '', _hoverLeave = null;
function ClearLineHover() {
    clearTimeout(_hoverLeave); _hoverLeave = null; _hoverHtml = '';
    if (HoverLine) ShowHoverStations(null);
    if (_hoverLayer) { LMap.removeLayer(_hoverLayer); _hoverLayer = null; }
    if (_hoverTip) { LMap.closeTooltip(_hoverTip); _hoverTip = null; }
    if (HoverLine && LMap) LMap.getContainer().classList.remove('line-hover');
    HoverLine = null;
}

function ShowLineHover(pick, latlng) {
    if (!HoverLine || HoverLine.Id !== pick.line.Id) {
        ClearLineHover();
        var Ln = pick.line, w = (SelectedId === Ln.Id ? Ln.Weight * 3 : Ln.Weight) + 3;
        _hoverLayer = L.layerGroup([
            L.polyline(Ln.Geometry.Coords, {pane: 'lineHoverPane', color: '#fff', weight: w + 5, opacity: 0.9, lineCap: 'round', lineJoin: 'round', interactive: false}),
            L.polyline(Ln.Geometry.Coords, {pane: 'lineHoverPane', color: Ln.Color, weight: w, opacity: 1, lineCap: 'round', lineJoin: 'round', interactive: false}),
        ]).addTo(LMap);

        _hoverTip = L.tooltip({direction: 'top', offset: [0, -14], className: 'StationTooltip LineHoverTip', pane: 'hoverTooltipPane'});
        HoverLine = Ln; LMap.getContainer().classList.add('line-hover'); ShowHoverStations(Ln);
    }

    clearTimeout(_hoverLeave); _hoverLeave = null;
    var html = LineHoverHtml(pick);
    if (html !== _hoverHtml) { _hoverTip.setContent(html); _hoverHtml = html; }          // the card is only redrawn when what it says changes
    _hoverTip.setLatLng(latlng); if (!LMap.hasLayer(_hoverTip)) LMap.openTooltip(_hoverTip);
}

// Pointer over a station dot, a pin or a panel: those have their own tooltips
function OverMarker(ev) {
    var t = ev && ev.target;
    return !!(t && t.closest && t.closest('.leaflet-marker-icon, .leaflet-tooltip, .leaflet-popup, .leaflet-control, path.leaflet-interactive'));
}

function OnLineHoverMove(e) {
    _hoverEvent = e;
    if (_hoverRaf) return;
    _hoverRaf = requestAnimationFrame(function() {
        _hoverRaf = null;
        var ev = _hoverEvent;
        if (!ev || Measure.on || OverMarker(ev.originalEvent)) { ClearLineHover(); return; }
        var pick = PickLine(ev.latlng);
        if (pick) ShowLineHover(pick, ev.latlng);
        else if (HoverLine && !_hoverLeave) _hoverLeave = setTimeout(ClearLineHover, HOVER_LEAVE_MS);          // a moment's slip off the line does not drop the hover
    });
}

function InitLineHover() {
    LMap.createPane('lineHoverPane');
    LMap.getPane('lineHoverPane').style.zIndex = 610;
    LMap.getPane('lineHoverPane').style.pointerEvents = 'none';
    LMap.on('mousemove', OnLineHoverMove);
    LMap.on('mouseout movestart zoomstart', function() { _hoverEvent = null; ClearLineHover(); });
    LMap.on('moveend', function() { _hoverGrid = null; });
}

// The station search: every named station with the lines that serve it (one entry per line and map), built here from what the page already has
function BuildSearchIndex(named, registries) {
    var index = {}, clean = function(k) { var cut = [' [', ' (', ' {'].map(function(s) { return k.indexOf(s); }).filter(function(i) { return i !== -1; }); return cut.length ? k.slice(0, cut[0]) : k; };
    Object.keys(named).forEach(function(key) {
        var d = named[key], e = {Label: d.Label || clean(key), Location: d.Location || [0, 0], Lines: []};
        if (d.Region) e.Region = d.Region.slice();
        index[key] = e;
    });

    registries.forEach(function(reg) {
        reg.forEach(function(L) {
            var line = {Name: L.Name || '', Operator: L.Operator || '', Color: L.Color || '#888', Id: L.Id || ''};
            (L.AllLineStations || []).forEach(function(sk) {
                var e = index[sk];
                if (e && !e.Lines.some(function(l) { return l.Id === line.Id; })) e.Lines.push(Object.assign({}, line));          // by id: a line on both maps is one entry per map
            });
        });
    });

    return index;
}

// Starts the page on its first map, whose data is in the page; later: the other maps' files
function StartPage(first, later, infoPoints) {
    var started = false, start = function() {
        if (started) return;
        started = true; LaterMaps = later;
        AddDataSet(first, JSON.parse(document.getElementById('MapData').textContent));
        InitializeMap(infoPoints);
    };
    requestAnimationFrame(function() { setTimeout(start); });          // once the splash is on screen
    setTimeout(start, 400);          // a tab in the background draws nothing: started all the same
}

function InitializeMap(infoPoints) {
    LMap = PageMap;          // web/start.js
    LMap.createPane('stationDotPane');
    LMap.getPane('stationDotPane').style.zIndex = 650;
    LMap.createPane('stationGroupPane');
    LMap.getPane('stationGroupPane').style.zIndex = 620;
    LMap.createPane('destMarkerPane');
    LMap.getPane('destMarkerPane').style.zIndex = 700;
    LMap.createPane('hoverTooltipPane');
    LMap.getPane('hoverTooltipPane').style.zIndex = 1090;          // over the line tags and station names
    ['tooltipPane', 'hoverTooltipPane'].forEach(function(n) { L.DomEvent.disableScrollPropagation(LMap.getPane(n)); });          // a scrolling tooltip scrolls, not the map
    InitLineHover();
    var popupContentEl = document.getElementById('PopupContent');
    if (popupContentEl) popupContentEl.addEventListener('wheel', function(e) { e.stopPropagation(); }, {passive: true});
    LoadDataSet(Object.keys(DataSets)[0]); Registry = GetActiveRegistry();
    InfoPoints = infoPoints || {};

    MarkMapInitialized();

    UpdateLineDetailButtons();
    ApplySwitchedRegistry();
    ApplyViewLabels();

    Object.assign(BasemapLayers, PageBasemaps);
    BasemapLayers['Glow'] = L.layerGroup();          // nothing under the lines
    ['Light', 'Satellite'].forEach(function(n) { var b = BasemapLayers[n]; if (!b) return; HealTiles(b); b.options.maxNativeZoom = b.options.maxNativeZoom || b.options.maxZoom; b.options.maxZoom = BASEMAP_MAX_ZOOM; });
    LMap.setMaxZoom(BASEMAP_MAX_ZOOM);

    InitLineStyle();
    RenderInfoMarkers();
    UpdateProjectMarkersVisibility();
    SyncStationDotsToggleUI();
    BuildByMode();
    RefreshStationDots();
    LMap.on('click', HandleMapClick);
    LMap.on('moveend zoomend', ScheduleStationDots);

    document.addEventListener('keydown', function(e) {
        var t = e.target, typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
        if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {          // / jumps to the search, as on most map sites
            var box = document.getElementById('SearchInput');
            if (box) { e.preventDefault(); if (IsPhone()) SetSheet('full'); else SetSidebarCollapsed(false); box.focus(); box.select(); }
            return;
        }

        if (e.key === 'Escape' && t && t.id === 'SearchInput') { t.blur(); return; }
        if (e.key === 'Escape') {
            if (IsModalOpen('StationBrowse')) {
                CloseStationBrowseModal();
            } else if (IsModalOpen('DestBrowse')) {
                CloseDestBrowseModal();
            } else if (IsModalOpen('ProjectBrowse')) {
                CloseProjectBrowseModal();
            } else if (CurrentStationPopup) {
                CloseStationPopup();
            } else if (SelectedId) {
                Reset();
            } else if (document.getElementById('InfoPopupOverlay').style.display === 'flex') CloseInfoPopup();
        }
    });

    SetSheet('peek');                                                  // phones start with the map, the sheet peeking

    InitTools();
    MarkDataLoaded();
    InitStationBrowseModal();
    InitDestBrowseModal();
    InitProjectBrowseModal();
    SyncDestinationToggleUI();

    RenderDestinationMarkers();
    InitExploreWidgets();

    LMap.on('zoomend', function() { UpdateDestinationMarkersVisibility(); UpdateProjectMarkersVisibility(); RefreshAllMarkerSizes(); });

    window.addEventListener('resize', Debounce(RefreshAllMarkerSizes, 200));

    var tileLoadCheck = setInterval(function() {
        var tiles = document.querySelectorAll('.leaflet-tile');
        var allLoaded = true;

        tiles.forEach(function(tile) {
            if (!tile.complete) allLoaded = false;
        });

        if (allLoaded && tiles.length > 0) { clearInterval(tileLoadCheck); MarkTilesLoaded(); }
    }, 100);

    setTimeout(function() {
        if (!MapLoadingState.tilesLoaded) MarkTilesLoaded();
    }, 3000);

    LMap.on('load', function() {
        setTimeout(function() {
            if (!MapLoadingState.tilesLoaded) MarkTilesLoaded();
        }, 500);
    });
}

function ShowStationPopupFromSearch(StationKey) {
    EnsureGroupMarkersExist(StationGroupMembers(StationKey));

    if (!Stations[StationKey] && !AllNodes[StationKey]) {
        CurrentStationPopup = null;
        ShowStationPopup(StationKey, false);
    } else {
        ShowStationPopup(StationKey, true);
    }

    CenterOnStation(StationKey);
}

// Centres a station picked from a list in the visible part of the map at the current zoom
function CenterOnStation(StationKey) {
    var keys = StationGroupMembers(StationKey);
    var pts = (keys.length ? keys : [StationKey]).map(function(k) {
        var S = Stations[k] || AllNodes[k];
        return S && S.Location;
    }).filter(Boolean);

    if (!pts.length) return;
    var lat = pts.reduce(function(a, p) { return a + p[0]; }, 0) / pts.length;
    var lon = pts.reduce(function(a, p) { return a + p[1]; }, 0) / pts.length;
    FlyToVisibleCenter([lat, lon], LMap.getZoom());
}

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
    marker.bindTooltip(key + ' · ' + (info.Type || 'Proposal'), {direction: 'top', offset: [0, -iconSize / 2], className: 'ProjectTooltip', sticky: false, pane: 'hoverTooltipPane'});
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
    return DEST_CATEGORY_CONFIG[cat] || (cat === 'Campuses' ? DEST_CATEGORY_CONFIG.Universities : null);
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

// Map controls: the panel opens from its button and closes by clicking outside or Escape
function ToggleLayersPanel(e, open) {
    if (e) e.stopPropagation();
    var ctl = document.getElementById('MapToolbar');
    if (!ctl) return;
    var shown = document.getElementById('LayersPanel').offsetWidth;
    ToggleToolsPanel(null, false);
    if (!IsPhone()) {          // desktop: the panel stays open beside the map until its button hides it; phones: it opens over the map
        if (open !== undefined) return;
        var shut = !!shown;
        if (CurrentStationPopup) CloseStationPopup();
        document.body.classList.remove('line-open');
        document.body.classList.toggle('layers-closed', shut); document.getElementById('LayersToggle').setAttribute('aria-expanded', String(!shut));
        return;
    }

    var next = open === undefined ? !ctl.classList.contains('open') : open;
    if (next) CloseExploreOverlays('style');
    ctl.classList.toggle('open', next);
    if (next) RenderSplitModes();
    var btn = document.getElementById('LayersToggle');
    if (btn) btn.setAttribute('aria-expanded', next ? 'true' : 'false');
}

document.addEventListener('click', function(e) {
    var ctl = document.getElementById('MapToolbar');
    if (ctl && /\b(open|tools)\b/.test(ctl.className) && !ctl.contains(e.target)) ToggleLayersPanel(null, false);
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
        var id = e.Label + '|' + (region[0] || '');           // a station split across platforms counts once
        if (seen[id] && seen[id].lines.length >= lines.length) return;
        seen[id] = { key: key, entry: e, lines: lines };
    });

    Object.keys(seen).forEach(function(id) { rows.push(seen[id]); });
    rows.sort(function(a, b) { return b.lines.length - a.lines.length || a.entry.Label.localeCompare(b.entry.Label); });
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
        return '<button class="StationPreviewRow" onclick="ShowStationPopupFromSearch(' + EscapeHtml(OmniJs(r.key)) + ')">' + SubThumbHtml(r.entry) +
            '<span class="StationPreviewText"><span class="StationPreviewName">' + EscapeHtml(r.entry.Label) + '</span>' +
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

// Trip planner: from a station, place, address or coordinates to another, on the lines shown, walking between nearby stations and flying if allowed
var TRIP_KMH = {'High-Speed Rail': 220, 'Intercity Rail': 110, 'Heavy Rail': 75, 'Heavy Metro': 45, 'Light Metro': 45, 'Light Rail': 30, 'Streetcar': 18, 'Monorail': 35, 'Peoplemover': 25}, TRIP_WAIT = {'High-Speed Rail': 20, 'Intercity Rail': 25, 'Heavy Rail': 10};          // how fast each mode runs (km/h, start to stop) and the wait to board it (minutes, else TRIP_WAIT_MIN)
var TRIP_WAIT_MIN = 4, TRIP_WALK_KMH = 4.5, TRIP_WALK_M = [800, 2500, 10000], TRIP_FLY = [150000, 750, 100], TRIP_WALK_COST = 3;          // walking: between stations up to [0] m, to or from the trip's ends up to [1] (or to the nearest station within [2]); flights no shorter than [0] m, at [1] km/h, plus [2] minutes at the airports; a minute walked weighs as much as [TRIP_WALK_COST] ridden
var TRIP_RIDE_S = [0.5, 4, 30, 3], TRIP_FAST = 6;          // seconds per minute of the trip, never under [1] or over [2] a leg, and [3] for a train to come in; fast-forwarded, TRIP_FAST times as quick
var Trip = {ends: [null, null], plan: null, layer: null, ride: null, graph: null};
var TripSidebarWas = null;          // whether the sidebar was hidden before the trip window took its place

function TripDist(a, b) { var k = Math.cos((a[0] + b[0]) * Math.PI / 360); return Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 111320 * k); }
function TripWalkMin(m) { return m * 1.25 / (TRIP_WALK_KMH * 1000 / 60); }
function TripWalkCost(m) { return TripWalkMin(m) * TRIP_WALK_COST; }

// Every station group (a station's platforms together) with the lines leaving it, rebuilt when the lines shown change
function TripGraph() {
    var key = LinesOffKey() + '|' + LineDetail + '|' + CurrentMapMode;
    if (Trip.graph && Trip.graph.reg === Registry && Trip.graph.key === key) return Trip.graph;
    var G = {reg: Registry, key: key, groups: {}, runs: {}, cells: {}}, grp = function(k) {
        var S = Stations[k], b = StationGroupBase(k); if (!S || !S.Location) return null;
        return G.groups[b] || (G.groups[b] = {id: b, ll: S.Location, lines: {}, walk: []});
    };

    Registry.forEach(function(Ln) {
        if (LineSwitchedOff(Ln)) return;
        var kmh = TRIP_KMH[Ln.ModeId] || 40;
        (Ln.Patterns || []).forEach(function(P, pi) {
            var st = P.Stations || [], lk = P.Ride ? 'ride:' + P.Ride.Key : Ln.Id + '#' + pi, n = st.length;          // a train that changes line is one ride whichever line it runs as
            for (var i = 0; i < n - (P.Ride ? 1 : 0); i++) {          // a pattern is a round trip: from its last stop it runs back to its first (a train's stretch as one line runs on as the next instead)
                var nx = st[(i + 1) % n], a = grp(st[i]), b = grp(nx); if (!a || !b || a === b || (i === n - 1 && n < 3)) continue;
                a.lines[lk] = Ln;
                (G.runs[a.id + '|' + lk] = G.runs[a.id + '|' + lk] || []).push({to: b.id, from: st[i], at: nx, ln: Ln, pi: pi, min: TripDist(a.ll, b.ll) * 1.2 / (kmh * 1000 / 60) + 0.5});
            }
        });
    });

    var cell = function(ll) { return Math.floor(ll[0] / 0.01) + ',' + Math.floor(ll[1] / 0.014); };          // about a kilometre square, to find stations near a point quickly
    Object.keys(G.groups).forEach(function(id) { var c = cell(G.groups[id].ll); (G.cells[c] = G.cells[c] || []).push(id); });
    G.near = function(ll, m) {
        var out = [], r = Math.ceil(m / 1000), y = Math.floor(ll[0] / 0.01), x = Math.floor(ll[1] / 0.014);
        for (var dy = -r; dy <= r; dy++) for (var dx = -r; dx <= r; dx++) (G.cells[(y + dy) + ',' + (x + dx)] || []).forEach(function(id) { var d = TripDist(ll, G.groups[id].ll); if (d <= m) out.push({id: id, d: d}); });
        return out;
    };

    Object.keys(G.groups).forEach(function(id) { var g = G.groups[id]; G.near(g.ll, TRIP_WALK_M[0]).forEach(function(n) { if (n.id !== id) g.walk.push(n); }); });
    Trip.graph = G;
    return G;
}

// The airports of this map, each with the stations that serve it
function TripAirports() {
    var A = (Destinations && Destinations.Airports) || {};
    return Object.keys(A).filter(function(n) { return DestExists(A[n], CurrentMapMode) && A[n].Location; }).map(function(n) {
        var by = A[n].StationsByMode, st = (by && by[CurrentMapMode]) || A[n].Stations || [];
        return {name: n, ll: A[n].Location, stations: st.map(StationGroupBase)};
    });
}

// A quickest way from one end to the other (Dijkstra over stations on foot, aboard each pattern of each line, and airports) -> legs, or null
function PlanTrip(from, to, flights) {
    var G = TripGraph(), air = flights ? TripAirports() : [], best = {}, prev = {}, heap = [];
    var push = function(s, c, p, how) {
        if (best[s] !== undefined && best[s] <= c) return;
        best[s] = c; prev[s] = {p: p, how: how}; heap.push([c, s]);
        for (var i = heap.length - 1; i > 0;) { var j = (i - 1) >> 1; if (heap[j][0] <= heap[i][0]) break; var t = heap[i]; heap[i] = heap[j]; heap[j] = t; i = j; }
    };

    var pop = function() {
        var top = heap[0], last = heap.pop();
        if (heap.length) {
            heap[0] = last;
            for (var i = 0;;) { var l = 2 * i + 1, r = l + 1, m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; var t = heap[i]; heap[i] = heap[m]; heap[m] = t; i = m; }
        }

        return top;
    };

    var reach = function(end) {          // the stations (and airports) an end can walk to: its own first, then any near, else the nearest
        var own = (end.stations || []).filter(function(b) { return G.groups[b]; }).map(function(b) { return {id: b, d: TripDist(end.ll, G.groups[b].ll)}; });
        var near = G.near(end.ll, TRIP_WALK_M[1]);
        if (!near.length && !own.length) near = G.near(end.ll, TRIP_WALK_M[2]).sort(function(a, b) { return a.d - b.d; }).slice(0, 1);
        return own.concat(near);
    };

    var startAir = air.filter(function(a) { return TripDist(a.ll, from.ll) <= TRIP_WALK_M[1]; }), endAir = air.filter(function(a) { return TripDist(a.ll, to.ll) <= TRIP_WALK_M[1]; });
    push('o', 0, null, null);
    var ends = {};
    reach(to).forEach(function(n) { ends['g|' + n.id] = Math.min(ends['g|' + n.id] === undefined ? Infinity : ends['g|' + n.id], TripWalkCost(n.d)); });
    endAir.forEach(function(a) { ends['a|' + a.name] = TripWalkCost(TripDist(a.ll, to.ll)); });
    var direct = TripDist(from.ll, to.ll);
    if (direct <= TRIP_WALK_M[1]) ends.o = TripWalkCost(direct);
    while (heap.length) {
        var top = pop(), c = top[0], s = top[1]; if (c > best[s]) continue;
        if (s === 'd') break;
        if (ends[s] !== undefined) push('d', c + ends[s], s, {t: 'walk'});
        if (s === 'o') {
            reach(from).forEach(function(n) { push('g|' + n.id, TripWalkCost(n.d), 'o', {t: 'walk'}); });
            startAir.forEach(function(a) { push('a|' + a.name, TripWalkCost(TripDist(a.ll, from.ll)), 'o', {t: 'walk'}); });
            continue;
        }

        var parts = s.split('|');
        if (parts[0] === 'g') {
            var g = G.groups[parts[1]];
            Object.keys(g.lines).forEach(function(lk) { var Ln = g.lines[lk]; push('r|' + g.id + '|' + lk, c + (TRIP_WAIT[Ln.ModeId] || TRIP_WAIT_MIN), s, {t: 'board'}); });
            g.walk.forEach(function(n) { push('g|' + n.id, c + TripWalkCost(n.d) + 1, s, {t: 'walk'}); });
            air.forEach(function(a) { if (a.stations.length ? a.stations.indexOf(g.id) !== -1 : TripDist(a.ll, g.ll) <= TRIP_WALK_M[0] * 2) push('a|' + a.name, c + 10, s, {t: 'walk'}); });
        } else if (parts[0] === 'r') {
            var lk = parts.slice(2).join('|');
            push('g|' + parts[1], c + 1, s, {t: 'alight'});
            (G.runs[parts[1] + '|' + lk] || []).forEach(function(r) { push('r|' + r.to + '|' + lk, c + r.min, s, {t: 'run', r: r}); });
        } else if (parts[0] === 'a') {
            var A = air.find(function(a) { return a.name === parts[1]; });
            air.forEach(function(B) { var d = TripDist(A.ll, B.ll); if (B !== A && d >= TRIP_FLY[0]) push('a|' + B.name, c + TRIP_FLY[2] + d / 1000 / TRIP_FLY[1] * 60, s, {t: 'fly'}); });
            (A.stations.length ? A.stations.filter(function(b) { return G.groups[b]; }) : G.near(A.ll, TRIP_WALK_M[0] * 2).map(function(n) { return n.id; })).forEach(function(b) { push('g|' + b, c + 10, s, {t: 'walk'}); });
        }
    }

    if (best.d === undefined) return null;
    var steps = [];
    for (var s = 'd'; prev[s] && prev[s].p !== null; s = prev[s].p) steps.unshift({s: s, from: prev[s].p, how: prev[s].how});
    return TripLegs(steps, from, to, G, air);
}

// The search's steps folded into legs: a walk, a ride on one line (every stop), or a flight
function TripLegs(steps, from, to, G, air) {
    var legs = [], where = function(s) {
        if (s === 'o') return {ll: from.ll, label: from.label};
        if (s === 'd') return {ll: to.ll, label: to.label};
        var p = s.split('|');
        if (p[0] === 'a') { var A = air.find(function(a) { return a.name === p[1]; }); return {ll: A.ll, label: A.name, air: true}; }
        return {ll: G.groups[p[1]].ll, label: StationGroupLabel(p[1]), group: p[1]};
    };

    steps.forEach(function(st) {
        var last = legs[legs.length - 1], h = st.how;
        if (h.t === 'run') {
            var lk = st.s.split('|').slice(2).join('|'), Ln = h.r.ln, same = last && last.t === 'ride' && last.lk === lk;
            if (same && last.line === Ln) { last.stops.push(h.r.at); last.to = where(st.s); }
            else legs.push({t: 'ride', lk: lk, pi: h.r.pi, line: Ln, stops: [h.r.from, h.r.at], from: where(st.from), to: where(st.s), stay: !!same});          // stay: the same train, running on as another line
        } else if (h.t === 'walk') {
            var a = where(st.from), b = where(st.s), own = function(end, g) { return !!g && (end.stations || []).indexOf(g) !== -1; };
            if ((a.air && b.group) || (a.group && b.air) || (st.from === 'o' && own(from, b.group)) || (st.s === 'd' && own(to, a.group))) return legs.push({t: 'walk', near: true, from: a, to: b, pts: [a.ll, b.ll]});          // a station serving a place or an airport stands for it
            if (!(a.air || b.air) && (TripDist(a.ll, b.ll) < 30 || (a.label === b.label && TripDist(a.ll, b.ll) < 400))) return;          // a station's own platforms, or an end at its station
            if (last && last.t === 'walk' && !last.near) { last.to = b; last.pts.push(b.ll); }
            else legs.push({t: 'walk', from: a, to: b, pts: [a.ll, b.ll]});
        } else if (h.t === 'fly') legs.push({t: 'fly', from: where(st.from), to: where(st.s)});
    });

    legs.forEach(function(l) {          // each leg's minutes and the path it is drawn along
        if (l.t === 'walk') { l.m = l.pts.reduce(function(t, p, i) { return i ? t + TripDist(l.pts[i - 1], p) : 0; }, 0); l.min = TripWalkMin(l.m); l.path = l.pts; }
        else if (l.t === 'fly') { l.m = TripDist(l.from.ll, l.to.ll); l.min = TRIP_FLY[2] + l.m / 1000 / TRIP_FLY[1] * 60; l.path = TripArc(l.from.ll, l.to.ll); }
        else { l.path = TripRidePath(l.line, l.stops); l.min = 0; for (var i = 1; i < l.stops.length; i++) l.min += TripDist(Stations[l.stops[i - 1]].Location, Stations[l.stops[i]].Location) * 1.2 / ((TRIP_KMH[l.line.ModeId] || 40) * 1000 / 60) + 0.5; }
    });

    var kept = legs.filter(function(l) { return !l.near; });
    if (kept.length) legs = kept;          // unless the trip is nothing else
    if (to.dest && legs.length > 1 && legs[legs.length - 1].t === 'walk' && legs[legs.length - 2].t === 'ride') legs.pop();          // a trip to a place is over where the train is left, not at the place's point on the map
    legs.forEach(function(l, i) {          // a flight runs from the station before it to the station after it
        if (l.t !== 'fly') return;
        if (legs[i - 1]) l.from = {ll: legs[i - 1].to.ll, label: l.from.label, air: true};
        if (legs[i + 1]) l.to = {ll: legs[i + 1].from.ll, label: l.to.label, air: true};
        l.path = TripArc(l.from.ll, l.to.ll);
    });

    return {legs: legs};
}

// A flight drawn as a gentle arc
function TripArc(a, b) {
    var out = [], mx = (a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.12, my = (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.12;
    for (var i = 0; i <= 48; i++) { var t = i / 48, u = 1 - t; out.push([u * u * a[0] + 2 * u * t * mx + t * t * b[0], u * u * a[1] + 2 * u * t * my + t * t * b[1]]); }
    return out;
}

// A train that changes line along its run (each line has its stretch as a pattern, sharing one Ride key): its stops round the whole run, each with the line it leaves as
var _rides = null, _ridesRegistry = null;
function RideCycle(key) {
    if (_ridesRegistry !== Registry) {
        var parts = {}; _rides = {}; _ridesRegistry = Registry;
        Registry.forEach(function(Ln) { (Ln.Patterns || []).forEach(function(P) { if (P.Ride) (parts[P.Ride.Key] = parts[P.Ride.Key] || [])[P.Ride.Part] = {Ln: Ln, P: P}; }); });
        Object.keys(parts).forEach(function(k) {
            var all = parts[k].filter(Boolean), st = [], ln = [], add = function(s, M) { if (Stations[s] && Stations[s].Location) { st.push(s); ln.push(M); } };
            all.forEach(function(x) { x.P.Stations.slice(0, -1).forEach(function(s) { add(s, x.Ln); }); });          // each stretch ends where the next begins
            var z = all[all.length - 1], end = z.P.Stations[z.P.Stations.length - 1]; if (end !== all[0].P.Stations[0]) add(end, z.Ln);          // a run that does not come round to its start
            _rides[k] = {st: st, ln: ln, first: all[0].P};
        });
    }

    return _rides[key];
}

// A run stop to stop in pieces [{path, line, stops}]: aboard a train that changes line (lines: the line it leaves each stop as), each stretch along its own line's track
function TripRunParts(Ln, seq, lines) {
    var out = [];
    for (var a = 0, b; a < seq.length - 1; a = b) {
        var M = lines ? lines[a] : Ln; for (b = a + 1; b < seq.length - 1 && (lines ? lines[b] : Ln) === M; b++);
        out.push({path: TripRidePath(M, seq.slice(a, b + 1)), line: M, stops: seq.slice(a, b + 1)});
    }

    return out;
}

function TripRunPath(Ln, seq, lines) { return [].concat.apply([], TripRunParts(Ln, seq, lines).map(function(p) { return p.path; })); }
function RoamLineNow() { var R = Roam; return R.lines ? R.lines[Math.max(0, Math.min(R.moving ? R.k - 1 : R.k, R.lines.length - 1))] : R.line; }          // the line the train runs as now

// A ride along its line's own track, stop to stop: each hop the shortest stretch of any of the line's paths that passes both stops
function TripRidePath(Ln, stops) {
    var polys = (Ln.Geometry && Ln.Geometry.Coords) || [], out = [], pick = null;
    var spots = function(pl, q) {          // every place a path passes q (a path out and back passes twice) -> [distance, segment, fraction, along]
        var k = Math.cos(q[0] * Math.PI / 180), got = [], run = null;
        for (var i = 0; i + 1 < pl.length; i++) {
            var ax = pl[i][1] * k, ay = pl[i][0], ex = pl[i + 1][1] * k - ax, ey = pl[i + 1][0] - ay, l = ex * ex + ey * ey, t = l ? Math.max(0, Math.min(1, ((q[1] * k - ax) * ex + (q[0] - ay) * ey) / l)) : 0, d = Math.hypot(ax + ex * t - q[1] * k, ay + ey * t - q[0]);
            if (d > 0.003) { run = null; continue; }
            if (!run || d < run[0]) { if (!run) got.push(run = []); run.length = 0; run.push(d, i, t, i + t); }
        }

        return got;
    };

    for (var h = 1; h < stops.length; h++) {
        var A = Stations[stops[h - 1]].Location, B = Stations[stops[h]].Location, last = pick, pick = null;
        polys.forEach(function(pl) { var sa = spots(pl, A), sb = spots(pl, B); sa.forEach(function(a) { sb.forEach(function(b) {          // backwards along a path, or off the track the last hop ended on, only when nothing else fits
            var c = Math.abs(a[3] - b[3]) * 1e-4 + a[0] + b[0] + (a[3] > b[3] ? 1 : 0) + (last && (last.pl !== pl || Math.abs(last.b[3] - a[3]) > 2) ? 1 : 0);
            if (!pick || c < pick.c) pick = {pl: pl, a: a, b: b, c: c};
        }); }); });
        if (!pick) { out.push(A, B); continue; }          // no path near these stops: straight between them
        var pl = pick.pl, a = pick.a, b = pick.b, at = function(p) { var q = pl[p[1]], r = pl[Math.min(p[1] + 1, pl.length - 1)]; return [q[0] + (r[0] - q[0]) * p[2], q[1] + (r[1] - q[1]) * p[2]]; }, seg = [at(a)];
        if (a[3] <= b[3]) for (var i = a[1] + 1; i <= b[1]; i++) seg.push(pl[i]);
        else for (var i = a[1]; i > b[1]; i--) seg.push(pl[i]);
        seg.push(at(b));
        out.push.apply(out, seg);
    }

    return out;
}

// The window: two ends, each found by search, then the trip drawn on the map
function OpenTripModal(fromKey) {
    if (LineDetail !== 'detailed') return;
    if (!IsPhone() && !IsModalOpen('Trip')) { TripSidebarWas = document.getElementById('Sidebar').classList.contains('collapsed'); SetSidebarCollapsed(true); }          // the window takes the sidebar's place
    SetModalOpen('Trip', true); RoamHide();
    var k = fromKey && (Stations[fromKey] ? fromKey : StationGroupMembers(fromKey)[0]);          // a station's panel gives its group, or one platform
    if (k && Stations[k] && Stations[k].Location) { CloseStationPopup(); SetTripEnd(0, {label: StationGroupLabel(StationGroupBase(k)), ll: Stations[k].Location, stations: [StationGroupBase(k)]}); }
    var input = document.getElementById(Trip.ends[0] ? 'TripToInput' : 'TripFromInput');
    if (input) setTimeout(function() { input.focus(); }, 50);
}

function CloseTripModal() {
    if (!IsPhone() && TripSidebarWas === false) SetSidebarCollapsed(false);
    SetModalOpen('Trip', false); TripSidebarWas = null;
    ClearTripMap();
    if (Roam && !Trip.ride) RoamAt(Roam.ll);
}

function SwapTripEnds() {
    Trip.ends.reverse();
    ['TripFromInput', 'TripToInput'].forEach(function(id, i) { document.getElementById(id).value = Trip.ends[i] ? Trip.ends[i].label : ''; });
    RunTrip();
}

// Suggestions for what is typed: coordinates, stations, places, then a street address looked up online
var TripSuggestions = [[], []];
function OnTripInput(i) {
    var input = document.getElementById(i ? 'TripToInput' : 'TripFromInput'), q = OmniNorm(input.value.trim()), out = [];
    Trip.ends[i] = null;
    var m = input.value.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180) out.push({kind: 'Coordinates', label: (+m[1]).toFixed(5) + ', ' + (+m[2]).toFixed(5), ll: [+m[1], +m[2]]});
    if (q.length >= 2) {
        OmniIndex = OmniIndex || BuildOmniIndex();
        var shown = ComputeVisibleStationKeys();
        OmniOnePerStation(OmniMatch(OmniIndex.stations, q, function(st) { return shown.has(st.key) && LinesInView(st.entry).length > 0; })).slice(0, 6).forEach(function(st) {
            out.push({kind: 'Station', label: StationGroupLabel(StationGroupBase(st.key)), sub: (st.entry.Region || []).slice(0, 2).join(', '), ll: st.entry.Location, stations: [StationGroupBase(st.key)]});
        });

        OmniMatch(OmniIndex.places, q, function(p) { var d = Destinations[p.cat][p.name]; return d && d.Location && DestExists(d, CurrentMapMode); }).slice(0, 5).forEach(function(p) {
            out.push(TripPlace(p.cat, p.name));
        });

        if (q.length >= 4 && !m) out.push({kind: 'Address', label: 'Look up “' + input.value.trim() + '”', lookup: input.value.trim()});
    }

    ShowTripSuggestions(i, out);
}

// A place as a trip end: its stations stand for it
function TripPlace(cat, name) { var d = Destinations[cat][name], by = d.StationsByMode; return {kind: OmniPlaceCategory(cat).label, label: name, ll: d.Location, stations: ((by && by[CurrentMapMode]) || d.Stations || []).map(StationGroupBase), dest: name}; }

// The places of a kind in the big window, with their pictures: the one picked there fills the field in use, else the first empty
var TripBrowseFor = null;
function TripBrowse(cat) {
    var i = Trip.focus != null ? Trip.focus : Trip.ends[0] ? 1 : 0;
    HideTripSuggestions(0); HideTripSuggestions(1);
    OpenDestBrowseModal(cat);
    TripBrowseFor = i;
    document.getElementById('DestBrowseModal').classList.add('for-trip');
}

function ShowTripSuggestions(i, out) {
    TripSuggestions[i] = out;
    var box = document.getElementById(i ? 'TripToSuggest' : 'TripFromSuggest');
    box.innerHTML = out.map(function(s, k) { return '<button class="TripSuggestRow" onmousedown="event.preventDefault(); PickTripSuggestion(' + i + ', ' + k + ')"><span class="TripSuggestKind">' + EscapeHtml(s.kind) + '</span><span class="TripSuggestLabel">' + EscapeHtml(s.label) + '</span>' + (s.sub ? '<span class="TripSuggestSub">' + EscapeHtml(s.sub) + '</span>' : '') + '</button>'; }).join('');
    box.classList.toggle('show', out.length > 0);
}

function OnTripKey(e, i) {
    if (e.key === 'Enter' && TripSuggestions[i].length) { e.preventDefault(); PickTripSuggestion(i, 0); }
    if (e.key === 'Escape') { e.stopPropagation(); HideTripSuggestions(i); }
}

function HideTripSuggestions(i) { var box = document.getElementById(i ? 'TripToSuggest' : 'TripFromSuggest'); if (box) box.classList.remove('show'); }

// A street address or place name found with OpenStreetMap's search, then offered like any other suggestion
function PickTripSuggestion(i, k) {
    var s = TripSuggestions[i][k]; if (!s) return;
    if (!s.lookup) { SetTripEnd(i, s); return; }
    var box = document.getElementById(i ? 'TripToSuggest' : 'TripFromSuggest');
    box.innerHTML = '<div class="TripSuggestNote">Looking up…</div>';
    fetch('https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=us,ca,mx,cu,do,ht,jm,bs,pr,pa,cr,ni,hn,sv,gt,bz&q=' + encodeURIComponent(s.lookup))
        .then(function(r) { return r.json(); })
        .then(function(res) {
            TripSuggestions[i] = res.map(function(r) { var n = r.display_name.split(', '), k = /^\d/.test(n[0]) ? 0 : /^\d/.test(n[1] || '') ? 1 : -1, label = k < 0 ? n.slice(0, 2).join(', ') : n.slice(0, k).concat(n[k] + ' ' + (n[k + 1] || '')).join(', '); return {kind: 'Address', label: label.trim(), sub: n.slice(k < 0 ? 2 : k + 2, (k < 0 ? 2 : k + 2) + 2).join(', '), ll: [+r.lat, +r.lon]}; });          // a house number goes with its street
            box.innerHTML = TripSuggestions[i].length ? TripSuggestions[i].map(function(r, j) { return '<button class="TripSuggestRow" onmousedown="event.preventDefault(); PickTripSuggestion(' + i + ', ' + j + ')"><span class="TripSuggestKind">Address</span><span class="TripSuggestLabel">' + EscapeHtml(r.label) + '</span><span class="TripSuggestSub">' + EscapeHtml(r.sub) + '</span></button>'; }).join('') : '<div class="TripSuggestNote">Nothing found</div>';
        })
        .catch(function() { box.innerHTML = '<div class="TripSuggestNote">The address search is unavailable</div>'; });
}

// The planner open (and not being ridden): the map picks its ends
function TripPicking() { return IsModalOpen('Trip') && !Trip.ride; }

// A station (SN) or spot clicked on the map made the end being filled in: the field last in use, else the first empty
function TripPickMap(ll, SN) {
    var i = Trip.focus != null ? Trip.focus : Trip.ends[0] ? 1 : 0, g = SN && StationGroupBase(SN);
    SetTripEnd(i, g ? {label: StationGroupLabel(g), ll: ll, stations: [g]} : TripSpot(ll));
}

function TripSpot(ll) { var n = TripGraph().near(ll, 1000).sort(function(a, b) { return a.d - b.d; })[0]; return {label: n ? 'Near ' + StationGroupLabel(n.id) : 'Point on the map', ll: ll}; }

function SetTripEnd(i, end) {
    Trip.ends[i] = end;
    document.getElementById(i ? 'TripToInput' : 'TripFromInput').value = end.label;
    HideTripSuggestions(i);
    if (!i && !Trip.ends[1]) document.getElementById('TripToInput').focus();
    RunTrip();
}

// The trip worked out and listed, and drawn on the map with the lines it takes picked out
function RunTrip() {
    var res = document.getElementById('TripResult');
    ClearTripMap();
    if (!Trip.ends[0] || !Trip.ends[1]) { res.innerHTML = ''; return; }
    var plan = PlanTrip(Trip.ends[0], Trip.ends[1], document.getElementById('TripFlights').checked);
    Trip.plan = plan;
    if (!plan) { res.innerHTML = '<div class="TripNone">No way there on the lines shown' + (document.getElementById('TripFlights').checked ? '' : ' (try allowing flights)') + '.</div>'; return; }
    var html = '<ol class="TripLegs">';
    plan.legs.forEach(function(l) {
        if (l.t === 'walk') html += '<li class="TripLeg walk"><span class="TripLegIcon"></span><div><b>Walk</b> to ' + EscapeHtml(l.to.label) + '</div></li>';
        else if (l.t === 'fly') html += '<li class="TripLeg fly"><span class="TripLegIcon">' + Ico('plane', 17) + '</span><div><b>Fly</b> to ' + EscapeHtml(l.to.label) + '<small>' + TripLength(l.m) + '</small></div></li>';
        else html += '<li class="TripLeg ride" style="--line:' + l.line.Color + '"><span class="TripLegIcon"></span><div>' + (l.stay ? '<em class="TripStay">Stay aboard as</em> ' : '') + '<span class="TripLine" style="background:' + l.line.Color + ';color:' + BadgeInk(l.line.Color) + '">' + EscapeHtml(l.line.Name) + '</span> ' + EscapeHtml(l.line.Operator) + '<br>' + EscapeHtml(l.from.label) + ' to ' + EscapeHtml(l.to.label) + '<small>' + (l.stops.length - 1) + (l.stops.length === 2 ? ' stop' : ' stops') + '</small></div></li>';
    });

    res.innerHTML = html + '</ol><button class="TripGo" onclick="StartTripRide()">Start trip</button>';
    DrawTrip(plan, null);
    var b = L.latLngBounds(plan.legs.reduce(function(a, l) { return a.concat(l.path); }, []));
    if (b.isValid()) LMap.fitBounds(b, {paddingTopLeft: [440, 60], paddingBottomRight: [60, 60], maxZoom: 16});
}

function TripLength(m) { return m < 1000 ? Math.round(m / 10) * 10 + ' m' : (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km'; }

function TripPanes() { [['tripPane', 615], ['tripStopPane', 1000], ['tripVehiclePane', 1100]].forEach(function(p) { if (!LMap.getPane(p[0])) { var el = LMap.createPane(p[0]); el.style.zIndex = p[1]; el.style.pointerEvents = 'none'; } }); }          // the route under the platforms, the stops ridden over it, the traveller over everything
// Plain dots for the stops of a ride, on its route
function TripStopDots(keys, layer, path) { keys.forEach(function(k) { var S = Stations[k]; if (S && S.Location) layer.addLayer(L.circleMarker(TripStopAt(k, path), {pane: 'tripStopPane', interactive: false, radius: 4.5, color: '#1f2937', weight: 2, fillColor: '#fff', fillOpacity: 1})); }); }

// The trip on the map: its rides in their lines' colours, walks dashed, flights as arcs; `only` draws just that leg (on the ride)
function DrawTrip(plan, only) {
    TripPanes();
    if (Trip.layer) Trip.layer.remove();
    var g = Trip.layer = L.layerGroup().addTo(LMap), o = {pane: 'tripPane', interactive: false, lineCap: 'round', lineJoin: 'round'};
    (only ? [only] : plan.legs).forEach(function(l) {
        if (l.t === 'ride') { var full = TripPlatformEnds(l.path, l.stops); L.polyline(full, Object.assign({color: '#fff', weight: 10}, o)).addTo(g); L.polyline(full, Object.assign({color: l.line.Color, weight: 6}, o)).addTo(g); }
        else L.polyline(l.path, Object.assign({color: '#334155', weight: l.t === 'fly' ? 2.5 : 3, dashArray: l.t === 'fly' ? '7 8' : '1 7'}, o)).addTo(g);
    });

    (only ? [only] : plan.legs).forEach(function(l) { if (l.t === 'ride' || l.t === 'fly') [l.from, l.to].forEach(function(p) { L.circleMarker(p.ll, Object.assign({radius: 5, color: '#0f172a', weight: 2.5, fillColor: '#fff', fillOpacity: 1}, o)).addTo(g); }); });
    ScheduleLineBadges();
}

function ClearTripMap() {
    if (Trip.ride) StopTripRide();
    if (Trip.layer) { Trip.layer.remove(); Trip.layer = null; }
    Trip.plan = null;
}

// Go: a dot riding the trip leg by leg, zoomed in, every other line hidden
function StartTripRide() {
    var plan = Trip.plan; if (!plan) return;
    SetModalOpen('Trip', false); RoamCore(plan.legs[0].path[0]); RoamHide();
    var dot = L.circleMarker(plan.legs[0].path[0], {pane: 'tripVehiclePane', radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false}).addTo(LMap);
    Trip.ride = {plan: plan, dot: dot, leg: -1, t0: 0, paused: 0, raf: 0};
    document.getElementById('TripRideHud').classList.add('show');
    NextTripLeg();
    TravelRoute(plan.legs.map(function(l) { return [l.path, l.t === 'ride' ? l.line.Color : '#334155', l.t !== 'ride']; }));
}

function NextTripLeg() {
    var R = Trip.ride; if (!R) return;
    R.leg++; R.fast = false; TripFastMark();
    var l = R.plan.legs[R.leg], hud = document.getElementById('TripRideText');
    [R.plane, R.train].forEach(function(m) { if (m) m.remove(); }); R.plane = R.train = null;
    if (!l) { hud.innerHTML = '<b>Arrived</b> at ' + EscapeHtml((Trip.ends[1] || {}).dest || R.plan.legs[R.plan.legs.length - 1].to.label); document.getElementById('TripRidePause').hidden = true; R.dot.setStyle({opacity: 1, fillOpacity: 1}); TravelSync(); setTimeout(function() { if (Trip.ride === R) EndTripRide(); }, 1500); return; }
    DrawTrip(R.plan, l);
    var appr = l.t === 'ride' ? TripApproach(l) : null, mover = function(cls, svg, w, h) { return L.marker(appr ? appr[0] : l.path[0], {pane: 'tripVehiclePane', interactive: false, icon: L.divIcon({className: cls, html: svg, iconSize: [w, h], iconAnchor: [w / 2, h / 2]})}).addTo(LMap); };
    if (appr) L.polyline(appr, {pane: 'tripPane', interactive: false, color: l.line.Color, weight: 4, opacity: 0.4, lineCap: 'round'}).addTo(Trip.layer);          // the stretch the train comes in along
    if (l.t === 'fly') R.plane = mover('TripPlane', TripPlaneSvg(), 30, 30);
    if (l.t === 'ride') TripStopDots(l.stops, Trip.layer, l.path);
    if (l.t === 'ride') R.train = mover('TripTrain', TripTrainSvg(l.line.Color), 12, 28);
    TurnAlong(R.plane || R.train, appr || l.path);
    R.dot.setLatLng(l.path[0]); R.dot.setStyle({opacity: R.plane ? 0 : 1, fillOpacity: R.plane ? 0 : 1}); R.dot.bringToFront();
    var secs = Math.max(TRIP_RIDE_S[1], Math.min(TRIP_RIDE_S[2], l.min * TRIP_RIDE_S[0])) * (l.t === 'fly' ? 0.75 : 1), calm = function(f) { return f * f * (3 - 2 * f); };          // a train pulls out and pulls up
    R.phases = (appr ? [{path: appr, secs: TRIP_RIDE_S[3], ease: function(f) { return 1 - (1 - f) * (1 - f); }}] : []).concat([{path: l.path, secs: secs, ease: l.t === 'ride' ? calm : null, aboard: true}]);
    hud.innerHTML = l.t === 'walk' ? '<b>Walking</b> to ' + EscapeHtml(l.to.label) : l.t === 'fly' ? '<b>Flying</b> to ' + EscapeHtml(l.to.label) : (l.stay ? 'Running on as ' : '') + TripLineTag(l.line) + ' to ' + EscapeHtml(l.to.label);
    Travel.zoom = l.t === 'fly' ? 4 : 11; TravelSync();
    if (!Travel.free) TravelView();          // zoomed in all the way but in the air
    if (l.t === 'ride') TravelAhead(l.path);
    TripPhase(0);
}

// The stretch of line a train runs before calling at a leg's first stop, or null where it starts out or turns back
function TripApproach(l) {
    if (l.stay) return null;          // already aboard
    var st = (l.line.Patterns[l.pi] || {}).Stations || [], n = st.length, i = 0;
    while (i < n && !(st[i] === l.stops[0] && st[(i + 1) % n] === l.stops[1])) i++;
    if (!i || i >= n || StationGroupBase(st[i - 1]) === StationGroupBase(st[(i + 1) % n])) return null;
    return TripRidePath(l.line, [st[i - 1], st[i]]);
}

// One part of a leg: the train coming in, or the leg itself
function TripPhase(i) {
    var R = Trip.ride, path = R.phases[i].path, cum = [0];
    for (var k = 1; k < path.length; k++) cum.push(cum[k - 1] + TripDist(path[k - 1], path[k]));
    R.ph = i; R.cum = cum; R.el = 0; R.last = performance.now(); R.paused = 0; document.getElementById('TripRidePause').textContent = 'Pause';
    if (R.train && R.phases[i].aboard) R.dot.setStyle({opacity: 0, fillOpacity: 0});          // aboard: the train is you
    cancelAnimationFrame(R.raf); R.raf = requestAnimationFrame(TripRideFrame);
}

function TripRideFrame(now) {
    var R = Trip.ride; if (!R || R.paused) return;
    R.el += (now - R.last) / 1000 * (R.fast ? TRIP_FAST : 1); R.last = now;          // fast-forwarded, the time runs faster
    var l = R.plan.legs[R.leg], phases = R.phases, ph = phases[R.ph], f = Math.min(1, R.el / ph.secs), at = PathAt(ph.path, R.cum, (ph.ease ? ph.ease(f) : f) * R.cum[R.cum.length - 1]), p = at.p, mover = R.plane || R.train;
    if (mover) TurnMarker(mover.setLatLng(p), at);
    if (ph.aboard) { R.dot.setLatLng(p); TravelAt(p); if (l.t !== 'fly' && !Travel.free) TravelPan(p); }
    if (f >= 1) { setTimeout(function() { if (Trip.ride === R && R.phases === phases) R.ph + 1 < phases.length ? TripPhase(R.ph + 1) : NextTripLeg(); }, 700 / (R.fast ? TRIP_FAST : 1)); return; }
    R.raf = requestAnimationFrame(TripRideFrame);
}

// The segment under way fast-forwarded
function TripFastForward() { var R = Trip.ride; if (R && R.plan.legs[R.leg]) { R.fast = true; TripFastMark(); } }
function TripFastMark() { var b = document.getElementById('TripRideFast'), R = Trip.ride; if (b) { b.disabled = !!(R && R.fast); b.innerHTML = R && R.fast ? 'Fast-forwarding' : 'Fast-forward' + Ico('forward', 14); } }

function ToggleTripPause() {
    var R = Trip.ride; if (!R) return;
    if (R.paused) { R.last = performance.now(); R.paused = 0; R.raf = requestAnimationFrame(TripRideFrame); }
    else { R.paused = performance.now(); cancelAnimationFrame(R.raf); }
    document.getElementById('TripRidePause').textContent = R.paused ? 'Resume' : 'Pause';
}

function StopTripRide() {
    var R = Trip.ride; if (!R) return;
    cancelAnimationFrame(R.raf); [R.dot, R.plane, R.train].forEach(function(m) { if (m) m.remove(); }); Trip.ride = null;
    document.getElementById('TripRideHud').classList.remove('show');
    document.getElementById('TripRidePause').hidden = false; document.getElementById('TripRidePause').textContent = 'Pause';
    TravelSync();
}

// Leaving the ride: back to the trip window, the trip drawn again
// A stop of a ride on its route, beside its platform (or the platform itself, where the route falls short of it)
function TripStopAt(k, path) { var S = Stations[k].Location, p = path && path.length ? TripOnPath(path, S) : S; return TripDist(p, S) <= 100 ? p : S; }

// Where a ride's traveller gets off: beside its last stop
function TripAlightAt(l) { return TripStopAt(l.stops[l.stops.length - 1], l.path); }

function EndTripRide() {
    var R = Trip.ride; if (!R) return;
    var aim = Trip.ends[1] && Trip.ends[1].dest, legs = R.plan.legs, last = legs[legs.length - 1], done = R.leg >= legs.length, c = R.dot.getLatLng(), g = done && last.to.group;
    StopTripRide(); ClearTripMap(); TripSidebarWas = null;
    RoamAt(done && last.t === 'ride' ? TripAlightAt(last) : g ? TripGraph().groups[g].ll : done ? last.to.ll : [c.lat, c.lng]);          // off a train, where it stopped
    if (done && aim) RoamWelcome(aim);
}

document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    if (document.body.classList.contains('welcoming')) CloseRoamWelcome();
    else if (IsModalOpen('Roam')) CloseRoamMenu();          // backing out one step at a time: a window, looking around, then exploring altogether
    else if (Trip.ride) EndTripRide();
    else if (IsModalOpen('Trip')) CloseTripModal();
    else if (RoamPicking) StopRoamPick();
    else if (Roam && Travel.free) TravelLook(false);
    else if (Roam) StopRoam();
});

// A point s metres along a path, with the stretch it is on
function PathAt(path, cum, s) {
    var i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    var a = path[i - 1], b = path[Math.min(i, path.length - 1)], span = cum[i] - cum[i - 1], t = span ? (s - cum[i - 1]) / span : 1;
    return {p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], a: a, b: b, span: span};
}

function TurnAlong(m, path) { if (m && path && path.length > 1) TurnMarker(m, PathAt(path, [0, TripDist(path[0], path[1])], 0)); }          // nose along a path, before it moves
function TurnMarker(m, at) { if (at.span) m.getElement().firstChild.style.transform = 'rotate(' + Math.atan2((at.b[1] - at.a[1]) * Math.cos(at.p[0] * Math.PI / 180), at.b[0] - at.a[0]) * 180 / Math.PI + 'deg)'; }          // nose along the way
function TripPlaneSvg() { return '<svg viewBox="0 0 24 24"><path d="M12 2l1.5 7 7.5 4v2l-7.5-2.5-.5 5.5 2.5 2v1.5l-3.5-1-3.5 1V20l2.5-2-.5-5.5L3 15v-2l7.5-4z"/></svg>'; }
function TripTrainSvg(color) { return '<svg viewBox="0 0 12 28"><rect x="1" y="1" width="10" height="26" rx="4" fill="' + color + '"/></svg>'; }
function TripLineTag(Ln) { return '<span class="TripLine" style="background:' + Ln.Color + ';color:' + BadgeInk(Ln.Color) + '">' + EscapeHtml(Ln.Name) + '</span>'; }

// Travelling (exploring, or riding a trip): the map follows the traveller zoomed in, other lines hidden aboard a train, and a minimap in the corner opens the whole map
var Travel = {free: false, mini: null, dot: null, route: null, zoom: 11, locked: null, snaps: false};
function Travelling() { return !!(Trip.ride || Roam); }
function TravelAboard() { var R = Trip.ride, l = R && R.plan.legs[R.leg]; return R ? !!l && l.t === 'ride' : !!(Roam && Roam.line); }
function TravelSync() {
    var on = Travelling(); if (!on) Travel.free = false;
    var hide = on && !Travel.free && TravelAboard();
    if (hide !== TravelHide) { TravelHide = hide; Reset(); RefreshStationDots(); }
    else if (on !== !!Travel.was) RefreshStationDots();
    Travel.was = on;
    document.body.classList.toggle('travelling', on && !Travel.free);
    document.body.classList.toggle('looking', on && Travel.free);
    document.body.classList.toggle('look-pick', RoamAsking());
    TravelLock(on && !Travel.free); TravelUnder();
    if (!on) return;
    SwitchBasemapMark();
    if (!Travel.mini) {
        var b = BasemapLayers.Light;
        Travel.mini = L.map('TravelMini', {zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, center: LMap.getCenter(), zoom: Travel.zoom});
        if (b && b._url) L.tileLayer(b._url, {subdomains: b.options.subdomains}).addTo(Travel.mini);
        var cv = L.canvas(); Registry.forEach(function(Ln) { if (Ln.Geometry && !LineSwitchedOff(Ln)) L.polyline(Ln.Geometry.Coords, {renderer: cv, color: Ln.Color, weight: 2.5, opacity: 0.9, interactive: false}).addTo(Travel.mini); });          // every line shown, even aboard
        Travel.route = L.layerGroup().addTo(Travel.mini);
        Travel.dot = L.circleMarker(LMap.getCenter(), {pane: 'markerPane', radius: 6, color: '#fff', weight: 2.5, fillColor: '#2563eb', fillOpacity: 1, interactive: false}).addTo(Travel.mini);
    }

    setTimeout(function() { if (Travelling()) { Travel.mini.invalidateSize(); TravelAt(TravelPos()); } }, 0);
}

function TravelPos() { if (!Trip.ride) return Roam.ll; var c = Trip.ride.dot.getLatLng(); return [c.lat, c.lng]; }
function TravelAt(p) { if (Travel.mini && Travelling()) { Travel.dot.setLatLng(p); Travel.mini.setView(p, Travel.zoom, {animate: false}); TravelTick(); } }
function TravelTick() { var t = performance.now(); if (t - (Travel.tick || 0) > 300) { Travel.tick = t; RefreshStationDots(); RefreshLineBadges(); } }          // the map's own refresh waits for it to stop moving
function TravelRoute(paths) { if (Travel.route) { Travel.route.clearLayers(); paths.forEach(function(r) { L.polyline(r[0], {color: r[1], weight: 3, dashArray: r[2] ? '2 5' : null, interactive: false}).addTo(Travel.route); }); } }
function TravelFlight() { var R = Trip.ride, l = R && R.plan.legs[R.leg]; return l ? (l.t === 'fly' ? l.path : null) : Roam && Roam.fly; }
function TravelView() {          // zoomed in all the way on the traveller, or a flight seen whole
    var f = TravelFlight();
    if (f) LMap.fitBounds(L.latLngBounds(f), {padding: [80, 80], animate: false});
    else LMap.setView(TravelPos(), TravelZoom(), {animate: false});
}

function TravelMaxZoom() { return Math.min(LMap.getMaxZoom(), BasemapLayers.Light.options.maxNativeZoom || 18); }          // as far in as the map's own tiles go, where they are sharp

// Aboard, the train outruns the tiles at full zoom: coarser ones enlarged lie under them, each covering many times the ground, so there is always a map beneath
var TRAVEL_UNDER = [11, 14];
function TravelUnder() {
    var b = Travelling() && !Travel.free && BasemapLayers[BasemapName], url = b && b._url;
    if (Travel.underUrl === (url || null)) return;
    (Travel.under || []).forEach(function(t) { t.remove(); });
    Travel.underUrl = url || null;
    Travel.under = url ? TRAVEL_UNDER.map(function(z, i) { return L.tileLayer(url, {subdomains: b.options.subdomains, maxNativeZoom: z, maxZoom: BASEMAP_MAX_ZOOM, zIndex: i - 5, keepBuffer: 4, className: 'TravelUnder'}).addTo(LMap); }) : [];
}

// The map moved to stay on the traveller. Leaflet's own panTo drops every tile it holds when a step is longer than the screen, as fast-forwarded they are
function TravelPan(p) {
    var by = LMap.latLngToContainerPoint(p).subtract(LMap.getSize().divideBy(2)).round();
    if (by.x || by.y) { LMap._rawPanBy(by); LMap.fire('move').fire('moveend'); }
}

// The coarsest of them fetched for the whole ride as it sets off, so even fast-forwarded it does not run off the map
function TravelAhead(path) {
    var t = Travel.under && Travel.under[0], seen = {}; if (!t || !t._map || t._tileZoom !== TRAVEL_UNDER[0]) return;
    Travel.ahead = [];
    path.forEach(function(p) {
        var q = LMap.project(p, TRAVEL_UNDER[0]).divideBy(256).floor(), k = q.x + ',' + q.y; if (seen[k] || Travel.ahead.length >= 120) return;
        seen[k] = 1; var im = new Image(); im.src = t.getTileUrl({x: q.x, y: q.y, z: TRAVEL_UNDER[0]}); Travel.ahead.push(im);
    });
}

// Travelling, the zoom is held: always all the way in, on foot or aboard a train, but for a flight, seen whole
function TravelZoom() { var f = TravelFlight(), m = TravelMaxZoom(); return f ? LMap.getBoundsZoom(L.latLngBounds(f), false, L.point(160, 160)) : m; }

function TravelLock(on) {
    if (!!Travel.locked === on) return;
    if (on) { Travel.locked = ['scrollWheelZoom', 'doubleClickZoom', 'touchZoom', 'boxZoom', 'keyboard'].filter(function(h) { return LMap[h] && LMap[h].enabled(); }); Travel.locked.forEach(function(h) { LMap[h].disable(); }); }
    else { Travel.locked.forEach(function(h) { LMap[h].enable(); }); Travel.locked = null; }
    if (!Travel.snaps) { Travel.snaps = true; LMap.on('zoomend', function() { if (Travel.locked && Math.abs(LMap.getZoom() - TravelZoom()) > 0.01) TravelView(); }); }          // the zoom buttons too
}

function TravelLook(on) {          // the whole map, to look around or plan a trip, and back
    if (!Travelling()) return;
    Travel.free = on; TravelSync(); RoamAskClose();
    if (on) LMap.setView(TravelPos(), 12, {animate: false});
    else TravelView();
}

// Exploring: the traveller walks anywhere (arrow keys, WASD or a click), boards any line either way at a station and gets off where they like
var Roam = null, RoamPicking = false, RoamHeld = {};
var ROAM_HOP_S = [1.5, 6], ROAM_DWELL_MS = 900, ROAM_NEAR_M = [60, 300, 1000, 1500], ROAM_WALK_PX = 230;          // seconds between two stops, at least [0] and at most [1]; the wait at each stop; at a station within [0] m, near an airport's station within [1] m or the airport within [2] m, a station in sight named up to [3] m off; walking pace on screen (pixels a second)
var ROAM_KEYS = {ArrowUp: [0, -1], w: [0, -1], ArrowDown: [0, 1], s: [0, 1], ArrowLeft: [-1, 0], a: [-1, 0], ArrowRight: [1, 0], d: [1, 0]};
function RoamCore(ll) {
    if (Roam) return Roam;
    TripPanes();
    Roam = {tok: 0, at: null, ll: ll, layer: L.layerGroup().addTo(LMap), dot: L.circleMarker(ll, {pane: 'tripVehiclePane', radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1, interactive: false}).addTo(LMap), sidebarWas: TripSidebarWas !== null ? TripSidebarWas : document.getElementById('Sidebar').classList.contains('collapsed')};
    if (!IsPhone()) SetSidebarCollapsed(true);
    if (!RoamCore.hooked) { RoamCore.hooked = true; LMap.on('click', function(e) { if (RoamOnFoot()) RoamWalkTo([e.latlng.lat, e.latlng.lng]); }); }
    return Roam;
}

function StartRoam(key, ll) {          // at a station (any platform of it) or a spot on the map
    if (LineDetail !== 'detailed') return;
    var G = TripGraph(), g = key && StationGroupBase(key);
    ll = g && G.groups[g] ? G.groups[g].ll : ll || (key && Stations[key] || {}).Location;
    if (!ll) return;
    StopRoamPick();
    if (Trip.ride) StopTripRide();
    if (IsModalOpen('Trip')) CloseTripModal();
    CloseStationPopup();
    RoamCore(ll); RoamAt(ll);
}

function StartRoamHere() {          // the traveller set down wherever the map is clicked next
    if (LineDetail !== 'detailed') return;
    if (Roam) StopRoam();
    RoamPicking = true; document.body.classList.add('roam-picking');
    var bn = document.getElementById('RoamBanner'); bn.className = 'show'; bn.innerHTML = '<span class="RoamHint">Click where you want to start</span><button class="RoamStop" onclick="StopRoamPick()" title="Cancel" aria-label="Cancel">' + Ico('close', 14) + '</button>';
    LMap.once('click', function(e) { if (RoamPicking) StartRoam(null, [e.latlng.lat, e.latlng.lng]); });
}

function StopRoamPick() { if (!RoamPicking) return; RoamPicking = false; document.body.classList.remove('roam-picking'); document.getElementById('RoamBanner').className = ''; }
function StopRoam() {
    CloseRoamWelcome();
    var R = Roam; if (!R) return;
    if (Trip.ride) StopTripRide();
    R.tok++; [R.dot, R.train, R.plane, R.layer].forEach(function(m) { if (m) m.remove(); });
    Roam = null; RoamHide();
    if (!IsPhone() && !R.sidebarWas) SetSidebarCollapsed(false);
    TravelSync(); ScheduleLineBadges();
}

function RoamHide() {          // the explorer set aside (a trip planned or ridden), where they stand
    ['RoamCard', 'RoamBanner'].forEach(function(id) { document.getElementById(id).className = ''; });
    var R = Roam; if (!R) return;
    CloseRoamMenu();
    R.tok++; R.line = R.lines = R.fly = R.nearKey = null; R.layer.clearLayers(); R.dot.setStyle({opacity: 0, fillOpacity: 0});
    [R.train, R.plane].forEach(function(m) { if (m) m.remove(); }); R.train = R.plane = null;
}

function RoamCard(html) { var c = document.getElementById('RoamCard'); c.innerHTML = html; c.className = 'show'; }
function RoamOnFoot() { return !!Roam && !Roam.line && !Roam.fly && !Trip.ride && !Travel.free && !IsModalOpen('Trip'); }

// On foot at a spot (a station, or anywhere)
function RoamAt(ll) {
    var R = Roam; RoamHide(); R.fast = false;
    R.ll = ll; R.dot.setLatLng(ll).setStyle({opacity: 1, fillOpacity: 1});
    TravelRoute([]); TravelSync();
    if (!Travel.free) TravelView();
    CloseRoamMenu(); RoamNear(); ScheduleLineBadges();
}

// The nearest station in sight named up top, a click away from its trains (and the flights, near an airport)
function RoamNear() {
    var R = Roam; if (!R || R.line || R.fly || Trip.ride) return;
    var G = TripGraph(), view = LMap.getBounds(), n = G.near(R.ll, ROAM_NEAR_M[3]).filter(function(c) { return view.contains(G.groups[c.id].ll); }).sort(function(a, b) { return a.d - b.d; })[0], at = n && n.d <= ROAM_NEAR_M[0] ? n.id : null, airs = TripAirports();
    var air = airs.filter(function(a) { return TripDist(a.ll, R.ll) <= ROAM_NEAR_M[2] || a.stations.some(function(g) { return G.groups[g] && TripDist(G.groups[g].ll, R.ll) <= ROAM_NEAR_M[1]; }); })[0] || null, key = (n ? n.id : '') + '|' + !!at + '|' + (air ? air.name : '');
    R.at = at;
    if (key === R.nearKey) return;
    R.nearKey = key; R.air = air; R.airs = air ? airs.filter(function(b) { return b.name !== air.name; }).sort(function(a, b) { return a.name.localeCompare(b.name); }) : [];
    CloseRoamMenu();
    var bn = document.getElementById('RoamBanner'), tail = (air ? '<button class="RoamChip RoamFlyBtn" onclick="RoamMenu(true)" title="Fly from ' + EscapeHtml(air.name) + '">' + Ico('plane', 14) + 'Fly</button>' : '') + '<button class="RoamChip" onclick="RoamPlan()">Plan a trip</button><button class="RoamExit" onclick="StopRoam()" title="Stop exploring (Esc)">' + Ico('close', 13) + 'Exit</button>';
    bn.className = 'show';
    if (n) bn.innerHTML = '<button class="RoamPlace RoamSight" onclick="RoamMenu(false, ' + EscapeHtml(OmniJs(n.id)) + ')" title="See the trains from here"><small>' + (at ? 'You are at' : 'Nearest station') + '</small><b>' + EscapeHtml(StationGroupLabel(n.id)) + '</b></button>' + tail;
    else bn.innerHTML = '<span class="RoamHint">' + (air ? 'Near ' + EscapeHtml(air.name) : IsPhone() ? 'Tap the map to walk there' : 'Walk with the arrow keys or WASD, or click the map') + '</span>' + tail;
}

// The lines and directions to board at a station (gid, or the one the traveller stands at), or (fly) the flights from the airport nearby, in a searchable window
function RoamMenu(fly, gid) {
    var R = Roam; if (!R || !RoamOnFoot()) return;
    RoamNear(); gid = gid || R.at; if (fly ? !R.air : !gid) return;
    if (!fly) R.dirs = RoamDirections(gid);
    var row = function(fn, main, sub, go) { return '<button class="RoamDir" onclick="' + fn + '"><span class="RoamDirTo"><b>' + main + '</b>' + (sub ? '<small>' + sub + '</small>' : '') + '</span><span class="RoamDirGo">' + go + '</span></button>'; }, html, n, sub;
    if (fly) {
        n = R.airs.length; sub = n + ' destination' + (n === 1 ? '' : 's');
        html = '<div class="RoamLineGrp" style="--line:#334155">' + R.airs.map(function(b, i) { return row('RoamFly(' + i + ')', '<span class="RoamFlyIcon">' + Ico('plane', 15) + '</span> ' + EscapeHtml(b.name), '', 'Fly'); }).join('') + '</div>';
    } else {
        var here = StationGroupLabel(gid), S = Stations[StationGroupMembers(gid)[0]] || {}, lines = [], by = {};
        R.dirs.forEach(function(d, i) { var g = by[d.line.Id]; if (!g) { g = by[d.line.Id] = {line: d.line, rows: []}; lines.push(g); } g.rows.push({d: d, i: i}); });
        n = R.dirs.length; sub = [(S.Region || []).slice(0, 2).join(', '), lines.length + ' line' + (lines.length === 1 ? '' : 's')].filter(Boolean).join(' · ');
        var ops = [], byOp = {};          // the lines by operator, each operator a section that folds away
        lines.forEach(function(g) { var o = g.line.Operator || 'Other'; if (!byOp[o]) ops.push(byOp[o] = {name: o, lines: []}); byOp[o].lines.push(g); });
        html = ops.length ? ops.map(function(o) {
            return '<div class="RoamOp"><button class="RoamOpHead" onclick="RoamOpToggle(this)"><b>' + EscapeHtml(o.name) + '</b><small>' + o.lines.length + ' line' + (o.lines.length === 1 ? '' : 's') + '</small><i class="RoamOpArrow">' + Ico('down', 13) + '</i></button><div class="RoamOpBody">' + o.lines.map(function(g) {
                return '<div class="RoamLineGrp" style="--line:' + g.line.Color + '"><div class="RoamLineHead">' + TripLineTag(g.line) + '</div>' + g.rows.map(function(r) {
                    var d = r.d, next = d.seq[1] && StationGroupLabel(StationGroupBase(d.seq[1]));
                    var as = d.lines ? d.lines.filter(function(M, j) { return M !== d.lines[j - 1] && j; }).map(function(M) { return EscapeHtml(M.Name); }) : [];          // the lines it runs on as
                    return row('RoamBoard(' + r.i + ')', d.to === here ? 'Round trip' : 'to ' + EscapeHtml(d.to) + (IsAirport(Stations[d.seq[d.seq.length - 1]]) ? PLANE_ICON_HTML : ''), [next ? 'Next stop: ' + EscapeHtml(next) : '', as.length ? 'becomes ' + as.join(', then ') : ''].filter(Boolean).join(' · '), 'Board');
                }).join('') + '</div>';
            }).join('') + '</div></div>';
        }).join('') : '<div class="TripNone">No trains here on the lines shown.</div>';
    }
    document.getElementById('RoamModalTitle').textContent = fly ? R.air.name : StationGroupLabel(gid);
    document.getElementById('RoamModalSub').textContent = sub;
    document.getElementById('RoamMenuList').innerHTML = html + '<div class="TripNone RoamNoHit" hidden>Nothing matches.</div>';
    var q = document.getElementById('RoamSearch'); q.value = ''; q.placeholder = fly ? 'Search airports' : 'Search lines and directions'; q.hidden = n <= 6; RoamFilter();
    SetModalOpen('Roam', true); if (!IsPhone() && !q.hidden) setTimeout(function() { q.focus(); }, 50);
}

function RoamOpToggle(b) { b.parentNode.classList.toggle('shut'); }
function CloseRoamMenu() { SetModalOpen('Roam', false); }

// The window's list narrowed to what the search names: a line by its name, or a direction by where it goes
function RoamFilter() {
    var q = document.getElementById('RoamSearch').value.trim().toLowerCase();
    var all = 0;
    document.querySelectorAll('#RoamMenuList .RoamLineGrp').forEach(function(g) {
        var hit = 0, head = g.querySelector('.RoamLineHead'), op = g.closest('.RoamOp'), ht = (head ? head.textContent + ' ' : '') + (op ? op.querySelector('.RoamOpHead b').textContent + ' ' : '');
        g.querySelectorAll('.RoamDir').forEach(function(b) { var on = !q || (ht + b.textContent).toLowerCase().indexOf(q) !== -1; b.hidden = !on; hit += on; });
        g.hidden = !hit; all += hit;
    });
    document.querySelectorAll('#RoamMenuList .RoamOp').forEach(function(o) { o.hidden = !o.querySelector('.RoamLineGrp:not([hidden])'); });
    document.getElementById('RoamMenuList').classList.toggle('Searching', !!q);
    var none = document.querySelector('#RoamMenuList .RoamNoHit'); if (none) none.hidden = !!all || !q;
}

// A flight from the airport the traveller is at to another, the whole of it in view
function RoamFly(i) {
    var R = Roam, B = R && R.airs[i]; if (!B) return;
    RoamHide();
    var path = TripArc(R.ll, B.ll), d = TripDist(R.ll, B.ll), min = TRIP_FLY[2] + d / 1000 / TRIP_FLY[1] * 60;
    R.fly = path; R.plane = L.marker(path[0], {pane: 'tripVehiclePane', interactive: false, icon: L.divIcon({className: 'TripPlane', html: TripPlaneSvg(), iconSize: [30, 30], iconAnchor: [15, 15]})}).addTo(LMap);
    R.layer.addLayer(L.polyline(path, {pane: 'tripPane', interactive: false, color: '#334155', weight: 2.5, dashArray: '7 8'}));
    TurnAlong(R.plane, path);
    var bn = document.getElementById('RoamBanner'); bn.className = 'show'; bn.innerHTML = '<span class="RoamPlace"><small>Flying to</small><b>' + EscapeHtml(B.name) + '</b></span><button class="RoamChip RoamSkip" onclick="RoamSkip()">Fast-forward ››</button>';
    Travel.zoom = 4; TravelSync(); TravelView(); TravelRoute([[path, '#334155', true]]);
    RoamMove(path, Math.max(TRIP_RIDE_S[1], Math.min(TRIP_RIDE_S[2], min * TRIP_RIDE_S[0])) * 0.75, null, 'plane', function() { Travel.zoom = 11; RoamAt(B.ll); RoamWelcome(B.name); });
}

// Walking: held keys move the traveller across the screen; a click walks them there
document.addEventListener('keydown', function(e) {
    var k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!ROAM_KEYS[k] || !RoamOnFoot() || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    e.preventDefault(); RoamHeld[k] = 1;
    if (!Roam.stepping) { Roam.tok++; Roam.stepping = true; RoamStep(Roam, Roam.tok, performance.now()); }
});
document.addEventListener('keyup', function(e) { delete RoamHeld[e.key.length === 1 ? e.key.toLowerCase() : e.key]; });
window.addEventListener('blur', function() { RoamHeld = {}; });
function RoamStep(R, tok, last) {
    requestAnimationFrame(function(now) {
        var dx = 0, dy = 0; Object.keys(RoamHeld).forEach(function(k) { dx += ROAM_KEYS[k][0]; dy += ROAM_KEYS[k][1]; });
        if (Roam !== R || R.tok !== tok || !RoamOnFoot() || !Object.keys(RoamHeld).length) { R.stepping = false; return; }
        var l = Math.hypot(dx, dy), step = l ? ROAM_WALK_PX * Math.min(0.1, (now - last) / 1000) / l : 0, c = LMap.containerPointToLatLng(LMap.latLngToContainerPoint(R.ll).add([dx * step, dy * step]));
        R.ll = [c.lat, c.lng]; R.dot.setLatLng(R.ll); LMap.panTo(R.ll, {animate: false}); TravelAt(R.ll); RoamNear();
        RoamStep(R, tok, now);
    });
}

function RoamWalkTo(to, then) {
    var R = Roam, px = LMap.latLngToContainerPoint(R.ll).distanceTo(LMap.latLngToContainerPoint(to));
    R.tok++; CloseRoamMenu();
    RoamMove([R.ll, to], Math.max(0.3, px / ROAM_WALK_PX), null, 'dot', then || function() {});
}

// Every way to leave a station by train: each line, each way, as far as it runs (back to its first stop, or where it turns back)
function RoamDirections(gid) {
    var out = [], seen = {};
    Registry.forEach(function(Ln) {
        if (LineSwitchedOff(Ln)) return;
        (Ln.Patterns || []).forEach(function(P) {
            var C = P.Ride && RideCycle(P.Ride.Key); if (C && C.first !== P) return;          // a train that changes line: once, round its whole run
            var st = C ? C.st : (P.Stations || []).filter(function(k) { return Stations[k] && Stations[k].Location; }), n = st.length, base = function(j) { return StationGroupBase(st[(j + n) % n]); }, as = function(j) { return C ? C.ln[(j + n) % n] : Ln; };
            for (var i = 0; i < n && n > 1; i++) {
                if (base(i) !== gid || LineSwitchedOff(as(i))) continue;
                var seq = [st[i]], lines = [as(i)];
                for (var j = i + 1; seq.length <= n; j++) {          // a terminus whose trains change platforms ends the run there, as does a line switched off
                    if (base(j) === base(j - 1)) break;
                    seq.push(st[j % n]); lines.push(as(j));
                    if ((!C && !(j % n)) || base(j - 1) === base(j + 1) || LineSwitchedOff(as(j))) break;
                }

                if (seq.length < 2) continue;
                var M = as(i), to = StationGroupLabel(StationGroupBase(seq[seq.length - 1])), key = M.Id + '|' + to;
                if (seen[key]) continue;
                seen[key] = 1;
                out.push({line: M, seq: seq, lines: C ? lines.slice(0, -1) : null, to: to, prev: (i || C) && base(i - 1) !== base(i + 1) ? st[(i - 1 + n) % n] : null, prevLine: as(i - 1)});
            }
        });
    });

    return out.sort(function(a, b) { return String(a.line.Name).localeCompare(String(b.line.Name)) || a.to.localeCompare(b.to); });
}

// The traveller (the dot), the train or both moving along a path
function RoamMove(path, secs, ease, who, done) {
    var R = Roam, tok = R.tok, cum = [0], last = performance.now(), el = 0;
    for (var k = 1; k < path.length; k++) cum.push(cum[k - 1] + TripDist(path[k - 1], path[k]));
    var frame = function(now) {
        if (Roam !== R || R.tok !== tok) return;
        el += (now - last) / 1000 * (R.fast ? TRIP_FAST : 1); last = now;          // fast-forwarded, the time runs faster
        var f = Math.min(1, el / secs), at = PathAt(path, cum, (ease ? ease(f) : f) * cum[cum.length - 1]);
        var mover = who === 'plane' ? R.plane : R.train;
        if (who !== 'dot' && mover) TurnMarker(mover.setLatLng(at.p), at);
        if (who !== 'train') { R.ll = at.p; TravelAt(at.p); }
        if (who === 'dot' || who === 'both') { R.dot.setLatLng(at.p); if (!Travel.free) TravelPan(at.p); RoamNear(); }
        if (f < 1) requestAnimationFrame(frame); else done();
    };
    requestAnimationFrame(frame);
}

// Aboard: the train comes in, then runs stop by stop to the end of the line, or until the traveller gets off
function RoamBoard(i) {
    var R = Roam, d = R && R.dirs[i], to = d && TripStopAt(d.seq[0], TripRunPath(d.line, d.seq, d.lines)); if (!d) return;
    CloseRoamMenu();
    if (TripDist(R.ll, to) > 5) return RoamWalkTo(to, function() { RoamBoardAt(d); });          // to the line's platform first
    RoamBoardAt(d);
}

function RoamBoardAt(d) {
    var R = Roam;
    var parts = TripRunParts(d.line, d.seq, d.lines), run = [].concat.apply([], parts.map(function(p) { return p.path; }));
    RoamHide(); R.ll = TripStopAt(d.seq[0], run); R.dot.setLatLng(R.ll).setStyle({opacity: 1, fillOpacity: 1});
    var tok = R.tok, appr = d.prev ? TripRidePath(d.prevLine || d.line, [d.prev, d.seq[0]]) : null;
    R.at = null; R.line = d.line; R.lines = d.lines; R.trainColor = d.line.Color; R.seq = d.seq; R.k = 0; R.off = d.seq.length - 1; R.moving = false;
    R.layer.addLayer(L.polyline(TripPlatformEnds(run, d.seq), {pane: 'tripPane', interactive: false, color: '#fff', weight: 10, lineCap: 'round', lineJoin: 'round'}));
    parts.forEach(function(p) { R.layer.addLayer(L.polyline(TripPlatformEnds(p.path, p.stops), {pane: 'tripPane', interactive: false, color: p.line.Color, weight: 6, lineCap: 'round', lineJoin: 'round'})); });          // each stretch in the colour of the line it runs as
    if (appr) R.layer.addLayer(L.polyline(appr, {pane: 'tripPane', interactive: false, color: (d.prevLine || d.line).Color, weight: 4, opacity: 0.4, lineCap: 'round'}));
    TripPanes(); TripStopDots(d.seq, R.layer, run);
    R.train = L.marker(appr ? appr[0] : R.ll, {pane: 'tripVehiclePane', interactive: false, icon: L.divIcon({className: 'TripTrain', html: TripTrainSvg(d.line.Color), iconSize: [12, 28], iconAnchor: [6, 14]})}).addTo(LMap);
    TurnAlong(R.train, appr || run);
    TravelSync(); TravelView(); TravelAhead(run); TravelRoute(parts.map(function(p) { return [p.path, p.line.Color]; })); RoamShowLine(); ScheduleLineBadges();
    var go = function() { setTimeout(function() { if (Roam === R && R.tok === tok) RoamHop(); }, ROAM_DWELL_MS / (R.fast ? TRIP_FAST : 1)); };
    if (appr) RoamMove(appr, TRIP_RIDE_S[3], function(f) { return 1 - (1 - f) * (1 - f); }, 'train', go);
    else go();
}

function RoamHop() {
    var R = Roam; if (R.k >= R.off) return RoamAlight();
    if (R.fast) return RoamRush();
    var tok = R.tok, a = R.seq[R.k], b = R.seq[R.k + 1], M = R.lines ? R.lines[R.k] : R.line, min = TripDist(Stations[a].Location, Stations[b].Location) * 1.2 / ((TRIP_KMH[R.line.ModeId] || 40) * 1000 / 60) + 0.5;
    R.dot.setStyle({opacity: 0, fillOpacity: 0});          // aboard, the train is the traveller
    R.k++; R.moving = true; RoamShowLine();
    RoamMove(TripRidePath(M, [a, b]), Math.max(ROAM_HOP_S[0], Math.min(ROAM_HOP_S[1], min * TRIP_RIDE_S[0])), function(f) { return f * f * (3 - 2 * f); }, 'both', function() {
        R.moving = false;
        if (R.k >= R.off) return RoamAlight();
        RoamShowLine();
        setTimeout(function() { if (Roam === R && R.tok === tok) RoamHop(); }, ROAM_DWELL_MS / (R.fast ? TRIP_FAST : 1));
    });
}

// The flight, or the ride to the stop being got off at, fast-forwarded
function RoamSkip() {
    var R = Roam; if (!R || !(R.fly || R.line) || R.fast) return;
    R.fast = true;
    var b = document.querySelector('#RoamBanner .RoamSkip'); if (b) { b.disabled = true; b.textContent = 'Fast-forwarding'; }
    if (R.line && R.moving) RoamRush();
}

// Fast-forwarded aboard: straight on from wherever the train is to the stop being got off at, calling nowhere between
function RoamRush() {
    var R = Roam, tok = ++R.tok, was = R.moving, from = was ? R.k - 1 : R.k, seq = R.seq.slice(from, R.off + 1), path = TripRunPath(R.line, seq, R.lines && R.lines.slice(from, R.off)), min = 0, j = 0;
    for (var k = 1; k < seq.length; k++) min += TripDist(Stations[seq[k - 1]].Location, Stations[seq[k]].Location) * 1.2 / ((TRIP_KMH[R.line.ModeId] || 40) * 1000 / 60) + 0.5;
    if (was) { path.forEach(function(p, k) { if (TripDist(p, R.ll) < TripDist(path[j], R.ll)) j = k; }); path = [R.ll].concat(path.slice(j + 1)); }          // on from mid-hop
    R.dot.setStyle({opacity: 0, fillOpacity: 0}); R.k = R.off; R.moving = true; RoamShowLine();
    RoamMove(path, Math.max(ROAM_HOP_S[0], Math.min(TRIP_RIDE_S[2], min * TRIP_RIDE_S[0])), was ? function(f) { return 1 - (1 - f) * (1 - f); } : function(f) { return f * f * (3 - 2 * f); }, 'both', function() { if (Roam === R && R.tok === tok) { R.moving = false; RoamAlight(); } });
}

// Off where the train stopped
function RoamAlight() { var R = Roam, hop = R.k && TripRidePath(R.lines ? R.lines[R.k - 1] : R.line, [R.seq[R.k - 1], R.seq[R.k]]); RoamAt(hop && hop.length ? TripAlightAt({path: hop, stops: [R.seq[R.k]]}) : R.ll); }

// Arriving at a destination (an airport landed at, or a place the station got off at serves): a welcome with its picture, the picture opening where it comes from
// The welcome for a place the traveller set out for (a trip's destination or a flight's airport), never one merely passed by
function RoamWelcome(name) {
    var cat = Roam && Object.keys(Destinations || {}).find(function(c) { return Destinations[c][name]; }); if (!cat) return;
    var best = {cat: cat, name: name, d: Destinations[cat][name]};
    var d = best.d, file = DestImageFile(d), link = DestImageLink(d) || (/^https?:/.test(DestImageSource(d) || '') ? DestImageSource(d) : null), credit = DestImageSource(d), img = '';
    if (file) { var a = ImageAttrs(DEST_IMAGE_BASE, file); img = '<img src="' + a.src + '" ' + a.extra + ' alt="' + EscapeHtml(best.name) + '">'; if (link) img = '<a href="' + EscapeHtml(link) + '" target="_blank" rel="noopener" title="Open where this picture comes from">' + img + '</a>'; }
    var el = document.getElementById('RoamWelcome');
    el.innerHTML = '<div class="RoamWelcomeCard">' + (img ? '<div class="RoamWelcomeImg">' + img + '</div>' : '') + '<button class="RoamWelcomeX" onclick="CloseRoamWelcome()" title="Close" aria-label="Close">' + Ico('close', 14) + '</button><div class="RoamWelcomeText"><small>Welcome to</small><b>' + EscapeHtml(best.name) + '</b>' +
        '<span>' + EscapeHtml(GetDestCategoryConfig(best.cat).label || '') + (credit && !/^https?:/.test(credit) ? ' · Image: ' + EscapeHtml(credit) : '') + '</span><button class="PopupAction Primary" onclick="CloseRoamWelcome()">Keep exploring</button></div></div>';
    document.body.classList.add('welcoming');
}

function CloseRoamWelcome() { document.body.classList.remove('welcoming'); }

// A ride's route drawn on through its first and last platforms to their far ends
function TripPlatformEnds(path, stops) {
    if (!path || path.length < 2) return path;
    var out = path.slice(), reach = function(at, from, k) {
        var sp = Stations[k] && Stations[k].Span, c = Math.cos(at[0] * Math.PI / 180), ux = (at[1] - from[1]) * c, uy = at[0] - from[0], l = Math.hypot(ux, uy); if (!sp || !l) return null;
        var t = Math.max.apply(null, sp.map(function(e) { return ((e[1] - at[1]) * c * ux + (e[0] - at[0]) * uy) / l; }));
        return t * 111320 > 2 ? [at[0] + uy / l * t, at[1] + ux / l * t / c] : null;
    };
    var a = reach(path[0], path[1], stops[0]), b = reach(path[path.length - 1], path[path.length - 2], stops[stops.length - 1]);
    if (a) out.unshift(a);
    if (b) out.push(b);
    return out;
}

// The point of a path nearest to a place
function TripOnPath(path, q) {
    var k = Math.cos(q[0] * Math.PI / 180), best = path[path.length - 1], bd = Infinity;
    for (var i = 1; i < path.length; i++) {
        var a = path[i - 1], b = path[i], dx = (b[1] - a[1]) * k, dy = b[0] - a[0], l = dx * dx + dy * dy, t = l ? Math.max(0, Math.min(1, ((q[1] - a[1]) * k * dx + (q[0] - a[0]) * dy) / l)) : 0;
        var p = [a[0] + dy * t, a[1] + (b[1] - a[1]) * t], d = Math.pow((p[1] - q[1]) * k, 2) + Math.pow(p[0] - q[0], 2);
        if (d < bd) { bd = d; best = p; }
    }
    return best;
}

// Up top the stop the train is at or heading for (the next one shown only once it leaves), and the line's stops in the card: any stop ahead can be picked to get off at
function RoamShowLine() {
    var R = Roam, name = function(k) { return EscapeHtml(StationGroupLabel(StationGroupBase(k))); }, here = !R.moving, Ln = RoamLineNow(), as = function(i) { return R.lines ? R.lines[Math.min(i, R.lines.length - 1)] : R.line; };
    if (R.train && R.trainColor !== Ln.Color) {          // the train runs on as another line: in that line's colour, still facing the way it was
        var tf = R.train.getElement().firstChild.style.transform; R.trainColor = Ln.Color;
        R.train.setIcon(L.divIcon({className: 'TripTrain', html: TripTrainSvg(Ln.Color), iconSize: [12, 28], iconAnchor: [6, 14]})); R.train.getElement().firstChild.style.transform = tf;
    }

    var bn = document.getElementById('RoamBanner');
    bn.className = 'show ride'; bn.style.setProperty('--line', Ln.Color);
    bn.innerHTML = '<span class="RoamPlace"><small>' + TripLineTag(Ln) + '<em>' + (here ? (R.k ? 'Now at' : 'Boarding at') : 'Next stop') + '</em></small><b>' + name(R.seq[R.k]) + '</b></span>' +
        (R.off > R.k ? '<button class="RoamOff" onclick="RoamGetOff(' + R.k + ')">' + (here ? 'Get off here' : 'Get off at next stop') + '</button>' : '<span class="RoamOffing">Getting off</span>') + '<button class="RoamChip RoamSkip" onclick="RoamSkip()" title="Ride on fast to where you get off"' + (R.fast ? ' disabled>Fast-forwarding' : '>Fast-forward' + Ico('forward', 14)) + '</button>';
    RoamCard('<div class="RoamHead"><div><small>Aboard, to ' + name(R.seq[R.seq.length - 1]) + '</small><b>' + TripLineTag(Ln) + '</b></div><button class="DestBrowseClose" onclick="StopRoam()" title="Stop exploring" aria-label="Stop exploring">' + Ico('close', 14) + '</button></div><div class="RoamPickHint">Click any stop below to get off there</div><ol class="RoamStops" style="--line:' + Ln.Color + '">' + R.seq.map(function(k, i) {
        var x = RoamTransfers(k, as(i)).filter(function(M) { return !R.lines || R.lines.indexOf(M) === -1; }), turn = R.lines && i && i < R.lines.length && as(i) !== as(i - 1);          // turn: the train runs on from here as another line
        return '<li class="' + (i < R.k ? 'past' : i === R.k ? (here ? 'now' : 'next') : '') + (i === R.off ? ' off' : '') + (x.length ? ' xfer' : '') + '" style="--line:' + as(i).Color + '"' + (i >= R.k ? ' onclick="RoamGetOff(' + i + ')" title="Get off here"' : '') + '>' + name(k) + (turn ? '<span class="RoamBecomes">becomes ' + TripLineTag(as(i)) + '</span>' : '') + (x.length ? '<span class="RoamXfer">' + x.map(TripLineTag).join('') + '</span>' : '') + '</li>';
    }).join('') + '</ol>');
}

// The other lines at a stop, or at a station just by it (its platforms a short walk from this one's), to change to
var ROAM_XFER_M = 150;
function RoamTransfers(k, Ln) {
    var G = TripGraph(), g = G.groups[StationGroupBase(k)], seen = {}, out = []; if (!g) return out;
    var plats = function(id) { return StationGroupMembers(id).map(function(m) { var S = Stations[m] || {}; return S.Span && S.Span.length === 2 ? S.Span : [S.Location, S.Location]; }).filter(function(s) { return s[0]; }); }, mine = plats(g.id);
    var near = function(s, t) { return s.concat(t).some(function(p, i) { var o = i < 2 ? t : s; return TripDist(p, TripOnPath(o, p)) <= ROAM_XFER_M; }); };
    var close = function(n) { return plats(n.id).some(function(t) { return mine.some(function(s) { return near(s, t); }); }); };          // a platform of one within reach of a platform of the other
    [g].concat(G.near(g.ll, ROAM_XFER_M * 4).filter(close).map(function(n) { return G.groups[n.id]; })).forEach(function(h) {
        Object.keys(h ? h.lines : {}).forEach(function(lk) { var M = h.lines[lk]; if (M && M.Id !== Ln.Id && !seen[M.Id] && !LineSwitchedOff(M)) { seen[M.Id] = 1; out.push(M); } });
    });
    return out;
}

function RoamGetOff(i) {
    var R = Roam; if (!R || !R.line || i < R.k) return;
    if (!R.moving && i === R.k) return RoamAlight();          // stopped there: off at once
    R.off = i; RoamShowLine();
}

// Exploring, a trip planned from where the traveller is to a station (SN, or its group) looked at on the map
function RoamGo(SN) {
    var k = Stations[SN] ? SN : StationGroupMembers(SN)[0], g = k && StationGroupBase(k); if (!Roam || !g) return;
    CloseStationPopup(); RoamPlan(); SetTripEnd(1, {label: StationGroupLabel(g), ll: Stations[k].Location, stations: [g]});
}

// Looking round the whole map on foot: a place clicked asks whether to plan the way there
function RoamAsking() { return !!Roam && !!Travel.free && !Roam.line && !Roam.fly && !Trip.ride && !IsModalOpen('Trip'); }
function RoamAskClose() { if (Roam && Roam.ask) { Roam.ask.pop.remove(); Roam.ask = null; } }
function RoamAsk(ll) {
    var R = Roam, end = TripSpot(ll); RoamAskClose();
    R.ask = {end: end, pop: L.popup({className: 'RoamAskPop', closeButton: false, offset: [0, -4]}).setLatLng(ll).setContent('<div class="RoamAsk"><b>Navigate here?</b><small>' + EscapeHtml(end.label) + '</small><div class="RoamAskBtns"><button class="PopupAction Primary" onclick="RoamAskGo()">Navigate</button><button class="PopupAction" onclick="RoamAskClose()">Cancel</button></div></div>').openOn(LMap)};
}

function RoamAskGo() { var a = Roam && Roam.ask; if (!a) return; RoamAskClose(); RoamPlan(); SetTripEnd(1, a.end); }

function RoamPlan() { var R = Roam; OpenTripModal(R.at || undefined); if (!R.at) SetTripEnd(0, {label: 'Where you are', ll: R.ll}); }