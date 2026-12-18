import React from 'react';
import { X } from 'lucide-react';
import type { RaceSimulationResponse } from '../types';

interface Props {
  result: RaceSimulationResponse | null;
  onClose: () => void;
}

export const RaceConditionModal: React.FC<Props> = ({ result, onClose }) => {
  if (!result) return null;

  return (
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/70 p-4">
      <div className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-slate-700 bg-[#111722] shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wide text-slate-400">
              DynamoDB TransactWriteItems · Concurrency Test
            </div>
            <h2 className="mt-0.5 text-base font-bold text-slate-100">
              {result.attempts.length} concurrent claim requests on {result.hub_name} ({result.bundle_id})
            </h2>
            <p className="mt-1 font-mono text-[11px] text-slate-400">
              ConditionExpression: attribute_exists(PK) AND availableQty &gt;= :qty AND version = :expectedVer
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded border border-slate-700 bg-slate-800/70 p-1 text-slate-400 hover:text-white"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3 border-b border-slate-800 bg-[#0c1118] px-5 py-3.5 sm:grid-cols-4">
          <div>
            <div className="text-[11px] text-slate-400">Committed (201)</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-emerald-400">{result.winners_count}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Rejected (409)</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-amber-400">{result.conflicts_count}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Available Stock</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-slate-100">
              {result.initial_available_qty} → {result.final_available_qty}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Item Version</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-slate-100">
              v{result.initial_version} → v{result.final_version}
            </div>
          </div>
        </div>

        <div className="px-5 pt-3.5">
          <div className="rounded border border-slate-800 bg-[#0c1118] px-3 py-2 font-mono text-xs text-emerald-300">
            {result.invariant_verified}
          </div>
        </div>

        <div className="space-y-2 p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Worker Thread Results
          </div>
          {result.attempts.map((attempt) => {
            const won = attempt.outcome === 'WON_ATOMIC_LOCK';
            return (
              <div
                key={attempt.thread_id}
                className={`rounded border p-3 ${
                  won
                    ? 'border-emerald-700/60 bg-emerald-950/20'
                    : 'border-slate-800 bg-[#0c1118]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-400">#{attempt.thread_id}</span>
                    <span className="font-semibold text-slate-100">{attempt.volunteer_name}</span>
                    <span className="text-slate-400">({attempt.requested_qty} units)</span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="text-slate-400">{attempt.latency_ms} ms</span>
                    <span
                      className={`rounded px-2 py-0.5 font-semibold ${
                        won
                          ? 'bg-emerald-900/50 text-emerald-300'
                          : 'bg-amber-900/40 text-amber-300'
                      }`}
                    >
                      HTTP {attempt.http_status}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-slate-300">{attempt.message}</p>
                {attempt.alternative_bundle && (
                  <div className="mt-1.5 font-mono text-[11px] text-sky-300">
                    Fallback hub: {attempt.alternative_bundle.hub_name} ({attempt.alternative_bundle.available_qty}{' '}
                    avail, {attempt.alternative_bundle.distance_km} km)
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
