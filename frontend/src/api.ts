import type {
  CedarDecisionTrace,
  ColdWaveSurgeResponse,
  DashboardSnapshot,
  RaceSimulationResponse,
} from './types';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(
      typeof body?.detail === 'string'
        ? body.detail
        : body?.detail?.message || `HTTP ${res.status}`
    ) as Error & { status?: number; payload?: unknown };
    err.status = res.status;
    err.payload = body?.detail;
    throw err;
  }
  return body as T;
}

export const api = {
  getSnapshot: () => request<DashboardSnapshot>('/api/snapshot'),

  createClaim: (payload: {
    volunteer_id: string;
    bundle_id: string;
    shelter_id: string;
    quantity: number;
    lease_seconds?: number;
  }) =>
    request<{
      claim: DashboardSnapshot['claims'][number];
      cedar: CedarDecisionTrace;
      new_bundle_version: number;
      remaining_available_qty: number;
      voice_alert_hi: string;
      voice_alert_en: string;
    }>('/api/claims', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  confirmDelivery: (claimId: string, volunteerId: string) =>
    request<{ claim: DashboardSnapshot['claims'][number]; cedar: CedarDecisionTrace }>(
      `/api/claims/${encodeURIComponent(claimId)}/deliver?volunteer_id=${encodeURIComponent(volunteerId)}`,
      { method: 'POST' }
    ),

  expireLease: (claimId: string) =>
    request<{ claim: DashboardSnapshot['claims'][number]; restored_qty: number }>(
      `/api/claims/${encodeURIComponent(claimId)}/expire-lease`,
      { method: 'POST' }
    ),

  simulateRaceCondition: (payload: {
    bundle_id: string;
    shelter_id: string;
    contenders?: number;
    requested_qty?: number;
  }) =>
    request<RaceSimulationResponse>('/api/simulate/race-condition', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  simulateColdWaveSurge: (payload: {
    shelter_id: string;
    drop_temp_c?: number;
    extra_people?: number;
    extra_blankets_needed?: number;
  }) =>
    request<ColdWaveSurgeResponse>('/api/simulate/cold-wave-surge', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCedarPolicy: () => request<{ policy_source: string }>('/api/cedar/policy'),

  evaluateCedar: (payload: {
    volunteer_id: string;
    action: 'claimBundle' | 'confirmDelivery' | 'rerouteDispatch';
    bundle_id: string;
    requested_qty: number;
    active_claims_override?: number | null;
  }) =>
    request<CedarDecisionTrace>('/api/cedar/evaluate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  resetDemo: () => request<{ status: string; message: string }>('/api/demo/reset', { method: 'POST' }),
};

/** Plays Amazon Polly base64 MP3 if available, otherwise crisp browser bilingual Hindi/English speech synthesis. */
export function speakBilingualAlert(textHi: string, textEn: string, lang: 'hi' | 'en', audioBase64?: string | null) {
  if (audioBase64) {
    try {
      const audio = new Audio(`data:audio/mp3;base64,${audioBase64}`);
      void audio.play();
      return;
    } catch {
      // fall through to Web Speech API
    }
  }
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(lang === 'hi' ? textHi : textEn);
  utter.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
  utter.rate = 0.98;
  window.speechSynthesis.speak(utter);
}
