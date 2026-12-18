import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { ClaimRecord, CollectionHub, Shelter } from '../types';

interface Props {
  hubs: CollectionHub[];
  shelters: Shelter[];
  claims: ClaimRecord[];
  selectedShelterId: string;
  onSelectShelter: (shelterId: string) => void;
  lang: 'en' | 'hi';
}

export const WinterReliefMap: React.FC<Props> = ({
  hubs,
  shelters,
  claims,
  selectedShelterId,
  onSelectShelter,
  lang,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [28.622, 77.24],
      zoom: 11,
      zoomControl: true,
      attributionControl: true,
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
      className: 'kambalops-winter-tiles',
    }).addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group) return;
    group.clearLayers();

    // Active rider routes
    claims
      .filter((c) => c.status === 'CLAIMED_IN_TRANSIT' || c.status === 'REROUTED_IN_TRANSIT')
      .forEach((claim) => {
        const isRerouted = claim.status === 'REROUTED_IN_TRANSIT';
        const line = L.polyline(
          [
            [claim.hub_lat, claim.hub_lon],
            [claim.shelter_lat, claim.shelter_lon],
          ],
          {
            color: isRerouted ? '#0369a1' : '#c2410c',
            weight: 3,
            opacity: 0.92,
            dashArray: '7 5',
          }
        );
        line.bindPopup(
          `<div style="min-width:205px">
            <div style="font-size:10px;font-weight:700;color:${isRerouted ? '#0369a1' : '#c2410c'};text-transform:uppercase">
              ${isRerouted ? 'Rerouted in transit' : 'Active dispatch'}
            </div>
            <div style="font-weight:700;margin-top:3px;font-size:12px;color:#141820">${claim.volunteer_name} (${claim.claim_id})</div>
            <div style="font-size:11px;color:#44403c;margin-top:2px">${claim.quantity} × ${claim.item_type}</div>
            <div style="font-size:11px;color:#57534e;margin-top:3px">${claim.hub_name} → ${claim.shelter_name}</div>
            ${
              claim.rerouted_from_shelter_name
                ? `<div style="font-size:11px;color:#0369a1;margin-top:3px">Diverted from: ${claim.rerouted_from_shelter_name}</div>`
                : ''
            }
          </div>`
        );
        line.addTo(group);

        const midLat = (claim.hub_lat + claim.shelter_lat) / 2;
        const midLon = (claim.hub_lon + claim.shelter_lon) / 2;
        const riderIcon = L.divIcon({
          className: '',
          iconSize: [68, 20],
          iconAnchor: [34, 10],
          html: `<div style="padding:2px 6px;border-radius:3px;background:${
            isRerouted ? '#0369a1' : '#1c1917'
          };border:1px solid #ffffff;color:#ffffff;font-family:'IBM Plex Mono',monospace;font-size:10px;font-weight:600;text-align:center;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.22);">
            ${claim.quantity}u · ${claim.volunteer_name.split(' ')[0]}
          </div>`,
        });
        L.marker([midLat, midLon], { icon: riderIcon }).addTo(group);
      });

    // Collection Hubs (Warm Terracotta Supply Pins)
    hubs.forEach((hub) => {
      const totalAvail = hub.bundles.reduce((acc, b) => acc + b.available_qty, 0);
      const hubIcon = L.divIcon({
        className: '',
        iconSize: [120, 28],
        iconAnchor: [14, 14],
        html: `<div style="display:flex;align-items:center;gap:4px;">
          <div style="width:26px;height:26px;border-radius:3px;background:#c2410c;border:1.5px solid #ffffff;display:flex;align-items:center;justify-content:center;font-family:'IBM Plex Mono',monospace;font-weight:700;font-size:11px;color:#ffffff;box-shadow:0 2px 6px rgba(0,0,0,0.25);">
            ${totalAvail}
          </div>
          <div style="background:#ffffff;border:1px solid #a8a29e;padding:2px 6px;border-radius:3px;font-size:10px;font-weight:700;color:#1c1917;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.12);">
            HUB · ${hub.zone}
          </div>
        </div>`,
      });
      const marker = L.marker([hub.lat, hub.lon], { icon: hubIcon });
      const bundleLines = hub.bundles
        .map(
          (b) =>
            `<div style="display:flex;justify-content:space-between;gap:10px;font-size:11px;margin-top:3px">
              <span style="color:#44403c">${b.item_type}</span>
              <span style="font-family:monospace;font-weight:600;color:#1c1917">${b.available_qty} (v${b.version})</span>
            </div>`
        )
        .join('');
      marker.bindPopup(
        `<div style="min-width:220px">
          <div style="font-size:10px;font-weight:700;color:#c2410c;text-transform:uppercase">Collection Hub</div>
          <div style="font-weight:700;font-size:12px;margin-top:2px;color:#141820">${lang === 'hi' ? hub.name_hi : hub.name}</div>
          <div style="font-size:11px;color:#78716c;margin-bottom:5px">${hub.address}</div>
          ${bundleLines}
        </div>`
      );
      marker.addTo(group);
    });

    // Rain Basera Shelters
    shelters.forEach((sh) => {
      const isCrit = sh.urgency_level === 'CRITICAL';
      const isHigh = sh.urgency_level === 'HIGH';
      const isSelected = sh.shelter_id === selectedShelterId;
      const color = isCrit ? '#b91c1c' : isHigh ? '#b45309' : '#0369a1';

      const shelterIcon = L.divIcon({
        className: '',
        iconSize: [148, 32],
        iconAnchor: [15, 15],
        html: `<div style="position:relative;display:flex;align-items:center;gap:4px;cursor:pointer;">
          ${
            isCrit
              ? `<div class="cold-pulse-ring" style="position:absolute;left:-3px;top:-3px;width:34px;height:34px;border-radius:999px;border:2px solid #b91c1c;"></div>`
              : ''
          }
          <div style="position:relative;width:28px;height:28px;border-radius:999px;background:${color};border:${
          isSelected ? '2.5px solid #141820' : '1.5px solid #ffffff'
        };display:flex;align-items:center;justify-content:center;color:#ffffff;font-family:'IBM Plex Mono',monospace;font-weight:700;font-size:10px;box-shadow:0 2px 6px rgba(0,0,0,0.25);">
            ${sh.weather.temperature_c}°
          </div>
          <div style="background:${isSelected ? '#141820' : '#ffffff'};border:1px solid ${
          isSelected ? '#141820' : '#a8a29e'
        };padding:2px 6px;border-radius:3px;font-size:10px;color:${
          isSelected ? '#ffffff' : '#141820'
        };white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.14);">
            <div style="font-weight:700">${sh.name.split(' ')[0]} ${sh.name.split(' ')[1] || ''}</div>
            <div style="font-size:9px;font-family:'IBM Plex Mono',monospace;color:${
              isCrit ? (isSelected ? '#fca5a5' : '#b91c1c') : isSelected ? '#d6d3d1' : '#57534e'
            }">shortfall ${sh.deficit}</div>
          </div>
        </div>`,
      });

      const marker = L.marker([sh.lat, sh.lon], { icon: shelterIcon });
      marker.on('click', () => onSelectShelter(sh.shelter_id));
      marker.bindPopup(
        `<div style="min-width:210px">
          <div style="font-size:10px;font-weight:700;color:${color};text-transform:uppercase">Rain Basera · ${sh.urgency_level}</div>
          <div style="font-weight:700;font-size:12px;margin-top:2px;color:#141820">${lang === 'hi' ? sh.name_hi : sh.name}</div>
          <div style="font-size:11px;color:#44403c;margin-top:5px">
            Air: <b>${sh.weather.temperature_c}°C</b> (chill <b>${sh.weather.wind_chill_c}°C</b>)<br/>
            Headcount: <b>${sh.occupancy}/${sh.capacity}</b><br/>
            Shortfall: <b>${sh.deficit}</b> · En-route: <b>${sh.in_transit_qty}</b>
          </div>
        </div>`
      );
      marker.addTo(group);
    });
  }, [hubs, shelters, claims, selectedShelterId, onSelectShelter, lang]);

  return (
    <div className="overflow-hidden rounded border border-[#cfc9bc] bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between border-b border-[#e5e0d5] bg-[#faf8f4] px-3.5 py-2">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-700">
            Delhi-NCR Field Map
          </span>
          <span className="font-mono text-[10px] text-stone-500">28.61°N, 77.23°E</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-stone-600">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#c2410c]" />
            Hub Stock
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#0369a1]" />
            Shelter (°C)
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#b91c1c]" />
            Surge (&lt;4°C)
          </span>
        </div>
      </div>
      <div className="relative h-[380px] w-full">
        <div ref={containerRef} className="h-full w-full" />
      </div>
    </div>
  );
};
