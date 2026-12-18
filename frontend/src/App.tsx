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
        title: `Waybill ${res.claim.claim_id} committed (v${res.new_bundle_version})`,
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
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="max-w-sm rounded border border-[#cfc9bc] bg-white p-5 text-center shadow-sm">
          <h1 className="text-sm font-bold text-stone-900">Dispatch server offline</h1>
          <p className="mt-1.5 text-xs text-stone-600">{loadError}</p>
          <button
            onClick={() => void fetchSnapshot()}
            className="mt-4 rounded bg-[#141820] px-3 py-1.5 text-xs font-semibold text-white"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center font-mono text-xs text-stone-600">
        Loading Delhi-NCR winter dispatch board...
      </div>
    );
  }

  const activeInTransitClaims = snapshot.claims.filter(
    (c) => c.status === 'CLAIMED_IN_TRANSIT' || c.status === 'REROUTED_IN_TRANSIT'
  );

  return (
    <div className="min-h-screen pb-12">
      {/* Grounded Ink Civic Masthead */}
      <header className="sticky top-0 z-[500] border-b border-stone-800 bg-[#141820] text-stone-100">
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-7 w-7 items-center justify-center rounded-xs bg-[#c2410c] font-mono text-xs font-bold text-white">
              KO
            </div>
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-sm font-bold tracking-tight text-white">KambalOps</span>
              <span className="font-mono text-[11px] text-stone-400">
                DELHI-NCR RAIN BASERA DISPATCH DESK
              </span>
              <span className="hidden rounded-xs border border-stone-700 bg-stone-900 px-1.5 py-0.5 font-mono text-[10px] text-stone-300 sm:inline-block">
                aws:{snapshot.aws_mode} · {snapshot.aws_region}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-xs border border-stone-700 bg-stone-900 px-2.5 py-1">
              <span className="font-mono text-[10px] uppercase text-stone-400">Desk Operator:</span>
              <select
                value={selectedVolunteerId}
                onChange={(e) => setSelectedVolunteerId(e.target.value)}
                className="bg-transparent text-xs font-medium text-white focus:outline-none"
                aria-label="Operator"
              >
                {snapshot.volunteers.map((v) => (
                  <option key={v.volunteer_id} value={v.volunteer_id} className="bg-stone-900 text-white">
                    {v.name} ({v.role === 'NIGHT_CAPTAIN' ? 'Night Captain' : v.verified ? 'Volunteer' : 'Unverified'})
                  </option>
                ))}
              </select>
            </div>

            <button
              onClick={() => setLang(lang === 'en' ? 'hi' : 'en')}
              className="rounded-xs border border-stone-700 bg-stone-900 px-2.5 py-1 text-xs font-medium text-stone-200 hover:bg-stone-800"
            >
              {lang === 'en' ? 'हिन्दी' : 'EN'}
            </button>

            <button
              onClick={handleResetDemo}
              disabled={busyAction === 'reset'}
              className="inline-flex items-center gap-1.5 rounded-xs border border-stone-700 bg-stone-900 px-2.5 py-1 text-xs font-medium text-stone-200 hover:bg-stone-800"
            >
              <RotateCcw className={`h-3 w-3 ${busyAction === 'reset' ? 'animate-spin' : ''}`} />
              Reset
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1400px] space-y-4 px-4 pt-4 sm:px-6">
        {/* Field Verification Harness Strip */}
        <section className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#cfc9bc] bg-white px-3.5 py-2.5 shadow-sm">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 rounded-full bg-[#c2410c]" />
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-700">
              System Verification Drills
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => void handleSimulateRace('BND-DU-WOOL')}
              disabled={busyAction !== null}
              className="rounded border border-[#c2410c] bg-[#c2410c] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#9a3412] disabled:opacity-50"
            >
              {busyAction === 'race' ? 'Running 5x threads...' : 'Run 5x Concurrent Claim'}
            </button>
            <button
              onClick={() => void handleTriggerSurge('SHL-ISBT-KG')}
              disabled={busyAction !== null}
              className="rounded border border-[#0369a1] bg-[#0369a1] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#075985] disabled:opacity-50"
            >
              {busyAction === 'surge' ? 'Rebalancing...' : 'Simulate 2.8°C Shelter Surge'}
            </button>
            <button
              onClick={() => setActiveTab('cedar')}
              className="rounded border border-stone-300 bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-100"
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
              className="rounded border border-stone-300 bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-100 disabled:opacity-50"
            >
              Expire Active Lease
            </button>
          </div>
        </section>

        {toast && (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded border px-3.5 py-2.5 text-xs shadow-sm ${
              toast.tone === 'success'
                ? 'border-emerald-400 bg-emerald-50 text-emerald-950'
                : toast.tone === 'error'
                ? 'border-red-400 bg-red-50 text-red-950'
                : 'border-[#cfc9bc] bg-white text-stone-900'
            }`}
          >
            <div>
              <span className="font-bold">{toast.title}</span>
              <span className="mx-2 text-stone-400">|</span>
              <span>{toast.message}</span>
            </div>
            <div className="flex items-center gap-2">
              {toast.voiceHi && toast.voiceEn && (
                <>
                  <button
                    onClick={() => speakBilingualAlert(toast.voiceHi!, toast.voiceEn!, 'hi')}
                    className="inline-flex items-center gap-1 rounded border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-900 hover:bg-stone-100"
                  >
                    <Volume2 className="h-3 w-3 text-[#c2410c]" />
                    HI Audio
                  </button>
                  <button
                    onClick={() => speakBilingualAlert(toast.voiceHi!, toast.voiceEn!, 'en')}
                    className="inline-flex items-center gap-1 rounded border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-900 hover:bg-stone-100"
                  >
                    <Volume2 className="h-3 w-3 text-[#0369a1]" />
                    EN Audio
                  </button>
                </>
              )}
              <button onClick={() => setToast(null)} className="font-mono text-[11px] text-stone-500 hover:text-black">
                [close]
              </button>
            </div>
          </div>
        )}

        {/* Editorial Ledger Metrics Strip */}
        <section className="grid grid-cols-2 divide-y divide-[#e5e0d5] overflow-hidden rounded border border-[#cfc9bc] bg-white shadow-sm sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:grid-cols-6">
          <div className="p-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-500">
              Lowest Wind-Chill
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-[#0369a1]">
              {snapshot.metrics.lowest_wind_chill_c}°C
            </div>
            <div className="text-[11px] text-stone-500">Air {snapshot.metrics.lowest_temp_c}°C · Open-Meteo</div>
          </div>
          <div className="p-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-500">
              Shelter Shortfall
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-red-700">
              {snapshot.metrics.total_shelter_deficit}
            </div>
            <div className="text-[11px] text-stone-500">{snapshot.metrics.critical_shelters} critical shelters</div>
          </div>
          <div className="p-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-500">
              Hub Stock Ready
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-[#c2410c]">
              {snapshot.metrics.total_available_units}
            </div>
            <div className="text-[11px] text-stone-500">{snapshot.hubs.length} Delhi-NCR hubs</div>
          </div>
          <div className="p-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-500">
              In-Transit Leases
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-stone-900">
              {snapshot.metrics.total_in_transit_units}
            </div>
            <div className="text-[11px] text-stone-500">{snapshot.metrics.active_scooter_runs} active riders</div>
          </div>
          <div className="p-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-500">
              Delivered Tonight
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-emerald-700">
              {snapshot.metrics.total_delivered_units}
            </div>
            <div className="text-[11px] text-stone-500">Verified drop-offs</div>
          </div>
          <div className="p-3">
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-stone-500">
              Guards Triggered
            </div>
            <div className="mt-1 font-mono text-xl font-bold text-stone-900">
              {snapshot.metrics.race_conflicts_prevented + snapshot.metrics.cedar_policy_blocks}
            </div>
            <div className="text-[11px] text-stone-500">
              {snapshot.metrics.race_conflicts_prevented} lock · {snapshot.metrics.cedar_policy_blocks} Cedar
            </div>
          </div>
        </section>

        {/* Clean Folder/Editorial Tabs */}
        <nav className="flex flex-wrap gap-6 border-b border-[#cfc9bc] text-xs font-semibold">
          {(
            [
              { id: 'command', label: 'Dispatch Desk' },
              { id: 'agent', label: `Strands Rebalancer${surgeResult ? ' (1)' : ''}` },
              { id: 'cedar', label: 'Cedar Policies' },
              { id: 'aws', label: `AWS SDK Log (${snapshot.telemetry.length})` },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`border-b-2 pb-2.5 transition ${
                  active
                    ? 'border-[#c2410c] text-stone-950'
                    : 'border-transparent text-stone-500 hover:text-stone-800'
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

              {/* Waybill / Dispatch Manifests */}
              <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between border-b border-[#e5e0d5] pb-2.5">
                  <h2 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-700">
                    Active Dispatch Waybills · Step Functions Lease TTL
                  </h2>
                  <span className="font-mono text-[11px] font-semibold text-[#c2410c]">
                    {activeInTransitClaims.length} active
                  </span>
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
                            ? 'border-[#7dd3fc] bg-[#f0f9ff]'
                            : isActive
                            ? 'border-[#dcd6c8] bg-[#faf8f4]'
                            : 'border-[#e5e0d5] bg-stone-50 opacity-70'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-[#c2410c]">{claim.claim_id}</span>
                            <span className="font-bold text-stone-900">{claim.volunteer_name}</span>
                            <span className="text-stone-600">
                              {claim.quantity} × {claim.item_type}
                            </span>
                            <span className="rounded border border-stone-300 bg-white px-1.5 py-0.5 font-mono text-[10px] font-semibold text-stone-700">
                              {claim.status}
                            </span>
                          </div>
                          {isActive && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-stone-700">
                              <Clock className="h-3 w-3 text-[#c2410c]" />
                              TTL {formatLeaseRemaining(claim.lease_expires_at, nowMs)}
                            </span>
                          )}
                        </div>

                        <div className="mt-1.5 text-xs text-stone-600">
                          {claim.hub_name} → <span className="font-semibold text-stone-900">{claim.shelter_name}</span>
                        </div>

                        {claim.rerouted_from_shelter_name && (
                          <div className="mt-1.5 font-mono text-[11px] text-[#0369a1]">
                            Diverted from {claim.rerouted_from_shelter_name} ({claim.reroute_reason})
                          </div>
                        )}

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-[#dcd6c8] pt-2">
                          <span className="font-mono text-[10px] text-stone-500">
                            {claim.saga_execution_id} · {claim.saga_state}
                          </span>
                          {isActive && (
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => void handleConfirmDelivery(claim.claim_id)}
                                disabled={busyAction !== null}
                                className="rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
                              >
                                Mark Delivered
                              </button>
                              <button
                                onClick={() => void handleExpireLease(claim.claim_id)}
                                disabled={busyAction !== null}
                                className="rounded border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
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
              {/* Shelters Ledger */}
              <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between border-b border-[#e5e0d5] pb-2">
                  <h2 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-700">
                    Rain Basera Shelters · Urgency Ledger
                  </h2>
                  <span className="font-mono text-[10px] text-stone-500">select destination</span>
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
                            ? 'border-[#c2410c] bg-[#fff7ed]'
                            : 'border-[#e5e0d5] bg-[#faf8f4] hover:border-stone-400'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-bold text-stone-900">
                                {lang === 'hi' ? sh.name_hi : sh.name}
                              </span>
                              {selected && (
                                <span className="rounded-xs bg-[#c2410c] px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase text-white">
                                  target
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-2.5 font-mono text-[11px] text-stone-600">
                              <span>
                                {sh.weather.temperature_c}°C (chill {sh.weather.wind_chill_c}°C)
                              </span>
                              <span>
                                occ {sh.occupancy}/{sh.capacity}
                              </span>
                              <span className="font-semibold text-red-700">need {sh.deficit}</span>
                              {sh.in_transit_qty > 0 && (
                                <span className="font-semibold text-[#0369a1]">+{sh.in_transit_qty} en-route</span>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1">
                            <span
                              className={`font-mono text-[10px] font-bold ${
                                sh.urgency_level === 'CRITICAL'
                                  ? 'text-red-700'
                                  : sh.urgency_level === 'HIGH'
                                  ? 'text-[#c2410c]'
                                  : 'text-stone-600'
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
                              className="rounded border border-stone-300 bg-white px-2 py-0.5 text-[10px] font-medium text-stone-700 hover:bg-stone-100"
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

              {/* Collection Hubs Ledger */}
              <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
                <div className="border-b border-[#e5e0d5] pb-2">
                  <h2 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-700">
                    Collection Point Inventory
                  </h2>
                  <p className="mt-0.5 text-[11px] text-stone-600">
                    Dispatching as <b className="text-stone-900">{activeVolunteer?.name}</b> (cap{' '}
                    {activeVolunteer?.vehicle_capacity}) →{' '}
                    <b className="text-[#c2410c]">{activeShelter?.name.split(' ')[0]}</b>
                  </p>
                </div>

                <div className="mt-3 max-h-[500px] space-y-2.5 overflow-y-auto pr-1">
                  {snapshot.hubs.map((hub) => (
                    <div key={hub.hub_id} className="rounded border border-[#e5e0d5] bg-[#faf8f4] p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-stone-900">
                          {lang === 'hi' ? hub.name_hi : hub.name}
                        </span>
                        <span className="font-mono text-[10px] font-semibold text-stone-500">{hub.zone}</span>
                      </div>

                      <div className="mt-2 space-y-2">
                        {hub.bundles.map((b) => {
                          const isReserve = b.tier === 'EMERGENCY_RESERVE';
                          const defaultQty = Math.min(20, Math.max(5, b.available_qty));
                          const val = claimQtyMap[b.bundle_id] ?? defaultQty;
                          const pct = Math.round((b.available_qty / Math.max(b.total_qty, 1)) * 100);
                          return (
                            <div key={b.bundle_id} className="rounded border border-[#e5e0d5] bg-white p-2.5">
                              <div className="flex items-center justify-between gap-1 text-xs">
                                <span className="font-semibold text-stone-900">
                                  {lang === 'hi' ? b.label_hi : b.item_type}
                                </span>
                                <div className="flex items-center gap-1.5 font-mono text-[10px] text-stone-500">
                                  <span
                                    className={
                                      isReserve
                                        ? 'rounded-xs bg-stone-200 px-1 py-0.5 font-semibold text-stone-800'
                                        : ''
                                    }
                                  >
                                    {isReserve ? 'CAPTAIN RESERVE' : 'STD'}
                                  </span>
                                  <span>·</span>
                                  <span className="font-semibold text-stone-700">v{b.version}</span>
                                </div>
                              </div>

                              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-xs bg-stone-200">
                                <div
                                  className={`h-full ${isReserve ? 'bg-stone-700' : 'bg-[#c2410c]'}`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>

                              <div className="mt-2 flex items-center justify-between gap-2">
                                <span className="font-mono text-[11px] text-stone-600">
                                  <b className="text-stone-900">{b.available_qty}</b> avail / {b.reserved_qty} leased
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
                                    className="w-12 rounded border border-stone-300 bg-white px-1.5 py-0.5 font-mono text-xs text-stone-900"
                                    aria-label={`Quantity for ${b.item_type}`}
                                  />
                                  <button
                                    onClick={() => void handleClaim(b.bundle_id, defaultQty)}
                                    disabled={busyAction !== null || b.available_qty <= 0}
                                    className="rounded bg-[#141820] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
                                  >
                                    Claim
                                  </button>
                                  {!isReserve && b.available_qty >= 25 && (
                                    <button
                                      onClick={() => void handleSimulateRace(b.bundle_id)}
                                      disabled={busyAction !== null}
                                      className="rounded border border-stone-300 bg-[#faf8f4] px-2 py-1 text-[11px] font-medium text-stone-800 hover:bg-stone-100"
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
