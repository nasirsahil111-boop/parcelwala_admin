/**
 * Service area editor — pick the city, then draw what it actually covers.
 *
 * The city used to be a free-text box typed after drawing, which meant the map
 * opened on a hardcoded centre no matter where you worked, a typo silently
 * created a zone belonging to no city, and every city's zones were drawn on top
 * of each other. Choosing the city first fixes all three: the map goes there,
 * the name comes from the city list, and the zones you see are that city's.
 *
 * Leaflet + OpenStreetMap rather than Google Maps: Google needs an API key
 * (and billing behind it) on every deployment, and when the key was missing
 * this page could not draw at all. Leaflet needs no key, and the drawing
 * tools are hand-rolled below — click to place boundary points, drag any
 * point to correct it, drag a circle's edge to resize it — so a boundary can
 * still be corrected instead of restarted. A satellite layer is offered for
 * the same reason Google was: city edges read better from above.
 */

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '@/lib/api';
import { dotIcon, loadLeaflet, satelliteLayer, streetLayer } from '@/lib/leaflet';
import {
  hexesInBounds,
  hexKey,
  hexRing,
  hexWidthKm,
  keyToHex,
  pointToHex,
  type Hex,
} from '@/lib/hexGrid';

type Pt = { lat: number; lon: number };

interface Area {
  id: string;
  name: string;
  city?: string;
  serviceType?: 'hyperlocal' | 'intercity' | 'both';
  type?: 'circle' | 'polygon' | 'hexes';
  cells?: { points: Pt[] }[];
  hexes?: Hex[];
  hexSizeKm?: number;
  lat: number;
  lon: number;
  radiusKm: number;
  polygon?: Pt[];
  isActive: boolean;
}

interface City {
  id: string;
  name: string;
  state: string;
  isActive: boolean;
}

/**
 * An open intercity leg. Matched in both directions by the server, so one row
 * covers Ujjain to Indore and Indore to Ujjain.
 */
interface Route {
  id: string;
  fromCity: string;
  toCity: string;
  baseFare: number;
  heavyFare: number;
  gstPercent: number;
  isActive: boolean;
}

type Mode = 'idle' | 'polygon' | 'circle' | 'hexes';

/** Cell sizes offered, labelled by how wide a cell is on the ground. */
const HEX_SIZES = [0.6, 1.2, 2, 3.5];

/** Past this many cells on screen the grid is unreadable and slow to draw. */
const MAX_GRID_CELLS = 450;
type Svc = 'hyperlocal' | 'intercity' | 'both';

const SERVICES: { key: Svc; label: string; hint: string }[] = [
  { key: 'hyperlocal', label: 'Local', hint: 'Draw the ground a rider covers' },
  { key: 'intercity', label: 'Intercity', hint: 'Pick which cities connect' },
];

/**
 * Does this drawn area actually govern anything?
 *
 * Only local delivery is bounded by drawn ground. Intercity is a leg between
 * two towns and is decided by the route list alone — the server never consults
 * an area for it. So an area marked intercity-only governs nothing at all, and
 * listing it next to the ones that do only suggests intercity is fenced.
 *
 * Areas drawn before service types existed have no serviceType and govern
 * local, which is why anything that is not explicitly intercity counts.
 */
const governsLocal = (area: { serviceType?: Svc }) =>
  (area.serviceType || 'both') !== 'intercity';

/** Ratlam — only used before a city is chosen, so the canvas is not blank. */
const FALLBACK_CENTRE: [number, number] = [23.3315, 75.0367];

const DRAFT_COLOUR = '#0ea5e9';

/**
 * The shape being drawn, kept in a ref because Leaflet owns the layers and
 * React only needs to know one exists. `finished` separates a shape still
 * being placed from one ready to name and save.
 */
type Draft =
  | { kind: 'polygon'; group: any; markers: any[]; shape: any; finished: boolean }
  | {
      kind: 'circle';
      group: any;
      circle: any;
      centreMarker: any;
      edgeMarker: any;
      finished: boolean;
    };

/** The point `metres` due east of a centre — where a circle's resize handle sits. */
function eastOf(centre: { lat: number; lng: number }, metres: number) {
  const dLon =
    metres / (111320 * Math.cos((centre.lat * Math.PI) / 180));
  return { lat: centre.lat, lng: centre.lng + dLon };
}

