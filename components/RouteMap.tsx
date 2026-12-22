/* eslint-disable @typescript-eslint/no-explicit-any -- Leaflet is loaded from CDN, so it ships no types here. */
'use client';

import { useEffect, useRef } from 'react';
import { loadLeaflet, streetLayer } from '@/lib/leaflet';

type Point = { lat: number; lon: number };

function pinIcon(L: any, label: string, colour: string) {
  return L.divIcon({
    className: '',
    html:
      `<div style="width:24px;height:24px;border-radius:50%;background:${colour};` +
      `border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.45);color:#fff;` +
      `font:700 12px/20px system-ui,sans-serif;text-align:center">${label}</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });
}

/**
 * Pickup and drop on a free OpenStreetMap — replaces the Google Static Maps
 * image, which rendered as a broken picture whenever the deployment had no
 * Google Maps API key set.
 */
export default function RouteMap({
  pickup,
  drop,
}: {
  pickup?: Point | null;
  drop?: Point | null;
}) {
  const elRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let map: any = null;
    loadLeaflet()
      .then((L) => {
        if (cancelled || !elRef.current) return;
        map = L.map(elRef.current, { scrollWheelZoom: false });
        streetLayer(L).addTo(map);
        const pts: [number, number][] = [];
        if (pickup) {
          L.marker([pickup.lat, pickup.lon], {
            icon: pinIcon(L, 'P', '#16a34a'),
          }).addTo(map);
          pts.push([pickup.lat, pickup.lon]);
        }
        if (drop) {
          L.marker([drop.lat, drop.lon], {
            icon: pinIcon(L, 'D', '#dc2626'),
          }).addTo(map);
          pts.push([drop.lat, drop.lon]);
        }
        if (pts.length === 2) {
          L.polyline(pts, { color: '#f97316', weight: 3, dashArray: '6 6' }).addTo(map);
          map.fitBounds(pts, { padding: [36, 36] });
        } else if (pts.length === 1) {
          map.setView(pts[0], 14);
        }
        setTimeout(() => map && map.invalidateSize(), 60);
      })
      .catch(() => {
        /* The addresses above the map still carry the information. */
      });
    return () => {
      cancelled = true;
      if (map) map.remove();
    };
  }, [pickup?.lat, pickup?.lon, drop?.lat, drop?.lon]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={elRef}
      className="h-[280px] w-full rounded-lg border border-slate-100 bg-slate-100"
    />
  );
}
