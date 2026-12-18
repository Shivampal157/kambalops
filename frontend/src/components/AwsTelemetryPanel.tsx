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
      <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <h2 className="text-sm font-bold text-slate-100">
              Service Calls ({snapshot.aws_mode} · {snapshot.aws_region})
            </h2>
          </div>
          <div className="flex flex-wrap gap-2 font-mono text-[11px] text-slate-400">
            <span>table={snapshot.table_name}</span>
            <span>·</span>
            <span>bus={snapshot.event_bus_name}</span>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {(Object.keys(SERVICE_ROLES) as AwsTelemetryEvent['service'][]).map((svc) => (
            <div key={svc} className="rounded border border-slate-800 bg-[#0c1118] p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-200">{svc}</span>
                <span className="font-mono text-xs text-slate-400">{counts[svc] || 0}</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">{SERVICE_ROLES[svc]}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Recent SDK Operations</h3>
          <span className="font-mono text-[11px] text-slate-500">{snapshot.telemetry.length} entries</span>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 font-mono text-[11px] text-slate-400">
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Service</th>
                <th className="py-2 pr-3">Operation</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Latency</th>
                <th className="py-2">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {snapshot.telemetry.map((ev) => (
                <tr key={ev.event_id} className="hover:bg-slate-800/20">
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-slate-500">
                    {new Date(ev.timestamp).toLocaleTimeString([], { hour12: false })}
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 font-medium text-slate-200">{ev.service}</td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-sky-300">{ev.operation}</td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px]">
                    <span
                      className={
                        ev.status === 'SUCCESS'
                          ? 'text-emerald-400'
                          : ev.status === 'CONFLICT'
                          ? 'text-amber-400'
                          : ev.status === 'DENIED'
                          ? 'text-red-400'
                          : 'text-slate-400'
                      }
                    >
                      {ev.status}
                    </span>
                  </td>
                  <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-slate-400">
                    {ev.latency_ms} ms
                  </td>
                  <td className="py-2 text-slate-300">{ev.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
