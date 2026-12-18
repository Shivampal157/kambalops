import React from 'react';
import type { AwsTelemetryEvent, DashboardSnapshot } from '../types';

interface Props {
  snapshot: DashboardSnapshot;
}

const SERVICE_ROLES: Record<AwsTelemetryEvent['service'], string> = {
  DynamoDB: 'Single-table TransactWriteItems + optimistic version check',
  'AWS Cedar': 'Policy evaluation via cedarpy before writes',
  'Strands Agents': 'Tool-calling cold-wave surge reroute planner',
  'Step Functions': 'Claim lease TTL state machine & reaper rollback',
  EventBridge: 'Domain event bus (claims, surges, lease expiry)',
  'Amazon Polly': 'hi-IN / en-IN SSML rider audio synthesis',
  'Amazon SNS': 'Operational topic notifications',
  'Open-Meteo': 'Delhi-NCR temperature & wind-chill feed',
};

export const AwsTelemetryPanel: React.FC<Props> = ({ snapshot }) => {
  const counts: Record<string, number> = {};
  snapshot.telemetry.forEach((ev) => {
    counts[ev.service] = (counts[ev.service] || 0) + 1;
  });

  return (
    <div className="space-y-4">
      <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e0d5] pb-3">
          <h2 className="text-sm font-bold text-stone-900">
            AWS Service Activity ({snapshot.aws_mode} · {snapshot.aws_region})
          </h2>
          <div className="flex flex-wrap gap-2 font-mono text-[11px] text-stone-600">
            <span>table={snapshot.table_name}</span>
            <span>·</span>
            <span>bus={snapshot.event_bus_name}</span>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {(Object.keys(SERVICE_ROLES) as AwsTelemetryEvent['service'][]).map((svc) => (
            <div key={svc} className="rounded border border-[#e5e0d5] bg-[#faf8f4] p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-stone-900">{svc}</span>
                <span className="font-mono text-xs font-semibold text-[#c2410c]">{counts[svc] || 0}</span>
              </div>
              <p className="mt-1 text-[11px] text-stone-600">{SERVICE_ROLES[svc]}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between">
          <h3 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-600">
            SDK Operation Log
          </h3>
          <span className="font-mono text-[11px] text-stone-500">{snapshot.telemetry.length} entries</span>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#e5e0d5] font-mono text-[11px] text-stone-500">
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Service</th>
                <th className="py-2 pr-3">Operation</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Latency</th>
                <th className="py-2">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ece8df]">
              {snapshot.telemetry.map((ev) => (
                <tr key={ev.event_id} className="hover:bg-[#faf8f4]">
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-stone-500">
                    {new Date(ev.timestamp).toLocaleTimeString([], { hour12: false })}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 font-semibold text-stone-900">{ev.service}</td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-[#0369a1]">{ev.operation}</td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] font-semibold">
                    <span
                      className={
                        ev.status === 'SUCCESS'
                          ? 'text-emerald-700'
                          : ev.status === 'CONFLICT'
                          ? 'text-[#c2410c]'
                          : ev.status === 'DENIED'
                          ? 'text-red-700'
                          : 'text-stone-600'
                      }
                    >
                      {ev.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-stone-600">
                    {ev.latency_ms} ms
                  </td>
                  <td className="py-2 text-stone-700">{ev.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
