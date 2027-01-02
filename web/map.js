// The page itself: what is shown, loading, switching views, and the panel of a station

var RegistryFantasy, RegistryPresent, Registry;
var NamedStations, AllNodes, Stations;
var Modes, ModesOrder;
var CurrentMapMode = 'Fantasy';
var SelectedId = null;
var StationMarkers = {};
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
var TravelHide = false;          // travelling: the map's own lines and station icons give way to the true tracks and platforms (TrueDraw)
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
    tilesLoaded: false,
    lanesLaid: false          // the lines drawn side by side, in their lanes
};

// Once everything has loaded the splash gets a 'ready' class and its Enter button goes live
function UpdateLoadingProgress() {
    var loaded = MapLoadingState.initialized && MapLoadingState.dataLoaded && MapLoadingState.tilesLoaded, ready = loaded && MapLoadingState.lanesLaid;
    var splash = document.getElementById('SplashScreen');
    var button = document.getElementById('SplashEnter');
    var text = document.getElementById('SplashEnterText');
    if (splash) splash.classList.toggle('ready', ready);
    if (button) button.disabled = !ready;
    if (text) text.textContent = ready ? 'Enter the map' : 'Loading\u2026';
}

function MarkMapInitialized() {
    MapLoadingState.initialized = true;
    UpdateLoadingProgress();
}

function MarkDataLoaded() {
    MapLoadingState.dataLoaded = true;
    UpdateLoadingProgress();
}

var LANES_WAIT_MS = 60000;          // the longest the splash waits for the lanes: should they never come, the map opens without them
function ShowLanesProgress(part) {          // how much of the lanes is worked out, as a bar filling the splash's button; the last bit is drawing them
    var bar = document.getElementById('SplashEnterBar'), now = document.getElementById('LineColorsNow');
    if (SplitNext && now) now.textContent = Math.round(part * 100) + '%';          // (and on the map style panel, when colours were changed there)
    if (bar && !MapLoadingState.lanesLaid) bar.style.transform = 'scaleX(' + (part * 0.87).toFixed(3) + ')';
}

function MarkLanesLaid() {
    if (MapLoadingState.lanesLaid) return;
    MapLoadingState.lanesLaid = true;
    if (LMap && !GlowLayoutFits()) RedrawGlowLines();          // they never came: the lines as they are
    if (window.matchMedia('(hover: hover)').matches) setTimeout(function() { WhenIdle().then(function() { if (Registry && Registry.length) HoverSegments(); }); }, 300);          // ready before the pointer first reaches a line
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
        var f = o.StationLabel === undefined ? 'Label' : 'StationLabel';          // a platform group with a label of its own keeps it
        if (o._L === undefined) o._L = o[f];
        o[f] = fut ? fl[b] : o._L;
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
        var S = Stations[K], L = CleanStationName((S && (S.StationLabel || S.Label)) || K);
        counts[L] = (counts[L] || 0) + 1;
    });

    var own = CleanStationName(Base);
    return Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a] || (b === own) - (a === own) || b.length - a.length; })[0] || own;
}

// Platform groups may be shown by a name of their own (30th Street Station for one railroad's tracks, Philadelphia 30th Street Station for the rest):
// the name at one stop, and the one for several of a station's stops, which is the group's only where all of them are in it
function StopLabel(K) { var S = Stations[K]; return S && S.StationLabel ? CleanStationName(S.Label) : StationGroupLabel(StationGroupBase(K)); }
function StopsLabel(Keys) {
    var base = StationGroupBase(Keys[0]); if (!Keys.some(function(K) { return (Stations[K] || {}).StationLabel; })) return StationGroupLabel(base);
    var a = StopLabel(Keys[0]);
    return Keys.every(function(K) { return StationGroupBase(K) !== base || StopLabel(K) === a; }) ? a : StationGroupLabel(base);
}

