import React, { useCallback, useEffect, useState } from 'react';
import { Clock, RotateCcw, Volume2 } from 'lucide-react';
import { api, speakBilingualAlert } from './api';
import { AwsTelemetryPanel } from './components/AwsTelemetryPanel';
import { CedarPlayground } from './components/CedarPlayground';
import { RaceConditionModal } from './components/RaceConditionModal';
import { StrandsAgentPanel } from './components/StrandsAgentPanel';
import { WinterReliefMap } from './components/WinterReliefMap';
import type {
  ColdWaveSurgeResponse,
  DashboardSnapshot,
  RaceSimulationResponse,
} from './types';

type ActiveTab = 'command' | 'agent' | 'cedar' | 'aws';

interface ToastState {
  tone: 'success' | 'error' | 'info';
  title: string;
  message: string;
  voiceHi?: string;
  voiceEn?: string;
}

function formatLeaseRemaining(expiresIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((new Date(expiresIso).getTime() - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('command');
  const [lang, setLang] = useState<'en' | 'hi'>('en');
  const [selectedVolunteerId, setSelectedVolunteerId] = useState<string>('VOL-SHIVAM');
  const [selectedShelterId, setSelectedShelterId] = useState<string>('SHL-ISBT-KG');
  const [claimQtyMap, setClaimQtyMap] = useState<Record<string, number>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [raceResult, setRaceResult] = useState<RaceSimulationResponse | null>(null);
  const [surgeResult, setSurgeResult] = useState<ColdWaveSurgeResponse | null>(null);
  const [nowMs, setNowMs] = useState<number>(Date.now());
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchSnapshot = useCallback(async () => {
    try {
      const data = await api.getSnapshot();
      setSnapshot(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Backend unreachable');
    }
  }, []);

  useEffect(() => {
    void fetchSnapshot();
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [fetchSnapshot]);

  const activeVolunteer = snapshot?.volunteers.find((v) => v.volunteer_id === selectedVolunteerId);
  const activeShelter = snapshot?.shelters.find((s) => s.shelter_id === selectedShelterId);

  const handleClaim = async (bundleId: string, defaultQty: number) => {
    const qty = claimQtyMap[bundleId] ?? defaultQty;
    setBusyAction(`claim-${bundleId}`);
    try {
      const res = await api.createClaim({
        volunteer_id: selectedVolunteerId,
        bundle_id: bundleId,
        shelter_id: selectedShelterId,
        quantity: qty,
        lease_seconds: 1800,
      });
      setToast({
        tone: 'success',
        title: `Claim ${res.claim.claim_id} committed (v${res.new_bundle_version})`,
        message: `${res.claim.volunteer_name}: ${res.claim.quantity} × ${res.claim.item_type} -> ${res.claim.shelter_name} (${res.remaining_available_qty} left at hub).`,
        voiceHi: res.voice_alert_hi,
        voiceEn: res.voice_alert_en,
      });
      await fetchSnapshot();
    } catch (err: unknown) {
      const e = err as Error & { status?: number; payload?: { error?: string; message?: string } };
      setToast({
        tone: 'error',
        title:
          e.status === 403
            ? 'Cedar Policy Denied (403)'
            : e.status === 409
            ? 'Optimistic Version Conflict (409)'
            : 'Request Failed',
        message: e.payload?.message || e.message,
      });
      await fetchSnapshot();
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateRace = async (bundleId = 'BND-DU-WOOL') => {
    setBusyAction('race');
    try {
      const res = await api.simulateRaceCondition({
        bundle_id: bundleId,
        shelter_id: selectedShelterId,
        contenders: 5,
        requested_qty: 25,
      });
      setRaceResult(res);
      setToast({
        tone: 'success',
        title: `Concurrency check: ${res.winners_count} committed, ${res.conflicts_count} rejected (409)`,
        message: res.invariant_verified,
      });
      await fetchSnapshot();
    } catch (err) {
      setToast({
        tone: 'error',
        title: 'Concurrency check failed',
        message: err instanceof Error ? err.message : 'Unable to run test',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleTriggerSurge = async (shelterId = 'SHL-ISBT-KG') => {
    setBusyAction('surge');
    try {
      const res = await api.simulateColdWaveSurge({
        shelter_id: shelterId,
        drop_temp_c: 2.8,
        extra_people: 48,
        extra_blankets_needed: 35,
      });
      setSurgeResult(res);
      setSelectedShelterId(shelterId);
      setActiveTab('agent');
      setToast({
        tone: 'info',
        title: `Strands rebalancer: ${res.action_taken}`,
        message: res.reasoning_summary,
        voiceHi: res.voice_alert.text_hi,
        voiceEn: res.voice_alert.text_en,
      });
      await fetchSnapshot();
    } catch (err) {
      setToast({
        tone: 'error',
        title: 'Surge trigger failed',
        message: err instanceof Error ? err.message : 'Request error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmDelivery = async (claimId: string) => {
    setBusyAction(`deliver-${claimId}`);
    try {
      await api.confirmDelivery(claimId, selectedVolunteerId);
      setToast({
        tone: 'success',
        title: `Delivery recorded (${claimId})`,
        message: 'Shelter delivered count incremented and Step Functions lease closed.',
      });
      await fetchSnapshot();
    } catch (err: unknown) {
      const e = err as Error & { payload?: { message?: string } };
      setToast({
        tone: 'error',
        title: 'Cannot confirm delivery',
        message: e.payload?.message || e.message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExpireLease = async (claimId: string) => {
    setBusyAction(`expire-${claimId}`);
    try {
      const res = await api.expireLease(claimId);
      setToast({
        tone: 'info',
        title: `Lease ${claimId} expired — ${res.restored_qty} units returned`,
        message: `LeaseReaper rolled back reservation and restored ${res.restored_qty} units to hub stock.`,
      });
      await fetchSnapshot();
    } catch (err) {
      setToast({
        tone: 'error',
        title: 'Lease expiry failed',
        message: err instanceof Error ? err.message : 'Error expiring lease',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetDemo = async () => {
    setBusyAction('reset');
    try {
      await api.resetDemo();
      setSurgeResult(null);
      setRaceResult(null);
      setToast({
        tone: 'info',
        title: 'Seed data restored',
        message: 'Reset hubs, shelters, and active lease records in DynamoDB.',
      });
      await fetchSnapshot();
    } finally {
      setBusyAction(null);
    }
  };

  if (loadError && !snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0b0f16] p-6">
        <div className="max-w-sm rounded-lg border border-slate-800 bg-[#111722] p-5 text-center">
          <h1 className="text-sm font-bold text-slate-100">API server offline</h1>
          <p className="mt-1.5 text-xs text-slate-400">{loadError}</p>
          <button
            onClick={() => void fetchSnapshot()}
            className="mt-4 rounded bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-950"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#0b0f16] font-mono text-xs text-slate-400">
        Loading dispatch state...
      </div>
    );
  }

  const activeInTransitClaims = snapshot.claims.filter(
    (c) => c.status === 'CLAIMED_IN_TRANSIT' || c.status === 'REROUTED_IN_TRANSIT'
  );

  return (
    <div className="min-h-screen bg-[#0b0f16] pb-12 text-slate-100">
      <header className="sticky top-0 z-[500] border-b border-slate-800 bg-[#0b0f16]/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded border border-amber-500/40 bg-amber-500/15 font-mono text-xs font-bold text-amber-300">
              KO
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <span className="text-sm font-bold tracking-tight text-slate-100">KambalOps</span>
                <span className="text-xs text-slate-500">/</span>
                <span className="text-xs text-slate-400">Delhi Winter Shelter Dispatch</span>
                <span className="hidden rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-300 sm:inline-block">
                  {snapshot.aws_mode} · {snapshot.aws_region}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded border border-slate-700 bg-[#111722] px-2.5 py-1">
              <span className="text-[11px] text-slate-400">Operator:</span>
              <select
                value={selectedVolunteerId}
                onChange={(e) => setSelectedVolunteerId(e.target.value)}
                className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none"
                aria-label="Operator"
              >
                {snapshot.volunteers.map((v) => (
                  <option key={v.volunteer_id} value={v.volunteer_id} className="bg-[#111722] text-slate-100">
                    {v.name} ({v.role === 'NIGHT_CAPTAIN' ? 'Night Captain' : v.verified ? 'Volunteer' : 'Unverified'})
                  </option>
                ))}
              </select>
            </div>

            <button
              onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}
              className="rounded border border-slate-700 bg-[#111722] px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500"
            >
              {lang === 'en' ? 'हिन्दी' : 'EN'}
            </button>

            <button
              onClick={handleResetDemo}
              disabled={busyAction === 'reset'}
              className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-[#111722] px-2.5 py-1 text-xs text-slate-300 hover:border-slate-500"
            >
              <RotateCcw className={`h-3 w-3 ${busyAction === 'reset' ? 'animate-spin' : ''}`} />
              Reset
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-4 px-4 pt-4 sm:px-6">
        {/* Compact Fault & Concurrency Test Bar */}
        <section className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#111722] px-3.5 py-2.5">
          <span className="font-mono text-[11px] text-slate-400">Fault &amp; Load Harness:</span>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => void handleSimulateRace('BND-DU-WOOL')}
              disabled={busyAction !== null}
              className="rounded border border-amber-600/50 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              {busyAction === 'race' ? 'Running 5x threads...' : 'Run 5x Concurrent Claim'}
            </button>
            <button
              onClick={() => void handleTriggerSurge('SHL-ISBT-KG')}
              disabled={busyAction !== null}
              className="rounded border border-sky-600/50 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              {busyAction === 'surge' ? 'Rebalancing...' : 'Simulate 2.8°C Shelter Surge'}
            </button>
            <button
              onClick={() => setActiveTab('cedar')}
              className="rounded border border-slate-700 bg-[#0c1118] px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500"
            >
              Cedar Policy Check
            </button>
            <button
              onClick={() => {
                const target = activeInTransitClaims[0];
                if (target) void handleExpireLease(target.claim_id);
                else
                  setToast({
                    tone: 'info',
                    title: 'No active lease',
                    message: 'Claim a bundle or click Reset to restore an in-transit lease.',
                  });
              }}
              disabled={busyAction !== null}
              className="rounded border border-slate-700 bg-[#0c1118] px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 disabled:opacity-50"
            >
              Expire Active Lease
            </button>
          </div>
        </section>

        {toast && (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
              toast.tone === 'success'
                ? 'border-emerald-800 bg-emerald-950/40 text-emerald-100'
                : toast.tone === 'error'
                ? 'border-red-800 bg-red-950/40 text-red-100'
                : 'border-slate-700 bg-[#111722] text-slate-200'
            }`}
          >
            <div>
              <span className="font-semibold">{toast.title}</span>
              <span className="mx-2 text-slate-500">—</span>
              <span className="text-slate-300">{toast.message}</span>
            </div>
            <div className="flex items-center gap-2">
              {toast.voiceHi && toast.voiceEn && (
                <>
                  <button
                    onClick={() => speakBilingualAlert(toast.voiceHi!, toast.voiceEn!, 'hi')}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-100 hover:bg-slate-700"
                  >
                    <Volume2 className="h-3 w-3" />
                    HI Audio
                  </button>
                  <button
                    onClick={() => speakBilingualAlert(toast.voiceHi!, toast.voiceEn!, 'en')}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] text-slate-100 hover:bg-slate-700"
                  >
                    <Volume2 className="h-3 w-3" />
                    EN Audio
                  </button>
                </>
              )}
              <button onClick={() => setToast(null)} className="text-[11px] text-slate-400 hover:text-white">
                Close
              </button>
            </div>
          </div>
        )}

        {/* Metrics Row */}
        <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Lowest Wind-Chill</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-100">
              {snapshot.metrics.lowest_wind_chill_c}°C
            </div>
            <div className="text-[11px] text-slate-500">Air {snapshot.metrics.lowest_temp_c}°C (Open-Meteo)</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Shelter Shortfall</div>
            <div className="mt-1 font-mono text-xl font-bold text-red-400">
              {snapshot.metrics.total_shelter_deficit}
            </div>
            <div className="text-[11px] text-slate-500">{snapshot.metrics.critical_shelters} critical</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Available at Hubs</div>
            <div className="mt-1 font-mono text-xl font-bold text-amber-300">
              {snapshot.metrics.total_available_units}
            </div>
            <div className="text-[11px] text-slate-500">{snapshot.hubs.length} collection points</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">In Transit</div>
            <div className="mt-1 font-mono text-xl font-bold text-sky-300">
              {snapshot.metrics.total_in_transit_units}
            </div>
            <div className="text-[11px] text-slate-500">{snapshot.metrics.active_scooter_runs} active leases</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Delivered Tonight</div>
            <div className="mt-1 font-mono text-xl font-bold text-emerald-400">
              {snapshot.metrics.total_delivered_units}
            </div>
            <div className="text-[11px] text-slate-500">Confirmed drop-offs</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
            <div className="text-[11px] text-slate-400">Conflicts / Blocks</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-200">
              {snapshot.metrics.race_conflicts_prevented + snapshot.metrics.cedar_policy_blocks}
            </div>
            <div className="text-[11px] text-slate-500">
              {snapshot.metrics.race_conflicts_prevented} lock · {snapshot.metrics.cedar_policy_blocks} policy
            </div>
          </div>
        </section>

        {/* Clean Underline Tabs */}
        <nav className="flex flex-wrap gap-5 border-b border-slate-800 text-xs font-medium">
          {(
            [
              { id: 'command', label: 'Dispatch Board' },
              { id: 'agent', label: `Strands Rebalancer${surgeResult ? ' (1)' : ''}` },
              { id: 'cedar', label: 'Cedar Policies' },
              { id: 'aws', label: `AWS Logs (${snapshot.telemetry.length})` },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`border-b-2 pb-2.5 transition ${
                  active
                    ? 'border-amber-400 text-slate-100'
                    : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {activeTab === 'command' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-4 lg:col-span-7">
              <WinterReliefMap
                hubs={snapshot.hubs}
                shelters={snapshot.shelters}
                claims={snapshot.claims}
                selectedShelterId={selectedShelterId}
                onSelectShelter={setSelectedShelterId}
                lang={lang}
              />

              <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                      Pickup Leases (Step Functions TTL)
                    </h2>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">{activeInTransitClaims.length} active</span>
                </div>

                <div className="mt-3 space-y-2.5">
                  {snapshot.claims.map((claim) => {
                    const isActive =
                      claim.status === 'CLAIMED_IN_TRANSIT' || claim.status === 'REROUTED_IN_TRANSIT';
                    const isRerouted = claim.status === 'REROUTED_IN_TRANSIT';
                    return (
                      <div
                        key={claim.claim_id}
                        className={`rounded border p-3 ${
                          isRerouted
                            ? 'border-sky-700/60 bg-sky-950/20'
                            : isActive
                            ? 'border-slate-700 bg-[#0c1118]'
                            : 'border-slate-800/70 bg-[#0c1118]/60 opacity-70'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold text-amber-300">{claim.claim_id}</span>
                            <span className="font-medium text-slate-100">{claim.volunteer_name}</span>
                            <span className="text-slate-400">
                              {claim.quantity} × {claim.item_type}
                            </span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                              {claim.status}
                            </span>
                          </div>
                          {isActive && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-400">
                              <Clock className="h-3 w-3" />
                              {formatLeaseRemaining(claim.lease_expires_at, nowMs)}
                            </span>
                          )}
                        </div>

                        <div className="mt-1.5 text-xs text-slate-400">
                          {claim.hub_name} → <span className="text-slate-200">{claim.shelter_name}</span>
                        </div>

                        {claim.rerouted_from_shelter_name && (
                          <div className="mt-1.5 font-mono text-[11px] text-sky-300">
                            Diverted from {claim.rerouted_from_shelter_name} ({claim.reroute_reason})
                          </div>
                        )}

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[10px] text-slate-500">
                            {claim.saga_execution_id} · {claim.saga_state}
                          </span>
                          {isActive && (
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => void handleConfirmDelivery(claim.claim_id)}
                                disabled={busyAction !== null}
                                className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                              >
                                Mark Delivered
                              </button>
                              <button
                                onClick={() => void handleExpireLease(claim.claim_id)}
                                disabled={busyAction !== null}
                                className="rounded border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] text-slate-300 hover:border-slate-500 disabled:opacity-50"
                              >
                                Expire Lease
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                    Shelters (by Urgency)
                  </h2>
                  <span className="font-mono text-[10px] text-slate-500">click row to set target</span>
                </div>

                <div className="mt-2.5 space-y-2">
                  {snapshot.shelters.map((sh) => {
                    const selected = sh.shelter_id === selectedShelterId;
                    return (
                      <div
                        key={sh.shelter_id}
                        onClick={() => setSelectedShelterId(sh.shelter_id)}
                        className={`cursor-pointer rounded border p-2.5 transition ${
                          selected
                            ? 'border-amber-500/70 bg-amber-500/5'
                            : 'border-slate-800 bg-[#0c1118] hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-slate-100">
                                {lang === 'hi' ? sh.name_hi : sh.name}
                              </span>
                              {selected && (
                                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                                  selected
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-2.5 font-mono text-[11px] text-slate-400">
                              <span>
                                {sh.weather.temperature_c}°C (chill {sh.weather.wind_chill_c}°C)
                              </span>
                              <span>
                                occ {sh.occupancy}/{sh.capacity}
                              </span>
                              <span className="text-red-300">need {sh.deficit}</span>
                              {sh.in_transit_qty > 0 && (
                                <span className="text-sky-300">+{sh.in_transit_qty} en-route</span>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1">
                            <span
                              className={`font-mono text-[10px] font-semibold ${
                                sh.urgency_level === 'CRITICAL'
                                  ? 'text-red-400'
                                  : sh.urgency_level === 'HIGH'
                                  ? 'text-amber-400'
                                  : 'text-slate-400'
                              }`}
                            >
                              {sh.urgency_level} ({sh.urgency_score})
                            </span>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleTriggerSurge(sh.shelter_id);
                              }}
                              disabled={busyAction !== null}
                              className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:border-slate-500"
                            >
                              Surge test
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
                <div>
                  <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                    Collection Point Stock
                  </h2>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {activeVolunteer?.name} (cap {activeVolunteer?.vehicle_capacity}) →{' '}
                    {activeShelter?.name.split(' ')[0]}
                  </p>
                </div>

                <div className="mt-3 max-h-[500px] space-y-2.5 overflow-y-auto pr-1">
                  {snapshot.hubs.map((hub) => (
                    <div key={hub.hub_id} className="rounded border border-slate-800 bg-[#0c1118] p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-200">
                          {lang === 'hi' ? hub.name_hi : hub.name}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">{hub.zone}</span>
                      </div>

                      <div className="mt-2 space-y-2">
                        {hub.bundles.map((b) => {
                          const isReserve = b.tier === 'EMERGENCY_RESERVE';
                          const defaultQty = Math.min(20, Math.max(5, b.available_qty));
                          const val = claimQtyMap[b.bundle_id] ?? defaultQty;
                          const pct = Math.round((b.available_qty / Math.max(b.total_qty, 1)) * 100);
                          return (
                            <div key={b.bundle_id} className="rounded border border-slate-800/90 bg-[#111722] p-2">
                              <div className="flex items-center justify-between gap-1 text-xs">
                                <span className="font-medium text-slate-200">
                                  {lang === 'hi' ? b.label_hi : b.item_type}
                                </span>
                                <div className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400">
                                  <span>{isReserve ? 'RESERVE' : 'STD'}</span>
                                  <span>·</span>
                                  <span>v{b.version}</span>
                                </div>
                              </div>

                              <div className="mt-1.5 h-1 w-full overflow-hidden rounded bg-slate-800">
                                <div
                                  className={`h-full ${isReserve ? 'bg-slate-400' : 'bg-amber-500'}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>

                              <div className="mt-2 flex items-center justify-between gap-2">
                                <span className="font-mono text-[11px] text-slate-400">
                                  <span className="text-slate-100">{b.available_qty}</span> avail / {b.reserved_qty}{' '}
                                  leased
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min={1}
                                    max={Math.max(1, b.available_qty)}
                                    value={val}
                                    onChange={(e) =>
                                      setClaimQtyMap((prev) => ({
                                        ...prev,
                                        [b.bundle_id]: Number(e.target.value),
                                      }))
                                    }
                                    className="w-12 rounded border border-slate-700 bg-[#0c1118] px-1.5 py-0.5 font-mono text-xs text-slate-100"
                                    aria-label={`Quantity for ${b.item_type}`}
                                  />
                                  <button
                                    onClick={() => void handleClaim(b.bundle_id, defaultQty)}
                                    disabled={busyAction !== null || b.available_qty <= 0}
                                    className="rounded bg-amber-500 px-2.5 py-0.5 text-[11px] font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-40"
                                  >
                                    Claim
                                  </button>
                                  {!isReserve && b.available_qty >= 25 && (
                                    <button
                                      onClick={() => void handleSimulateRace(b.bundle_id)}
                                      disabled={busyAction !== null}
                                      className="rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:border-slate-500"
                                    >
                                      5x race
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'agent' && (
          <StrandsAgentPanel
            surgeResult={surgeResult}
            onTriggerSurge={() => void handleTriggerSurge('SHL-ISBT-KG')}
            loading={busyAction === 'surge'}
          />
        )}

        {activeTab === 'cedar' && (
          <CedarPlayground
            volunteers={snapshot.volunteers}
            hubs={snapshot.hubs}
            onRefresh={() => void fetchSnapshot()}
          />
        )}

        {activeTab === 'aws' && <AwsTelemetryPanel snapshot={snapshot} />}
      </main>

      <RaceConditionModal result={raceResult} onClose={() => setRaceResult(null)} />
    </div>
  );
}
