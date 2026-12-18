import React, { useEffect, useState } from 'react';
import { api } from '../api';
import type { Bundle, CedarDecisionTrace, CollectionHub, Volunteer } from '../types';

interface Props {
  volunteers: Volunteer[];
  hubs: CollectionHub[];
  onRefresh: () => void;
}

export const CedarPlayground: React.FC<Props> = ({ volunteers, hubs, onRefresh }) => {
  const [policySource, setPolicySource] = useState<string>('Loading policy file...');
  const [volunteerId, setVolunteerId] = useState<string>('VOL-SHIVAM');
  const [bundleId, setBundleId] = useState<string>('BND-DU-RESERVE');
  const [action, setAction] = useState<'claimBundle' | 'confirmDelivery' | 'rerouteDispatch'>('claimBundle');
  const [qty, setQty] = useState<number>(25);
  const [activeOverride, setActiveOverride] = useState<number>(0);
  const [result, setResult] = useState<CedarDecisionTrace | null>(null);
  const [loading, setLoading] = useState(false);

  const allBundles: (Bundle & { hubName: string })[] = hubs.flatMap((h) =>
    h.bundles.map((b) => ({ ...b, hubName: h.name }))
  );

  useEffect(() => {
    api
      .getCedarPolicy()
      .then((res) => setPolicySource(res.policy_source))
      .catch(() => setPolicySource('// Failed to load policy file'));
  }, []);

  const runEval = async (overrides?: {
    volunteer_id?: string;
    bundle_id?: string;
    action?: 'claimBundle' | 'confirmDelivery' | 'rerouteDispatch';
    requested_qty?: number;
    active_claims_override?: number;
  }) => {
    const vId = overrides?.volunteer_id ?? volunteerId;
    const bId = overrides?.bundle_id ?? bundleId;
    const act = overrides?.action ?? action;
    const q = overrides?.requested_qty ?? qty;
    const ac = overrides?.active_claims_override ?? activeOverride;

    setVolunteerId(vId);
    setBundleId(bId);
    setAction(act);
    setQty(q);
    setActiveOverride(ac);
    setLoading(true);
    try {
      const trace = await api.evaluateCedar({
        volunteer_id: vId,
        action: act,
        bundle_id: bId,
        requested_qty: q,
        active_claims_override: ac,
      });
      setResult(trace);
      onRefresh();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      <div className="space-y-4 lg:col-span-6">
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
          <div className="font-mono text-[11px] uppercase tracking-wide text-slate-400">
            AWS Cedar Authorization (cedarpy)
          </div>
          <h2 className="mt-0.5 text-base font-bold text-slate-100">Policy Evaluation Check</h2>
          <p className="mt-1 text-xs text-slate-400">
            Checks principal attributes (KYC verification, role, vehicle capacity, active leases) against{' '}
            <code className="text-slate-200">infra/cedar/kambalops.cedar</code> before mutating DynamoDB.
          </p>

          <div className="mt-4">
            <div className="text-[11px] font-medium text-slate-400">Test Cases</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button
                onClick={() =>
                  runEval({
                    volunteer_id: 'VOL-SHIVAM',
                    bundle_id: 'BND-DU-RESERVE',
                    action: 'claimBundle',
                    requested_qty: 20,
                    active_claims_override: 0,
                  })
                }
                className="rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1 text-xs text-slate-200 hover:border-slate-500"
              >
                Volunteer on Reserve (Deny)
              </button>
              <button
                onClick={() =>
                  runEval({
                    volunteer_id: 'VOL-PRACHI',
                    bundle_id: 'BND-DU-RESERVE',
                    action: 'claimBundle',
                    requested_qty: 35,
                    active_claims_override: 0,
                  })
                }
                className="rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1 text-xs text-slate-200 hover:border-slate-500"
              >
                Night Captain on Reserve (Allow)
              </button>
              <button
                onClick={() =>
                  runEval({
                    volunteer_id: 'VOL-UNVERIFIED',
                    bundle_id: 'BND-DU-WOOL',
                    action: 'claimBundle',
                    requested_qty: 10,
                    active_claims_override: 0,
                  })
                }
                className="rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1 text-xs text-slate-200 hover:border-slate-500"
              >
                Unverified KYC (Deny)
              </button>
              <button
                onClick={() =>
                  runEval({
                    volunteer_id: 'VOL-SHIVAM',
                    bundle_id: 'BND-DU-WOOL',
                    action: 'claimBundle',
                    requested_qty: 15,
                    active_claims_override: 2,
                  })
                }
                className="rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1 text-xs text-slate-200 hover:border-slate-500"
              >
                2 Active Leases Limit (Deny)
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-[11px] text-slate-400">Principal</label>
              <select
                value={volunteerId}
                onChange={(e) => setVolunteerId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1.5 text-xs text-slate-100"
              >
                {volunteers.map((v) => (
                  <option key={v.volunteer_id} value={v.volunteer_id}>
                    {v.name} ({v.role}, cap {v.vehicle_capacity}, {v.verified ? 'verified' : 'unverified'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Resource</label>
              <select
                value={bundleId}
                onChange={(e) => setBundleId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1.5 text-xs text-slate-100"
              >
                {allBundles.map((b) => (
                  <option key={b.bundle_id} value={b.bundle_id}>
                    {b.item_type} [{b.tier}] ({b.hubName.split(' ')[0]})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Requested Quantity</label>
              <input
                type="number"
                min={1}
                max={120}
                value={qty}
                onChange={(e) => setQty(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-400">Active Claims (context)</label>
              <input
                type="number"
                min={0}
                max={5}
                value={activeOverride}
                onChange={(e) => setActiveOverride(Number(e.target.value))}
                className="mt-1 w-full rounded border border-slate-700 bg-[#0c1118] px-2.5 py-1.5 font-mono text-xs text-slate-100"
              />
            </div>
          </div>

          <button
            onClick={() => runEval()}
            disabled={loading}
            className="mt-4 w-full rounded-md bg-slate-100 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-white disabled:opacity-50"
          >
            {loading ? 'Evaluating...' : 'Run is_authorized()'}
          </button>

          {result && (
            <div
              className={`mt-4 rounded border p-3.5 ${
                result.decision === 'ALLOW'
                  ? 'border-emerald-700/60 bg-emerald-950/25'
                  : 'border-red-700/60 bg-red-950/25'
              }`}
            >
              <div className="flex items-center justify-between font-mono text-xs">
                <span className={result.decision === 'ALLOW' ? 'font-bold text-emerald-300' : 'font-bold text-red-300'}>
                  {result.decision}
                </span>
                <span className="text-slate-400">{result.latency_ms} ms</span>
              </div>
              <p className="mt-1.5 text-xs text-slate-200">{result.explanation}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {result.determining_policies.map((p) => (
                  <span key={p} className="rounded bg-black/40 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                    @id(&quot;{p}&quot;)
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="lg:col-span-6">
        <div className="h-full rounded-lg border border-slate-800 bg-[#111722] p-4">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="text-slate-300">infra/cedar/kambalops.cedar</span>
            <span className="text-[11px] text-slate-500">PolicySet</span>
          </div>
          <pre className="mt-3 max-h-[500px] overflow-auto rounded border border-slate-800 bg-[#0c1118] p-3.5 font-mono text-[11px] leading-relaxed text-slate-300">
            {policySource}
          </pre>
        </div>
      </div>
    </div>
  );
};
