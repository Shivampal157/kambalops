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
      className: 'kambalops-dark-tiles',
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
            color: isRerouted ? '#38bdf8' : '#eab308',
            weight: 2.5,
            opacity: 0.9,
            dashArray: '6 6',
            className: 'route-flow',
          }
        );
        line.bindPopup(
          `<div style="min-width:200px">
            <div style="font-size:10px;font-weight:600;color:${isRerouted ? '#38bdf8' : '#eab308'};text-transform:uppercase">
              ${isRerouted ? 'Rerouted in transit' : 'In transit'}
            </div>
            <div style="font-weight:600;margin-top:3px;font-size:12px">${claim.volunteer_name} (${claim.claim_id})</div>
            <div style="font-size:11px;color:#cbd5e1;margin-top:2px">${claim.quantity} × ${claim.item_type}</div>
            <div style="font-size:11px;color:#94a3b8;margin-top:3px">${claim.hub_name} -> ${claim.shelter_name}</div>
            ${
              claim.rerouted_from_shelter_name
                ? `<div style="font-size:11px;color:#7dd3fc;margin-top:3px">Prev: ${claim.rerouted_from_shelter_name}</div>`
                : ''
            }
          </div>`
        );
        line.addTo(group);

        const midLat = (claim.hub_lat + claim.shelter_lat) / 2;
        const midLon = (claim.hub_lon + claim.shelter_lon) / 2;
        const riderIcon = L.divIcon({
          className: '',
          iconSize: [58, 20],
          iconAnchor: [29, 10],
          html: `<div style="padding:2px 6px;border-radius:4px;background:#0f1419;border:1px solid ${
            isRerouted ? '#38bdf8' : '#eab308'
          };color:${
            isRerouted ? '#7dd3fc' : '#fde047'
          };font-family:monospace;font-size:10px;font-weight:600;text-align:center;white-space:nowrap;">
            ${claim.quantity}u · ${claim.volunteer_name.split(' ')[0]}
          </div>`,
        });
        L.marker([midLat, midLon], { icon: riderIcon }).addTo(group);
      });

    hubs.forEach((hub) => {
      const totalAvail = hub.bundles.reduce((acc, b) => acc + b.available_qty, 0);
      const hubIcon = L.divIcon({
        className: '',
        iconSize: [116, 28],
        iconAnchor: [14, 14],
        html: `<div style="display:flex;align-items:center;gap:5px;">
          <div style="width:26px;height:26px;border-radius:5px;background:#ca8a04;border:1px solid #fef08a;display:flex;align-items:center;justify-content:center;font-family:monospace;font-weight:700;font-size:11px;color:#090d12;">
            ${totalAvail}
          </div>
          <div style="background:#0f1419;border:1px solid #334155;padding:2px 6px;border-radius:4px;font-size:10px;font-weight:600;color:#e2e8f0;white-space:nowrap;">
            Hub · ${hub.zone}
          </div>
        </div>`,
      });
      const marker = L.marker([hub.lat, hub.lon], { icon: hubIcon });
      const bundleLines = hub.bundles
        .map(
          (b) =>
            `<div style="display:flex;justify-content:space-between;gap:10px;font-size:11px;margin-top:3px">
              <span style="color:#cbd5e1">${b.item_type}</span>
              <span style="font-family:monospace;color:#f8fafc">${b.available_qty} (v${b.version})</span>
            </div>`
        )
        .join('');
      marker.bindPopup(
        `<div style="min-width:220px">
          <div style="font-size:10px;font-weight:600;color:#eab308;text-transform:uppercase">Collection Point</div>
          <div style="font-weight:600;font-size:12px;margin-top:2px">${lang === 'hi' ? hub.name_hi : hub.name}</div>
          <div style="font-size:11px;color:#94a3b8;margin-bottom:5px">${hub.address}</div>
          ${bundleLines}
        </div>`
      );
      marker.addTo(group);
    });

    shelters.forEach((sh) => {
      const isCrit = sh.urgency_level === 'CRITICAL';
      const isHigh = sh.urgency_level === 'HIGH';
      const isSelected = sh.shelter_id === selectedShelterId;
      const color = isCrit ? '#dc2626' : isHigh ? '#ea580c' : '#0284c7';

      const shelterIcon = L.divIcon({
        className: '',
        iconSize: [142, 32],
        iconAnchor: [15, 15],
        html: `<div style="position:relative;display:flex;align-items:center;gap:5px;cursor:pointer;">
          ${
            isCrit
              ? `<div class="cold-pulse-ring" style="position:absolute;left:-3px;top:-3px;width:34px;height:34px;border-radius:999px;border:1.5px solid #ef4444;"></div>`
              : ''
          }
          <div style="position:relative;width:28px;height:28px;border-radius:999px;background:${color};border:${
          isSelected ? '2px solid #ffffff' : '1px solid #0f1419'
        };display:flex;align-items:center;justify-content:center;color:#fff;font-family:monospace;font-weight:700;font-size:10px;">
            ${sh.weather.temperature_c}°
          </div>
          <div style="background:#0f1419;border:1px solid ${
            isSelected ? '#eab308' : '#334155'
          };padding:2px 6px;border-radius:4px;font-size:10px;color:#f1f5f9;white-space:nowrap;">
            <div style="font-weight:600">${sh.name.split(' ')[0]} ${sh.name.split(' ')[1] || ''}</div>
            <div style="font-size:9px;font-family:monospace;color:${isCrit ? '#fca5a5' : '#94a3b8'}">deficit ${sh.deficit}</div>
          </div>
        </div>`,
      });

      const marker = L.marker([sh.lat, sh.lon], { icon: shelterIcon });
      marker.on('click', () => onSelectShelter(sh.shelter_id));
      marker.bindPopup(
        `<div style="min-width:210px">
          <div style="font-size:10px;font-weight:600;color:${color};text-transform:uppercase">Shelter · ${sh.urgency_level}</div>
          <div style="font-weight:600;font-size:12px;margin-top:2px">${lang === 'hi' ? sh.name_hi : sh.name}</div>
          <div style="font-size:11px;color:#cbd5e1;margin-top:5px">
            Temp: <b>${sh.weather.temperature_c}°C</b> (feels <b>${sh.weather.wind_chill_c}°C</b>)<br/>
            Occupancy: <b>${sh.occupancy}/${sh.capacity}</b><br/>
            Shortfall: <b>${sh.deficit}</b> · En-route: <b>${sh.in_transit_qty}</b>
          </div>
        </div>`
      );
      marker.addTo(group);
    });
  }, [hubs, shelters, claims, selectedShelterId, onSelectShelter, lang]);

  return (
    <div className="relative h-[400px] w-full overflow-hidden rounded-lg border border-slate-800 bg-[#0d131c]">
      <div ref={containerRef} className="h-full w-full" />
      <div className="pointer-events-none absolute bottom-2.5 left-2.5 z-[400] flex flex-wrap items-center gap-3 rounded border border-slate-700/80 bg-[#0f1419]/95 px-2.5 py-1.5 text-[11px] text-slate-300">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-xs bg-yellow-600" />
          Hub (avail units)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-sky-600" />
          Shelter (°C)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full bg-red-600" />
          Critical (&lt;4°C)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-3.5 border-t border-dashed border-sky-400" />
          Rerouted
        </span>
      </div>
    </div>
  );
};
