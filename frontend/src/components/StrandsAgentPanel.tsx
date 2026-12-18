import React from 'react';
import { Volume2 } from 'lucide-react';
import type { ColdWaveSurgeResponse } from '../types';
import { speakBilingualAlert } from '../api';

interface Props {
  surgeResult: ColdWaveSurgeResponse | null;
  onTriggerSurge: () => void;
  loading: boolean;
}

export const StrandsAgentPanel: React.FC<Props> = ({ surgeResult, onTriggerSurge, loading }) => {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-800 bg-[#111722] p-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-wide text-slate-400">
            strands-agents · Mid-Route Dispatch Rebalancer
          </div>
          <h2 className="mt-0.5 text-base font-bold text-slate-100">
            Cold-Wave Shelter Surge &amp; Rider Reroute
          </h2>
          <p className="mt-1 max-w-2xl text-xs text-slate-400">
            Evaluates shelter wind-chill shortfall across Delhi-NCR, checks active scooter leases headed to
            lower-priority shelters, validates authorization against <code className="text-slate-200">kambalops.cedar</code>,
            updates the DynamoDB claim transactionally, and prepares a bilingual Polly SSML rider prompt.
          </p>
        </div>
        <button
          onClick={onTriggerSurge}
          disabled={loading}
          className="rounded-md bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
        >
          {loading ? 'Running agent...' : 'Simulate 2.8°C Surge (ISBT Kashmere Gate)'}
        </button>
      </div>

      {!surgeResult ? (
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-8 text-center">
          <p className="text-sm font-medium text-slate-300">No surge event triggered in this session.</p>
          <p className="mt-1 text-xs text-slate-500">
            Trigger a shelter temperature drop above (or from any shelter row on the Dispatch Board) to inspect tool
            calls.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3 font-mono text-[11px]">
                <span className="text-slate-400">runtime: {surgeResult.agent_runtime}</span>
                <span className="rounded bg-emerald-950 px-2 py-0.5 text-emerald-300">
                  {surgeResult.action_taken}
                </span>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-slate-200">{surgeResult.reasoning_summary}</p>

              {surgeResult.affected_claim && (
                <div className="mt-4 rounded border border-slate-700 bg-[#0c1118] p-3">
                  <div className="font-mono text-[11px] font-semibold text-amber-300">
                    Updated Claim {surgeResult.affected_claim.claim_id}
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                    <div>
                      <div className="text-[11px] text-slate-500">Rider / Load</div>
                      <div className="font-medium text-slate-100">{surgeResult.affected_claim.volunteer_name}</div>
                      <div className="text-slate-400">
                        {surgeResult.affected_claim.quantity} × {surgeResult.affected_claim.item_type}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">Original Shelter</div>
                      <div className="text-slate-400 line-through">
                        {surgeResult.affected_claim.rerouted_from_shelter_name || 'N/A'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500">New Destination</div>
                      <div className="font-semibold text-sky-300">{surgeResult.affected_claim.shelter_name}</div>
                      <div className="font-mono text-[11px] text-red-300">
                        {surgeResult.shelter.weather.temperature_c}°C · score {surgeResult.shelter.urgency_score}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-2">
                <div className="font-mono text-[11px] uppercase text-slate-400">Tool Call Trace</div>
                {surgeResult.reasoning_steps.map((step) => (
                  <div key={step.step_no} className="rounded border border-slate-800 bg-[#0c1118] p-3">
                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="text-sky-300">
                        {step.step_no}. {step.tool_name}()
                      </span>
                      <span className="text-[11px] text-slate-500">{step.latency_ms} ms</span>
                    </div>
                    <pre className="mt-2 overflow-x-auto font-mono text-[11px] text-slate-300">
                      {JSON.stringify(step.tool_output, null, 2)}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-4 lg:col-span-5">
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
                <span className="text-xs font-semibold text-slate-200">Rider Audio Dispatch (Polly SSML)</span>
                <span className="font-mono text-[11px] text-slate-400">{surgeResult.voice_alert.voice_id}</span>
              </div>

              <div className="mt-3 space-y-3">
                <div className="rounded border border-slate-800 bg-[#0c1118] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-400">hi-IN</span>
                    <button
                      onClick={() =>
                        speakBilingualAlert(
                          surgeResult.voice_alert.text_hi,
                          surgeResult.voice_alert.text_en,
                          'hi',
                          surgeResult.voice_alert.audio_base64
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      Play Hindi
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-200">{surgeResult.voice_alert.text_hi}</p>
                </div>

                <div className="rounded border border-slate-800 bg-[#0c1118] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-400">en-IN</span>
                    <button
                      onClick={() =>
                        speakBilingualAlert(
                          surgeResult.voice_alert.text_hi,
                          surgeResult.voice_alert.text_en,
                          'en',
                          surgeResult.voice_alert.audio_base64
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700"
                    >
                      <Volume2 className="h-3.5 w-3.5" />
                      Play English
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-slate-300">{surgeResult.voice_alert.text_en}</p>
                </div>

                <div>
                  <div className="font-mono text-[11px] text-slate-500">SSML</div>
                  <pre className="mt-1 overflow-x-auto rounded border border-slate-800 bg-[#0c1118] p-2.5 font-mono text-[11px] text-slate-300">
                    {surgeResult.voice_alert.ssml_hi}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
