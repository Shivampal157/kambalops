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
        <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-500">
            AWS Cedar Authorization (cedarpy)
          </div>
          <h2 className="mt-0.5 text-base font-bold text-stone-900">Policy Evaluation Bench</h2>
          <p className="mt-1 text-xs text-stone-600">
            Validates principal attributes (KYC verification, role, vehicle capacity, active leases) against{' '}
            <code className="font-mono text-stone-900">infra/cedar/kambalops.cedar</code> prior to DynamoDB mutations.
          </p>

          <div className="mt-4">
            <div className="font-mono text-[11px] font-semibold uppercase text-stone-500">Sample Checks</div>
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
                className="rounded border border-stone-300 bg-[#faf8f4] px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-100"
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
                className="rounded border border-stone-300 bg-[#faf8f4] px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-100"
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
                className="rounded border border-stone-300 bg-[#faf8f4] px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-100"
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
                className="rounded border border-stone-300 bg-[#faf8f4] px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-100"
              >
                2 Active Leases Cap (Deny)
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="text-[11px] font-medium text-stone-600">Principal</label>
              <select
                value={volunteerId}
                onChange={(e) => setVolunteerId(e.target.value)}
                className="mt-1 w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
              >
                {volunteers.map((v) => (
                  <option key={v.volunteer_id} value={v.volunteer_id}>
                    {v.name} ({v.role}, cap {v.vehicle_capacity}, {v.verified ? 'verified' : 'unverified'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-stone-600">Resource</label>
              <select
                value={bundleId}
                onChange={(e) => setBundleId(e.target.value)}
                className="mt-1 w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
              >
                {allBundles.map((b) => (
                  <option key={b.bundle_id} value={b.bundle_id}>
                    {b.item_type} [{b.tier}] ({b.hubName.split(' ')[0]})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-medium text-stone-600">Requested Quantity</label>
              <input
                type="number"
                min={1}
                max={120}
                value={qty}
                onChange={(e) => setQty(Number(e.target.value))}
                className="mt-1 w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900"
              />
            </div>
            <div>
              <label className="text-[11px] font-medium text-stone-600">Active Claims (context)</label>
              <input
                type="number"
                min={0}
                max={5}
                value={activeOverride}
                onChange={(e) => setActiveOverride(Number(e.target.value))}
                className="mt-1 w-full rounded border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900"
              />
            </div>
          </div>

          <button
            onClick={() => runEval()}
            disabled={loading}
            className="mt-4 w-full rounded bg-[#141820] px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
          >
            {loading ? 'Evaluating...' : 'Evaluate cedarpy.is_authorized()'}
          </button>

          {result && (
            <div
              className={`mt-4 rounded border p-3.5 ${
                result.decision === 'ALLOW'
                  ? 'border-emerald-400 bg-emerald-50'
                  : 'border-red-300 bg-red-50'
              }`}
            >
              <div className="flex items-center justify-between font-mono text-xs">
                <span className={result.decision === 'ALLOW' ? 'font-bold text-emerald-800' : 'font-bold text-red-800'}>
                  DECISION: {result.decision}
                </span>
                <span className="text-stone-600">{result.latency_ms} ms</span>
              </div>
              <p className="mt-1.5 text-xs text-stone-800">{result.explanation}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {result.determining_policies.map((p) => (
                  <span
                    key={p}
                    className="rounded border border-stone-300 bg-white px-2 py-0.5 font-mono text-[11px] text-stone-800"
                  >
                    @id(&quot;{p}&quot;)
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="lg:col-span-6">
        <div className="h-full rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between font-mono text-xs">
            <span className="font-semibold text-stone-800">infra/cedar/kambalops.cedar</span>
            <span className="text-[11px] text-stone-500">Loaded PolicySet</span>
          </div>
          <pre className="mt-3 max-h-[500px] overflow-auto rounded bg-[#141820] p-3.5 font-mono text-[11px] leading-relaxed text-slate-200">
            {policySource}
          </pre>
        </div>
      </div>
    </div>
  );
};