export default function ZonesPage() {
  const mapEl = useRef<HTMLDivElement | null>(null);
  const lRef = useRef<any>(null);
  const mapRef = useRef<any>(null);
  const savedShapesRef = useRef<any[]>([]);
  const draftRef = useRef<Draft | null>(null);
  /** Map event handlers are bound once, so they read the mode from a ref. */
  const modeRef = useRef<Mode>('idle');
  /** The grid drawn over the current view, and the cells switched on. */
  const gridRef = useRef<any[]>([]);
  const paintedRef = useRef<any[]>([]);

  const [areas, setAreas] = useState<Area[]>([]);
  const [cities, setCities] = useState<City[]>([]);
  const [loading, setLoading] = useState(true);
  const [mapError, setMapError] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);

  const [city, setCity] = useState('');
  const [mode, setMode] = useState<Mode>('idle');
  const [hasDraft, setHasDraft] = useState(false);
  const [hexSizeKm, setHexSizeKm] = useState(1.2);
  const [painted, setPainted] = useState<Set<string>>(new Set());
  const [gridTooFine, setGridTooFine] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const [svc, setSvc] = useState<Svc>('hyperlocal');
  const isIntercity = svc === 'intercity';
  const [routes, setRoutes] = useState<Route[]>([]);
  const [newRoute, setNewRoute] = useState({ to: '', baseFare: '', heavyFare: '', gst: '18' });
  const [savingRoute, setSavingRoute] = useState(false);
  /** Id of the saved area loaded into the editor, or null for a new area. */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** City whose geocode-centring should be skipped once (edit fits its own bounds). */
  const skipGeocodeRef = useRef<string | null>(null);

  const selectedCity = useMemo(
    () => cities.find((c) => c.name === city) || null,
    [cities, city]
  );

  const editingArea = useMemo(
    () => areas.find((a) => a.id === editingId) || null,
    [areas, editingId]
  );

  const cityAreas = useMemo(
    () => areas.filter((a) => (a.city || '') === city && governsLocal(a)),
    [areas, city]
  );

  // ── data ────────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [areaRes, cityRes, routeRes] = await Promise.all([
        apiRequest<{ areas: Area[] }>('/admin/service-areas'),
        apiRequest<{ cities: City[] }>('/admin/cities/metrics?days=1'),
        apiRequest<{ routes: Route[] }>('/admin/cities/routes?includeInactive=true').catch(
          () => ({ routes: [] as Route[] })
        ),
      ]);
      setAreas(areaRes.areas || []);
      setCities((cityRes.cities || []).filter((c) => c.name));
      setRoutes(routeRes?.routes || []);
    } catch (e: any) {
      setError(e.message || 'Could not load service areas');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // ── drawing helpers ───────────────────────────────────────────────────────
  // Bound to the map once at init, so these read refs and setState only —
  // never render-scope values that would go stale.

  const redrawDraftPolygon = (draft: Extract<Draft, { kind: 'polygon' }>) => {
    const L = lRef.current;
    const pts = draft.markers.map((m) => m.getLatLng());
    if (draft.shape) draft.group.removeLayer(draft.shape);
    draft.shape =
      pts.length >= 3
        ? L.polygon(pts, {
            color: DRAFT_COLOUR,
            weight: 2,
            fillColor: DRAFT_COLOUR,
            fillOpacity: 0.2,
          })
        : pts.length === 2
        ? L.polyline(pts, { color: DRAFT_COLOUR, weight: 2 })
        : null;
    if (draft.shape) draft.group.addLayer(draft.shape);
    // Handles stay above the fill so they can always be grabbed.
    draft.markers.forEach((m) => m.bringToFront());
  };

  const finishPolygon = () => {
    const draft = draftRef.current;
    if (!draft || draft.kind !== 'polygon' || draft.markers.length < 3) return;
    draft.finished = true;
    redrawDraftPolygon(draft);
    setHasDraft(true);
    // One shape at a time: drawing mode off the moment a shape lands, so a
    // stray click cannot leave a second invisible overlay behind.
    setMode('idle');
  };

  const makeVertexMarker = (
    draft: Extract<Draft, { kind: 'polygon' }>,
    latlng: any,
    isFirst: boolean
  ) => {
    const L = lRef.current;
    const marker = L.marker(latlng, {
      draggable: true,
      icon: dotIcon(L, isFirst ? '#f97316' : DRAFT_COLOUR),
    }).addTo(draft.group);
    if (isFirst) {
      // Clicking the first (orange) point closes the boundary.
      marker.on('click', finishPolygon);
    }
    marker.on('drag', () => redrawDraftPolygon(draft));
    marker.on('dragend', () => redrawDraftPolygon(draft));
    return marker;
  };

  /** Index after which a new point least distorts a finished boundary. */
  const nearestSegmentIndex = (markers: any[], latlng: any) => {
    const pts = markers.map((m) => m.getLatLng());
    let best = pts.length - 1;
    let bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b.lng - a.lng;
      const dy = b.lat - a.lat;
      const len2 = dx * dx + dy * dy || 1e-12;
      const t = Math.max(
        0,
        Math.min(1, ((latlng.lng - a.lng) * dx + (latlng.lat - a.lat) * dy) / len2)
      );
      const px = a.lng + t * dx - latlng.lng;
      const py = a.lat + t * dy - latlng.lat;
      const d = px * px + py * py;
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  const addPolygonVertex = (latlng: any) => {
    const L = lRef.current;
    const map = mapRef.current;
    if (!L || !map) return;
    let draft = draftRef.current;
    if (draft && draft.kind === 'polygon' && draft.finished) {
      // Editing a saved boundary: a click inserts a point into the nearest
      // edge instead of starting over, so the old shape can be expanded.
      const at = nearestSegmentIndex(draft.markers, latlng) + 1;
      draft.markers.splice(at, 0, makeVertexMarker(draft, latlng, false));
      redrawDraftPolygon(draft);
      return;
    }
    if (!draft || draft.kind !== 'polygon') {
      draft = {
        kind: 'polygon',
        group: L.layerGroup().addTo(map),
        markers: [],
        shape: null,
        finished: false,
      };
      draftRef.current = draft;
    }
    draft.markers.push(
      makeVertexMarker(draft, latlng, draft.markers.length === 0)
    );
    redrawDraftPolygon(draft);
  };

  const syncCircleHandles = (draft: Extract<Draft, { kind: 'circle' }>) => {
    const centre = draft.circle.getLatLng();
    draft.centreMarker.setLatLng(centre);
    draft.edgeMarker.setLatLng(eastOf(centre, draft.circle.getRadius()));
  };

  const makeCircleDraft = (latlng: any, radius: number, finished: boolean) => {
    const L = lRef.current;
    const map = mapRef.current;
    const group = L.layerGroup().addTo(map);
    const circle = L.circle(latlng, {
      radius,
      color: DRAFT_COLOUR,
      weight: 2,
      fillColor: DRAFT_COLOUR,
      fillOpacity: 0.2,
    }).addTo(group);
    const centreMarker = L.marker(latlng, {
      draggable: true,
      icon: dotIcon(L, '#f97316'),
    }).addTo(group);
    const edgeMarker = L.marker(latlng, {
      draggable: true,
      icon: dotIcon(L, DRAFT_COLOUR),
    }).addTo(group);
    const draft: Extract<Draft, { kind: 'circle' }> = {
      kind: 'circle',
      group,
      circle,
      centreMarker,
      edgeMarker,
      finished,
    };
    draftRef.current = draft;

    centreMarker.on('drag', () => {
      circle.setLatLng(centreMarker.getLatLng());
      syncCircleHandles(draft);
    });
    edgeMarker.on('drag', () => {
      const r = map.distance(circle.getLatLng(), edgeMarker.getLatLng());
      if (r > 20) circle.setRadius(r);
    });
    edgeMarker.on('dragend', () => syncCircleHandles(draft));
    syncCircleHandles(draft);
    return draft;
  };

  const startCircle = (latlng: any) => {
    const map = mapRef.current;
    if (!lRef.current || !map) return;
    const draft = makeCircleDraft(latlng, 1, false);
    const { circle } = draft;

    // Drag outwards from the centre to set the radius, like the old tool.
    map.dragging.disable();
    const onMove = (e: any) => {
      const r = map.distance(latlng, e.latlng);
      if (r > 1) circle.setRadius(r);
      syncCircleHandles(draft);
    };
    const onUp = () => {
      map.off('mousemove', onMove);
      map.off('mouseup', onUp);
      map.dragging.enable();
      // A plain click still means "a radius around here" — give it a sane
      // starting size the edge handle can then adjust.
      if (circle.getRadius() < 50) circle.setRadius(1000);
      syncCircleHandles(draft);
      draft.finished = true;
      setHasDraft(true);
      setMode('idle');
    };
    map.on('mousemove', onMove);
    map.on('mouseup', onUp);
  };

  // ── map ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    // The map section unmounts for intercity; when it comes back the div is
    // new, so the map is rebuilt rather than left pointing at a dead node.
    if (isIntercity) return;
    let cancelled = false;
    loadLeaflet()
      .then((L) => {
        if (cancelled || !mapEl.current) return;
        if (mapRef.current && mapRef.current.getContainer() === mapEl.current) {
          mapRef.current.invalidateSize();
          return;
        }
        if (mapRef.current) {
          mapRef.current.remove();
          mapRef.current = null;
          savedShapesRef.current = [];
          gridRef.current = [];
          setMapReady(false);
        }
        lRef.current = L;
        // Wheel zoom starts off so scrolling the page past the map is never
        // trapped by it; a click into the map turns wheel zoom on, leaving
        // the map turns it back off. Buttons and pinch always work.
        const map = L.map(mapEl.current, { scrollWheelZoom: false }).setView(
          FALLBACK_CENTRE,
          11
        );
        map.on('click', () => map.scrollWheelZoom.enable());
        map
          .getContainer()
          .addEventListener('mouseleave', () => map.scrollWheelZoom.disable());
        const streets = streetLayer(L).addTo(map);
        L.control
          .layers({ Streets: streets, Satellite: satelliteLayer(L) })
          .addTo(map);
        map.on('click', (e: any) => {
          if (modeRef.current === 'polygon') addPolygonVertex(e.latlng);
        });
        map.on('dblclick', () => {
          if (modeRef.current === 'polygon') finishPolygon();
        });
        map.on('mousedown', (e: any) => {
          if (modeRef.current === 'circle' && e.originalEvent?.button === 0) {
            startCircle(e.latlng);
          }
        });
        mapRef.current = map;
        setMapReady(true);
        // The container may have been sized after mount (fonts, banners).
        setTimeout(() => map.invalidateSize(), 60);
      })
      .catch((e) => !cancelled && setMapError(e.message));

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isIntercity]);

  /** Move the map to the chosen city. */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedCity || !mapReady) return;
    if (skipGeocodeRef.current === selectedCity.name) {
      skipGeocodeRef.current = null;
      return;
    }
    let cancelled = false;

    // Geocode rather than store coordinates on the city: the city record only
    // carries a name, and a name is what an admin actually knows. Nominatim
    // is OpenStreetMap's own search — no key, same as the tiles.
    const q = [selectedCity.name, selectedCity.state, 'India']
      .filter(Boolean)
      .join(', ');
    fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=in&q=${encodeURIComponent(q)}`,
      { headers: { Accept: 'application/json' } }
    )
      .then((r) => r.json())
      .then((results: any[]) => {
        if (cancelled || !results?.length) return;
        // Nominatim often ranks the district boundary first (Ratlam district
        // is far bigger than Ratlam city); the place result is the town the
        // admin means, so it wins when present.
        const hit =
          results.find((r) => r.class === 'place') || results[0];
        map.setView([Number(hit.lat), Number(hit.lon)], 12);
      })
      .catch(() => {
        /* The map simply stays where it is; drawing still works. */
      });

    return () => {
      cancelled = true;
    };
  }, [selectedCity, mapReady]);

  /** Draw the zones that already exist. */
  useEffect(() => {
    const L = lRef.current;
    const map = mapRef.current;
    if (!L || !map) return;

    savedShapesRef.current.forEach((s) => s.remove());
    savedShapesRef.current = [];

    const visible = showOthers
      ? areas
      : areas.filter((a) => (a.city || '') === city && governsLocal(a));

    visible.forEach((a) => {
      // The area being edited is shown as the editable draft instead, so the
      // old and new boundaries never sit on top of each other.
      if (a.id === editingId) return;
      const mine = (a.city || '') === city && governsLocal(a);
      // Other cities' zones stay on the map but recede — useful for spotting a
      // gap at a boundary, distracting if they compete for attention.
      const colour = !mine ? '#94a3b8' : a.isActive ? '#f97316' : '#cbd5e1';
      const opts = {
        color: colour,
        weight: mine ? 2 : 1,
        opacity: mine ? 0.9 : 0.5,
        fillColor: colour,
        fillOpacity: mine ? 0.15 : 0.05,
        interactive: false,
      };

      // A painted area is many rings; one polygon per cell in a group, so the
      // gaps between cells close up and it reads as one shape.
      if (a.type === 'hexes' && a.cells?.length) {
        const group = L.layerGroup(
          a.cells.map((cell) =>
            L.polygon(
              cell.points.map((p) => [p.lat, p.lon]),
              opts
            )
          )
        ).addTo(map);
        savedShapesRef.current.push(group);
        return;
      }

      const shape =
        a.type === 'polygon' && a.polygon?.length
          ? L.polygon(
              a.polygon.map((p) => [p.lat, p.lon]),
              opts
            )
          : L.circle([a.lat, a.lon], {
              ...opts,
              radius: (a.radiusKm || 0) * 1000,
            });

      shape.addTo(map);
      savedShapesRef.current.push(shape);
    });
  }, [areas, city, svc, showOthers, mapReady, editingId]);

  /** Keep the map's behaviour in step with the drawing mode. */
  useEffect(() => {
    modeRef.current = mode;
    const map = mapRef.current;
    if (!map) return;
    map.getContainer().style.cursor = mode === 'idle' ? '' : 'crosshair';
    // Double-click closes a boundary; it must not also zoom.
    if (mode === 'polygon') map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
    // Switching tools mid-shape discards the unfinished shape, as the old
    // drawing tool did — a half-placed boundary is never saved by accident.
    const draft = draftRef.current;
    if (draft && !draft.finished && mode !== (draft.kind === 'polygon' ? 'polygon' : 'circle')) {
      draft.group.remove();
      draftRef.current = null;
    }
  }, [mode, mapReady]);

  /**
   * Draw the grid over whatever is on screen, and keep it in step as the map
   * moves. Cells are styled in place when toggled rather than redrawn, so
   * painting stays instant.
   */
  useEffect(() => {
    const L = lRef.current;
    const map = mapRef.current;
    if (!L || !map) return;

    const clearGrid = () => {
      gridRef.current.forEach((g) => g.poly.remove());
      gridRef.current = [];
    };

    if (mode !== 'hexes') {
      clearGrid();
      setGridTooFine(false);
      return;
    }

    const style = (key: string) => ({
      color: paintedRef.current.includes(key) ? '#F97316' : '#94A3B8',
      opacity: paintedRef.current.includes(key) ? 0.9 : 0.35,
      weight: 1,
      fillColor: '#F97316',
      fillOpacity: paintedRef.current.includes(key) ? 0.35 : 0.02,
    });

    const draw = () => {
      const b = map.getBounds();
      const sw = b.getSouthWest();
      const ne = b.getNorthEast();
      const cells = hexesInBounds(
        { lat: sw.lat, lon: sw.lng },
        { lat: ne.lat, lon: ne.lng },
        hexSizeKm,
        MAX_GRID_CELLS + 1
      );

      clearGrid();
      if (cells.length > MAX_GRID_CELLS) {
        setGridTooFine(true);
        return;
      }
      setGridTooFine(false);

      for (const h of cells) {
        const key = hexKey(h);
        const poly = L.polygon(
          hexRing(h, hexSizeKm).map((pt) => [pt.lat, pt.lon]),
          { ...style(key) }
        ).addTo(map);
        poly.on('click', () => {
          const on = !paintedRef.current.includes(key);
          setPainted((prev) => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            paintedRef.current = [...next];
            return next;
          });
          // Restyled here rather than on a redraw, so a tap lands immediately.
          poly.setStyle({
            color: on ? '#F97316' : '#94A3B8',
            opacity: on ? 0.9 : 0.35,
            fillOpacity: on ? 0.35 : 0.02,
          });
        });
        gridRef.current.push({ key, poly });
      }
    };

    draw();
    map.on('moveend zoomend', draw);
    return () => {
      map.off('moveend zoomend', draw);
      clearGrid();
    };
  }, [mode, hexSizeKm, mapReady]);

  /** Keep the ref in step so the click handler sees the current selection. */
  useEffect(() => {
    paintedRef.current = [...painted];
  }, [painted]);

  const clearDraft = () => {
    draftRef.current?.group.remove();
    draftRef.current = null;
    setPainted(new Set());
    paintedRef.current = [];
    setHasDraft(false);
    setMode('idle');
    setName('');
    setError(null);
    setEditingId(null);
  };

  /**
   * Load a saved area back into the editor so its boundary can be corrected
   * or expanded instead of deleted and redrawn from memory.
   */
  const startEdit = (a: Area) => {
    const L = lRef.current;
    const map = mapRef.current;
    if (!L || !map) {
      setError('Map is still loading — try Edit again in a moment');
      return;
    }
    clearDraft();
    setSvc('hyperlocal');
    if (a.city && a.city !== city) skipGeocodeRef.current = a.city;
    setCity(a.city || city);
    setName(a.name || '');
    setEditingId(a.id);
    setError(null);

    if (a.type === 'hexes' && (a.hexes?.length || a.cells?.length)) {
      const size = a.hexSizeKm || 1.2;
      setHexSizeKm(size);
      // Older painted areas may only carry cell rings; the centre of a ring
      // falls back into the same cell, so the selection can be recovered.
      const keys = a.hexes?.length
        ? a.hexes.map(hexKey)
        : (a.cells || []).map((cell) => {
            const n = cell.points.length || 1;
            const centre = cell.points.reduce(
              (acc, pt) => ({ lat: acc.lat + pt.lat / n, lon: acc.lon + pt.lon / n }),
              { lat: 0, lon: 0 }
            );
            return hexKey(pointToHex(centre, size));
          });
      setPainted(new Set(keys));
      paintedRef.current = keys;
      setHasDraft(true);
      setMode('hexes');
      const pts = (a.cells || []).flatMap((c) =>
        c.points.map((pt) => [pt.lat, pt.lon])
      );
      if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.15));
      return;
    }

    if (a.type === 'polygon' && a.polygon?.length) {
      const draft: Extract<Draft, { kind: 'polygon' }> = {
        kind: 'polygon',
        group: L.layerGroup().addTo(map),
        markers: [],
        shape: null,
        finished: true,
      };
      draftRef.current = draft;
      a.polygon.forEach((pt, i) =>
        draft.markers.push(makeVertexMarker(draft, [pt.lat, pt.lon], i === 0))
      );
      redrawDraftPolygon(draft);
      setHasDraft(true);
      // Polygon mode stays on so a click inserts a point into the boundary.
      setMode('polygon');
      map.fitBounds(
        L.latLngBounds(a.polygon.map((pt) => [pt.lat, pt.lon])).pad(0.15)
      );
      return;
    }

    // Circle (also the fallback for very old areas with no type).
    const draft = makeCircleDraft(
      [a.lat, a.lon],
      Math.max(50, (a.radiusKm || 1) * 1000),
      true
    );
    setHasDraft(true);
    setMode('idle');
    map.fitBounds(draft.circle.getBounds().pad(0.15));
  };

  const save = async () => {
    const shape = draftRef.current;
    if (!city) {
      setError('Choose a service city first');
      return;
    }
    if (!name.trim()) {
      setError('Give the area a name');
      return;
    }

    // Painted cells: one ring per cell, so the server keeps doing the same
    // point-in-polygon test and never has to know about a grid.
    if (mode === 'hexes' || painted.size > 0) {
      if (painted.size === 0) {
        setError('Tap the map to select at least one cell');
        return;
      }
      const hexes = [...painted].map(keyToHex);
      setSaving(true);
      setError(null);
      try {
        await apiRequest(
          editingId ? `/admin/service-areas/${editingId}` : '/admin/service-areas',
          {
            method: editingId ? 'PATCH' : 'POST',
            body: JSON.stringify({
              name: name.trim(),
              city,
              serviceType: editingArea?.serviceType || 'hyperlocal',
              type: 'hexes',
              // Wrapped per ring: Firestore rejects arrays of arrays.
              cells: hexes.map((h) => ({ points: hexRing(h, hexSizeKm) })),
              hexes,
              hexSizeKm,
              isActive: editingArea ? editingArea.isActive : true,
            }),
          }
        );
        clearDraft();
        setMode('idle');
        await load();
      } catch (e: any) {
        setError(e.message || 'Could not save the area');
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!shape || !shape.finished) return;

    // Read the shape now, not when it was drawn — it stays editable until save,
    // and the dragged version is the one the admin means.
    let body: Record<string, unknown>;

    if (shape.kind === 'circle') {
      const c = shape.circle.getLatLng();
      body = {
        name: name.trim(),
        city,
        type: 'circle',
        lat: c.lat,
        lon: c.lng,
        radiusKm: Math.round((shape.circle.getRadius() / 1000) * 100) / 100,
        serviceType: editingArea?.serviceType || 'hyperlocal',
        isActive: editingArea ? editingArea.isActive : true,
      };
    } else {
      const path: Pt[] = shape.markers.map((m) => {
        const ll = m.getLatLng();
        return { lat: ll.lat, lon: ll.lng };
      });
      if (path.length < 3) {
        setError('A drawn area needs at least 3 points');
        return;
      }
      body = {
        name: name.trim(),
        city,
        serviceType: editingArea?.serviceType || 'hyperlocal',
        type: 'polygon',
        polygon: path,
        isActive: editingArea ? editingArea.isActive : true,
      };
    }

    setSaving(true);
    setError(null);
    try {
      await apiRequest(
        editingId ? `/admin/service-areas/${editingId}` : '/admin/service-areas',
        {
          method: editingId ? 'PATCH' : 'POST',
          body: JSON.stringify(body),
        }
      );
      clearDraft();
      await load();
    } catch (e: any) {
      setError(e.message || 'Could not save the area');
    } finally {
      setSaving(false);
    }
  };

  const sameCity = (a?: string, b?: string) =>
    (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();

  /** Every open leg that touches the selected city, in either direction. */
  const cityRoutes = useMemo(
    () => routes.filter((r) => sameCity(r.fromCity, city) || sameCity(r.toCity, city)),
    [routes, city]
  );

  const addRoute = async () => {
    const base = Number(newRoute.baseFare);
    const heavy = Number(newRoute.heavyFare);
    if (!newRoute.to) return setError('Choose the city at the other end');
    if (!(base > 0) || !(heavy > 0)) return setError('Both fares must be more than zero');

    setSavingRoute(true);
    setError(null);
    try {
      await apiRequest('/admin/cities/routes', {
        method: 'POST',
        body: JSON.stringify({
          fromCity: city,
          toCity: newRoute.to,
          baseFare: base,
          heavyFare: heavy,
          gstPercent: Number(newRoute.gst) || 0,
        }),
      });
      setNewRoute({ to: '', baseFare: '', heavyFare: '', gst: '18' });
      await load();
    } catch (e: any) {
      setError(e.message || 'Could not open the route');
    } finally {
      setSavingRoute(false);
    }
  };

  /** Closing only flips a flag, so the same fares can be put straight back. */
  const reopenRoute = async (r: Route) => {
    try {
      await apiRequest('/admin/cities/routes', {
        method: 'POST',
        body: JSON.stringify({
          fromCity: r.fromCity,
          toCity: r.toCity,
          baseFare: r.baseFare,
          heavyFare: r.heavyFare,
          gstPercent: r.gstPercent,
        }),
      });
      await load();
    } catch (e: any) {
      alert(e.message || 'Could not reopen the route');
    }
  };

  const removeRoute = async (r: Route) => {
    if (!confirm(`Close ${r.fromCity} to ${r.toCity}? Customers can no longer book it.`)) return;
    try {
      await apiRequest(`/admin/cities/routes/${r.id}`, { method: 'DELETE' });
      await load();
    } catch (e: any) {
      alert(e.message || 'Failed');
    }
  };

  const toggle = async (a: Area) => {
    try {
      await apiRequest(`/admin/service-areas/${a.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !a.isActive }),
      });
      await load();
    } catch (e: any) {
      alert(e.message || 'Failed');
    }
  };

  const remove = async (a: Area) => {
    if (!confirm(`Delete "${a.name}"? Addresses inside it stop being serviceable.`)) return;
    try {
      await apiRequest(`/admin/service-areas/${a.id}`, { method: 'DELETE' });
      await load();
    } catch (e: any) {
      alert(e.message || 'Failed');
    }
  };

  const listed = showOthers ? areas : cityAreas;
  const activeEverywhere = areas.filter((a) => a.isActive).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Service areas</h1>
        <p className="text-sm text-slate-500">
          Both pickup and drop must fall inside an active area.
        </p>
      </div>

      {activeEverywhere === 0 && !loading && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <strong>No active areas anywhere.</strong> Area checking is switched off while
          this is empty, so every address is accepted. Mark one to start enforcing it.
        </div>
      )}

      {/* ── Step 1: the city ─────────────────────────────────────────────── */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="min-w-[240px]">
            <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Step 1 · Service city
            </label>
            <select
              value={city}
              onChange={(e) => {
                if (
                  editingId &&
                  !confirm('Editing is in progress. Switch city and discard the changes?')
                )
                  return;
                clearDraft();
                setCity(e.target.value);
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-orange-400"
            >
              <option value="">Choose a city…</option>
              {cities.map((c) => (
                <option key={c.id} value={c.name}>
                  {c.name}
                  {c.state ? `, ${c.state}` : ''}
                  {c.isActive ? '' : ' (inactive)'}
                </option>
              ))}
            </select>
          </div>

          {city && (
            <div className="text-sm text-slate-600">
              <span className="font-medium text-slate-900">{cityAreas.length}</span> area
              {cityAreas.length === 1 ? '' : 's'} in {city} for{' '}
              {svc === 'both' ? 'either service' : svc === 'hyperlocal' ? 'local' : 'intercity'}
            </div>
          )}

          <label className="ml-auto flex items-center gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={showOthers}
              onChange={(e) => setShowOthers(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            Show other cities&apos; areas
          </label>
        </div>

        {cities.length === 0 && !loading && (
          <p className="mt-3 text-sm text-amber-700">
            No cities yet. Add one on the Cities page first — an area has to belong
            somewhere.
          </p>
        )}
      </div>

      {/* ── Step 2: which service ────────────────────────────────────────── */}
      <div
        className={`rounded-xl border p-4 transition ${
          city ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-60'
        }`}
      >
        <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-slate-500">
          Step 2 · Which service does this boundary govern?
        </label>
        <div className="flex flex-wrap gap-2">
          {SERVICES.map((o) => (
            <button
              key={o.key}
              disabled={!city}
              onClick={() => {
                if (
                  editingId &&
                  o.key !== svc &&
                  !confirm('Editing is in progress. Switch service and discard the changes?')
                )
                  return;
                clearDraft();
                setSvc(o.key);
              }}
              className={`rounded-lg border px-4 py-2 text-left transition disabled:cursor-not-allowed ${
                svc === o.key
                  ? 'border-orange-500 bg-orange-50'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <span
                className={`block text-sm font-semibold ${
                  svc === o.key ? 'text-orange-700' : 'text-slate-800'
                }`}
              >
                {o.label}
              </span>
              <span className="block text-xs text-slate-500">{o.hint}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-slate-500">
          {isIntercity
            ? 'Intercity is not bounded by a drawn area. A pickup anywhere in one city can go anywhere in the other, so the only thing to set is which cities connect.'
            : 'Local orders are refused unless pickup and drop are both inside this boundary.'}
        </p>
      </div>

      {/* ── Intercity: which legs are open ───────────────────────────────── */}
      {svc === 'intercity' && city && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <label className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
            Step 2b · Routes from {city}
          </label>
          <p className="mb-3 text-xs text-slate-500">
            Intercity needs no drawn area — a route is the whole configuration. It
            says which two cities connect and what that leg costs, and a pickup
            anywhere in one can go anywhere in the other. Each route works both
            ways, so one row covers {city} to the other city and back.
          </p>

          {cityRoutes.length > 0 && (
            <div className="mb-3 overflow-hidden rounded-lg border border-slate-200">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Leg</th>
                    <th className="px-3 py-2">Up to 3 kg</th>
                    <th className="px-3 py-2">Over 3 kg</th>
                    <th className="px-3 py-2">GST</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cityRoutes.map((r) => (
                    <tr key={r.id} className={r.isActive ? '' : 'bg-slate-50 text-slate-400'}>
                      <td
                        className={`px-3 py-2 font-medium ${
                          r.isActive ? 'text-slate-900' : 'text-slate-400 line-through'
                        }`}
                      >
                        {r.fromCity} ⇄ {r.toCity}
                      </td>
                      <td className="px-3 py-2">₹{r.baseFare}</td>
                      <td className="px-3 py-2">₹{r.heavyFare}</td>
                      <td className="px-3 py-2">{r.gstPercent}%</td>
                      <td className="px-3 py-2">
                        <span
                          className={`rounded-full px-2 py-1 text-xs font-medium ${
                            r.isActive
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {r.isActive ? 'Open' : 'Closed'}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {r.isActive ? (
                          <button
                            onClick={() => removeRoute(r)}
                            className="rounded-lg border border-rose-300 px-3 py-1 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                          >
                            Close
                          </button>
                        ) : (
                          <button
                            onClick={() => reopenRoute(r)}
                            className="rounded-lg border border-emerald-300 px-3 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50"
                          >
                            Reopen
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr_1fr_0.7fr_auto]">
            <select
              value={newRoute.to}
              onChange={(e) => setNewRoute((r) => ({ ...r, to: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Connect to…</option>
              {cities
                .filter((c) => !sameCity(c.name, city))
                .map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
            </select>
            <input
              type="number"
              min={0}
              value={newRoute.baseFare}
              onChange={(e) => setNewRoute((r) => ({ ...r, baseFare: e.target.value }))}
              placeholder="Up to 3 kg (₹)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              min={0}
              value={newRoute.heavyFare}
              onChange={(e) => setNewRoute((r) => ({ ...r, heavyFare: e.target.value }))}
              placeholder="Over 3 kg (₹)"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="number"
              min={0}
              value={newRoute.gst}
              onChange={(e) => setNewRoute((r) => ({ ...r, gst: e.target.value }))}
              placeholder="GST %"
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              onClick={addRoute}
              disabled={savingRoute}
              className="rounded-lg bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
            >
              {savingRoute ? 'Opening…' : 'Open route'}
            </button>
          </div>

          {routes.filter((r) => r.isActive).length === 0 && (
            <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
              No routes anywhere yet, so intercity is unrestricted — any two mapped
              cities can be booked. The first route you open starts enforcing the list.
            </p>
          )}
        </div>
      )}

      {/* Everything below is about drawn ground, which intercity does not use.
          Showing a map and a Draw button on an intercity city only invites
          someone to fence a service that is not fenced. */}
      {!isIntercity && (
        <>
      {/* ── Step 3: the shape ────────────────────────────────────────────── */}
      <div
        className={`rounded-xl border p-4 transition ${
          city ? 'border-sky-200 bg-sky-50' : 'border-slate-200 bg-slate-50 opacity-60'
        }`}
      >
        <label className="mb-2 block text-xs font-semibold uppercase tracking-wide text-slate-500">
          Step 3 · Mark the area
        </label>

        {!city ? (
          <p className="text-sm text-slate-500">Choose a city and a service above to start marking.</p>
        ) : !hasDraft && painted.size === 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setMode(mode === 'polygon' ? 'idle' : 'polygon')}
              className={`rounded-lg px-4 py-2 text-sm font-semibold ${
                mode === 'polygon'
                  ? 'bg-sky-600 text-white'
                  : 'border border-sky-300 bg-white text-sky-700 hover:bg-sky-100'
              }`}
            >
              Draw boundary
            </button>
            <button
              onClick={() => setMode(mode === 'circle' ? 'idle' : 'circle')}
              className={`rounded-lg px-4 py-2 text-sm font-semibold ${
                mode === 'circle'
                  ? 'bg-sky-600 text-white'
                  : 'border border-sky-300 bg-white text-sky-700 hover:bg-sky-100'
              }`}
            >
              Draw radius
            </button>
            <button
              onClick={() => setMode(mode === 'hexes' ? 'idle' : 'hexes')}
              className={`rounded-lg px-4 py-2 text-sm font-semibold ${
                mode === 'hexes'
                  ? 'bg-sky-600 text-white'
                  : 'border border-sky-300 bg-white text-sky-700 hover:bg-sky-100'
              }`}
            >
              Paint cells
            </button>
            <p className="text-sm text-sky-900">
              {mode === 'polygon'
                ? 'Click around the boundary, then click the orange first point (or double-click) to close it. Drag any point to adjust.'
                : mode === 'circle'
                ? 'Drag from the centre outwards to set the radius — or just click, then drag the edge handle.'
                : mode === 'hexes'
                ? 'Tap cells to switch them on. Tap again to remove. The area is whatever you cover.'
                : 'Painting cells is the quickest — no lines to place, and a wrong tap is just another tap.'}
            </p>

            {mode === 'hexes' && (
              <div className="mt-1 flex w-full flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-slate-500">Cell size</span>
                {HEX_SIZES.map((sz) => (
                  <button
                    key={sz}
                    onClick={() => {
                      // Cells of one size do not line up with another, so the
                      // selection cannot carry across a size change.
                      setPainted(new Set());
                      paintedRef.current = [];
                      setHexSizeKm(sz);
                    }}
                    className={`rounded-lg border px-3 py-1 text-xs font-semibold ${
                      hexSizeKm === sz
                        ? 'border-orange-400 bg-orange-50 text-orange-700'
                        : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {hexWidthKm(sz).toFixed(1)} km
                  </button>
                ))}
                {gridTooFine && (
                  <span className="text-xs text-amber-700">
                    Zoom in to paint at this size.
                  </span>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-sky-900">
              {editingArea
                ? `Editing "${editingArea.name}" — ${
                    painted.size > 0
                      ? 'tap cells to add or remove ground'
                      : 'drag the points to expand or correct the boundary, click the map to add a point'
                  }, then save changes.`
                : painted.size > 0
                ? `${painted.size} cell${painted.size === 1 ? '' : 's'} selected — keep tapping to adjust, then name it and save.`
                : 'Drag the points to adjust the boundary, then name it and save.'}
            </p>
            <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={`Area name, e.g. ${city} city`}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button
                onClick={clearDraft}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
              >
                {editingId ? 'Cancel edit' : 'Discard'}
              </button>
              <button
                onClick={save}
                disabled={saving || !name.trim()}
                className="rounded-lg bg-sky-600 px-5 py-2 text-sm font-semibold text-white disabled:opacity-50"
              >
                {saving ? 'Saving…' : editingId ? 'Save changes' : `Save to ${city}`}
              </button>
            </div>
          </div>
        )}

        {error && <p className="mt-2 text-sm text-rose-600">{error}</p>}
      </div>

      {/* ── Map ──────────────────────────────────────────────────────────── */}
      {mapError ? (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {mapError}. Existing areas can still be managed from the list below.
        </div>
      ) : (
        <div className="relative">
          <div
            ref={mapEl}
            className="h-[300px] w-full rounded-xl border border-slate-200 bg-slate-100 sm:h-[360px]"
          />
          {!city && mapReady && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-slate-900/35">
              <span className="rounded-lg bg-white px-4 py-2 text-sm font-medium text-slate-700 shadow">
                Choose a service city to begin
              </span>
            </div>
          )}
        </div>
      )}

      {/* ── List ─────────────────────────────────────────────────────────── */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Area</th>
              <th className="px-4 py-3">City</th>
              <th className="px-4 py-3">Shape</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                  Loading…
                </td>
              </tr>
            ) : listed.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                  {city ? `No areas in ${city} yet` : 'Choose a city to see its areas'}
                </td>
              </tr>
            ) : (
              listed.map((a) => (
                <tr
                  key={a.id}
                  className={a.id === editingId ? 'bg-sky-50' : 'hover:bg-slate-50'}
                >
                  <td className="px-4 py-3 font-medium text-slate-900">{a.name}</td>
                  <td className="px-4 py-3 text-slate-600">{a.city || '—'}</td>
                  <td className="px-4 py-3 text-slate-600">
                    {a.type === 'hexes'
                      ? `Cells · ${a.cells?.length ?? 0}`
                      : a.type === 'polygon'
                      ? `Boundary · ${a.polygon?.length ?? 0} points`
                      : `Radius · ${a.radiusKm} km`}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-1 text-xs font-medium ${
                        a.isActive
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {a.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    <button
                      onClick={() => startEdit(a)}
                      disabled={a.id === editingId}
                      className="mr-2 rounded-lg border border-sky-300 px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-50 disabled:cursor-default disabled:opacity-50"
                    >
                      {a.id === editingId ? 'Editing…' : 'Edit'}
                    </button>
                    <button
                      onClick={() => toggle(a)}
                      disabled={a.id === editingId}
                      className="mr-2 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      {a.isActive ? 'Disable' : 'Enable'}
                    </button>
                    <button
                      onClick={() => remove(a)}
                      disabled={a.id === editingId}
                      className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50 disabled:cursor-default disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
        </>
      )}
    </div>
  );
}