// What a dot on the map is called, by the platforms it stands for
function DotLabel(SN) {
    var M = StationMarkers[SN], base = StationGroupBase(SN), keys = (M && M._members || []).filter(function(K) { return StationGroupBase(K) === base; });
    return [SN].concat(keys).some(function(K) { return (Stations[K] || {}).StationLabel; }) ? StopsLabel([SN].concat(keys)) : (Stations[SN] || {}).Label;
}

// Of a station's stops, one that goes by the station's own name where there is one
function MainStop(Keys) { return Keys.find(function(K) { return !(Stations[K] || {}).StationLabel; }) || Keys[0]; }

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
var _laneHold = null;          // while a line is being opened: its lanes are drawn once the map is where it is going, not where it was and again there
function SetLaneModes(modes) {
    LaneModes = modes;
    if (InterlineMode && GlowLayout && LMap) { if (_laneHold) _laneHold.due = true; else RedrawGlowLines(); }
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

// The lines that run through a station as one another, for its panel: those with the same ways on together
function ThroughAtStation(keys, chevron) {
    var on = {}, sets = {}, done = {}, own = {}, html = '', name = function(id) { return StationLine(id).Name; };
    LinesServing(keys).forEach(function(Ln) { Ln.Patterns.forEach(function(P) { ThroughFrom(P).forEach(function(t) { if (keys.indexOf(P.Stations[t.i]) === -1) return; if (t.ln === Ln) own[Ln.Id] = t.every && own[Ln.Id] !== false; else (on[Ln.Id] = on[Ln.Id] || {})[t.ln.Id] = t.every; }); }); });
    Object.keys(on).forEach(function(a) { [true, false].forEach(function(every) { var to = Object.keys(on[a]).filter(function(b) { return on[a][b] === every; }).sort(); if (to.length) { var k = every + '|' + to.join('|'); (sets[k] = sets[k] || {every: every, from: [], to: to}).from.push(a); } }); });
    Object.values(sets).sort(function(a, b) { return b.from.length * b.to.length - a.from.length * a.to.length; }).forEach(function(s) {
        if (s.from.every(function(a) { return s.to.every(function(b) { return done[a + '|' + b]; }); })) return;          // said already, the other way round
        s.from.forEach(function(a) { s.to.forEach(function(b) { done[a + '|' + b] = done[b + '|' + a] = 1; }); });
        var side = function(ids) { return '<div>' + ids.sort(function(a, b) { return name(a).localeCompare(name(b), undefined, {numeric: true}); }).map(function(id) { return '<button onclick="SelectLine(' + EscapeHtml(OmniJs(id)) + ')">' + TripLineTag(StationLine(id)) + '</button>'; }).join('') + '</div>'; };
        html += '<div class="PopupThrough"><small>' + (s.every ? 'Every train continues' : 'Some trains continue') + ' between</small>' + side(s.from) + '<small>and</small>' + side(s.to) + '</div>';
    });

    [true, false].forEach(function(every) {          // a line's own services, one going on as another
        var ids = Object.keys(own).filter(function(a) { return own[a] === every; }); if (!ids.length) return;
        html += '<div class="PopupThrough"><small>' + (every ? 'Every train continues' : 'Some trains continue') + ' beyond here on the same line</small><div>' + ids.map(function(id) { return '<button onclick="SelectLine(' + EscapeHtml(OmniJs(id)) + ')">' + TripLineTag(StationLine(id)) + '</button>'; }).join('') + '</div></div>';
    });

    return html && '<details class="PopupMode PopupThroughs" open><summary class="PopupModeTitle">' + chevron + '<span class="PopupModeName">Through trains</span></summary>' + html + '</details>';
}

// What a line's trains run on as at its ends, over its diagrams
function ThroughOfLine(Ln) {
    var at = {}, own = {};
    Ln.Patterns.forEach(function(P) { ThroughFrom(P).forEach(function(t) { var g = StationGroupBase(P.Stations[t.i]); if (t.ln === Ln) { own[g] = t.every && own[g] !== false; return; } var k = g + '|' + t.every; (at[k] = at[k] || {g: g, every: t.every, ids: {}}).ids[t.ln.Id] = 1; }); });
    return Object.keys(own).map(function(g) { return '<div class="LineThrough"><small>At ' + EscapeHtml(StationGroupLabel(g)) + ', ' + (own[g] ? 'every train continues' : 'some trains continue') + ' beyond it as another of these services</small></div>'; }).join('') + Object.values(at).map(function(x) {
        return '<div class="LineThrough"><small>At ' + EscapeHtml(StationGroupLabel(x.g)) + ', ' + (x.every ? 'every train continues' : 'some trains continue') + ' as</small><div>' + Object.keys(x.ids).sort(function(a, b) { return StationLine(a).Name.localeCompare(StationLine(b).Name, undefined, {numeric: true}); }).map(function(id) { return '<button onclick="SelectLine(' + EscapeHtml(OmniJs(id)) + ')">' + TripLineTag(StationLine(id)) + '</button>'; }).join('') + '</div></div>';
    }).join('');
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
        var OtherLabel = CleanStationName(OtherStation.StationLabel || OtherStation.Label || OtherBase);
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

    var StationLabel = CleanStationName((FromMarker === 'dot' ? DotLabel(SN) : S.Label) || SN);
    document.getElementById('PopupStationName').innerText = StationLabel;
    if (IsAirport(S)) document.getElementById('PopupStationName').innerHTML = NameWithPlane(StationLabel, PLANE_ICON_HTML);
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
    var photo = document.getElementById('DestPopupImageContainer');          // a place's picture is not this station's
    if (photo) { photo.innerHTML = ''; photo.style.display = 'none'; }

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

    Html += ThroughAtStation(GroupKeys, Chevron);
    if (NearbyGroups.length) {
        Html += '<details class="PopupMode PopupNearby" open><summary class="PopupModeTitle">' + Chevron +
            '<span class="PopupModeName">Nearby stations</span>' +
            '<span class="PopupModeCount">' + NearbyGroups.length + '</span></summary>';
        NearbyGroups.forEach(function(G) {
            Html += '<div class="PopupNearbyRow" onclick="ShowStationPopupFromSearch(' + EscapeHtml(OmniJs(MainStop(G.Keys))) + ')">' +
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
function LineFitPadding() { return IsPhone() ? {paddingTopLeft: [24, 70], paddingBottomRight: [24, SheetVisible() + 24]} : {paddingTopLeft: [document.body.classList.contains('side-collapsed') ? 60 : 430, 110], paddingBottomRight: [90, 90]}; }          // clear of the panels

function ToggleSidebar() {
    if (IsPhone()) { SetSheet(SheetState === 'peek' ? 'half' : 'peek'); return; }
    SetSidebarCollapsed(!document.getElementById('Sidebar').classList.contains('collapsed'));
}

// Plan a trip and Explore: in the side panel under the search; on the map itself on phones, and while the panel is away
function PlaceTripDock() {
    var dock = document.getElementById('TripDock'), side = document.getElementById('Sidebar'), list = document.getElementById('SidebarScroll'); if (!dock || !side || !list) return;
    var inside = !IsPhone() && !side.classList.contains('collapsed');
    if (inside && dock.parentNode !== side) side.insertBefore(dock, list); else if (!inside && dock.parentNode === side) document.body.appendChild(dock);
}
PlaceTripDock(); window.addEventListener('resize', PlaceTripDock);

// Desktop: slides the sidebar away or back, its tab saying which
function SetSidebarCollapsed(on) {
    var H = document.getElementById('Handle'), t = on ? 'Show the side panel' : 'Hide the side panel';
    document.getElementById('Sidebar').classList.toggle('collapsed', on);
    document.body.classList.toggle('side-collapsed', on); PlaceTripDock();
    if (H) { H.title = t; H.setAttribute('aria-label', t); H.setAttribute('aria-expanded', String(!on)); }
    PositionProjectsCard();
}

// The station or place panel: shown or hidden, the page told so (it opens under the map bar)
function ShowPlacePanel(on) {
    document.getElementById('StationPopupOverlay').style.display = on ? 'flex' : 'none';
    document.body.classList.toggle('panel-open', on);
    if (!on) PulseAt(null);
}
