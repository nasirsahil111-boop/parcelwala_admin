/* eslint-disable @typescript-eslint/no-explicit-any -- Leaflet is loaded from CDN, so it ships no types here. */
/**
 * Leaflet, loaded from the CDN on first use.
 *
 * The admin used to draw zones on Google Maps, which needs an API key (and a
 * billing account behind it) set on every deployment. When the key was missing
 * the zones page could not draw at all. Leaflet + OpenStreetMap needs no key,
 * so the map works on any deployment as-is — the same setup the old admin.html
 * used. Loaded from the CDN rather than an npm package so there is no new
 * dependency to keep in step with React.
 */

let leafletPromise: Promise<any> | null = null;

export function loadLeaflet(): Promise<any> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Maps can only load in the browser'));
  }
  const w = window as any;
  if (w.L) return Promise.resolve(w.L);
  if (leafletPromise) return leafletPromise;

  leafletPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-leaflet-css]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
      link.dataset.leafletCss = '1';
      document.head.appendChild(link);
    }
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    s.async = true;
    s.onload = () => resolve(w.L);
    s.onerror = () => {
      leafletPromise = null;
      reject(new Error('Could not load the map'));
    };
    document.head.appendChild(s);
  });
  return leafletPromise;
}

/** OpenStreetMap streets — the default layer everywhere in the admin. */
export function streetLayer(L: any) {
  return L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  });
}

/**
 * Satellite imagery, keyless. Boundaries get drawn along rivers, rail lines
 * and the edge of built-up land, none of which read clearly on a road map.
 */
export function satelliteLayer(L: any) {
  return L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: 19,
      attribution:
        'Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    }
  );
}

/** A small round draggable handle, styled inline so no icon files are needed. */
export function dotIcon(L: any, colour: string, size = 14) {
  return L.divIcon({
    className: '',
    html:
      `<div style="width:${size}px;height:${size}px;border-radius:50%;` +
      `background:${colour};border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45);` +
      `cursor:grab"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}
