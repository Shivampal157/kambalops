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
    <div className="fixed inset-0 z-[1000] flex items-center justify-center bg-stone-950/55 p-4">
      <div className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded border border-[#bfb8a8] bg-white text-stone-900 shadow-2xl">
        <div className="flex items-start justify-between border-b border-[#e5e0d5] bg-[#faf8f4] px-5 py-3.5">
          <div>
            <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-500">
              DynamoDB TransactWriteItems · Concurrency Verification
            </div>
            <h2 className="mt-0.5 text-base font-bold text-stone-900">
              {result.attempts.length} simultaneous claims on {result.hub_name} ({result.bundle_id})
            </h2>
            <p className="mt-1 font-mono text-[11px] text-stone-600">
              ConditionExpression: attribute_exists(PK) AND availableQty &gt;= :qty AND version = :expectedVer
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded border border-stone-300 bg-white p-1 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 divide-x divide-[#e5e0d5] border-b border-[#e5e0d5] bg-white sm:grid-cols-4">
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-stone-500">Committed (201)</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-emerald-700">{result.winners_count}</div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-stone-500">Rejected (409)</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-[#c2410c]">{result.conflicts_count}</div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-stone-500">Hub Stock</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-stone-900">
              {result.initial_available_qty} → {result.final_available_qty}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-stone-500">Item Version</div>
            <div className="mt-0.5 font-mono text-xl font-bold text-stone-900">
              v{result.initial_version} → v{result.final_version}
            </div>
          </div>
        </div>

        <div className="px-5 pt-3.5">
          <div className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 font-mono text-xs text-emerald-900">
            {result.invariant_verified}
          </div>
        </div>

        <div className="space-y-2 p-5">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            Concurrent Worker Outcomes
          </div>
          {result.attempts.map((attempt) => {
            const won = attempt.outcome === 'WON_ATOMIC_LOCK';
            return (
              <div
                key={attempt.thread_id}
                className={`rounded border p-3 ${
                  won
                    ? 'border-emerald-400 bg-emerald-50/60'
                    : 'border-[#e5e0d5] bg-[#faf8f4]'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-stone-500">#{attempt.thread_id}</span>
                    <span className="font-bold text-stone-900">{attempt.volunteer_name}</span>
                    <span className="text-stone-500">({attempt.requested_qty} units)</span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-[11px]">
                    <span className="text-stone-500">{attempt.latency_ms} ms</span>
                    <span
                      className={`rounded px-2 py-0.5 font-semibold ${
                        won
                          ? 'border border-emerald-300 bg-emerald-100 text-emerald-900'
                          : 'border border-orange-300 bg-orange-100 text-orange-900'
                      }`}
                    >
                      HTTP {attempt.http_status}
                    </span>
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-stone-700">{attempt.message}</p>
                {attempt.alternative_bundle && (
                  <div className="mt-1.5 font-mono text-[11px] text-[#0369a1]">
                    Nearest alternate: {attempt.alternative_bundle.hub_name} ({attempt.alternative_bundle.available_qty}{' '}
                    avail · {attempt.alternative_bundle.distance_km} km)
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
