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
      <div className="flex flex-wrap items-center justify-between gap-4 rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
        <div>
          <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#0369a1]">
            AWS Strands Agents SDK · Mid-Route Dispatch Rebalancer
          </div>
          <h2 className="mt-0.5 text-base font-bold text-stone-900">
            Cold-Wave Shelter Surge &amp; Active Rider Diversion
          </h2>
          <p className="mt-1 max-w-2xl text-xs text-stone-600">
            Ranks shelter wind-chill shortfall across Delhi-NCR, inspects active scooter leases headed to
            lower-priority shelters, verifies authorization against <code className="font-mono text-stone-900">kambalops.cedar</code>,
            updates the DynamoDB claim transactionally, and synthesizes a bilingual Polly SSML rider prompt.
          </p>
        </div>
        <button
          onClick={onTriggerSurge}
          disabled={loading}
          className="rounded bg-[#0369a1] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#075985] disabled:opacity-50"
        >
          {loading ? 'Running Strands tools...' : 'Simulate 2.8°C Surge (ISBT Kashmere Gate)'}
        </button>
      </div>

      {!surgeResult ? (
        <div className="rounded border border-[#cfc9bc] bg-white p-8 text-center shadow-sm">
          <p className="text-sm font-semibold text-stone-800">No cold-wave surge triggered in this session.</p>
          <p className="mt-1 text-xs text-stone-500">
            Run a shelter surge above (or click &ldquo;Surge test&rdquo; on any shelter row) to view tool execution.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e0d5] pb-3 font-mono text-[11px]">
                <span className="text-stone-600">runtime: {surgeResult.agent_runtime}</span>
                <span className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                  {surgeResult.action_taken}
                </span>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-stone-800">{surgeResult.reasoning_summary}</p>

              {surgeResult.affected_claim && (
                <div className="mt-4 rounded border border-[#d6d0c4] bg-[#faf8f4] p-3">
                  <div className="font-mono text-[11px] font-bold text-[#c2410c]">
                    Diverted Waybill · {surgeResult.affected_claim.claim_id}
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                    <div>
                      <div className="text-[11px] text-stone-500">Rider / Load</div>
                      <div className="font-bold text-stone-900">{surgeResult.affected_claim.volunteer_name}</div>
                      <div className="text-stone-600">
                        {surgeResult.affected_claim.quantity} × {surgeResult.affected_claim.item_type}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-stone-500">Previous Shelter</div>
                      <div className="text-stone-500 line-through">
                        {surgeResult.affected_claim.rerouted_from_shelter_name || 'N/A'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-stone-500">Updated Shelter</div>
                      <div className="font-bold text-[#0369a1]">{surgeResult.affected_claim.shelter_name}</div>
                      <div className="font-mono text-[11px] text-red-700">
                        {surgeResult.shelter.weather.temperature_c}°C · score {surgeResult.shelter.urgency_score}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-4 space-y-2">
                <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Strands @tool Invocation Log
                </div>
                {surgeResult.reasoning_steps.map((step) => (
                  <div key={step.step_no} className="rounded border border-[#e5e0d5] bg-[#faf8f4] p-3">
                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="font-semibold text-stone-900">
                        {step.step_no}. {step.tool_name}()
                      </span>
                      <span className="text-[11px] text-stone-500">{step.latency_ms} ms</span>
                    </div>
                    <pre className="mt-2 overflow-x-auto rounded bg-[#141820] p-2.5 font-mono text-[11px] text-slate-200">
                      {JSON.stringify(step.tool_output, null, 2)}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-4 lg:col-span-5">
            <div className="rounded border border-[#cfc9bc] bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between border-b border-[#e5e0d5] pb-2.5">
                <span className="text-xs font-bold text-stone-900">Rider Audio Dispatch (Amazon Polly)</span>
                <span className="font-mono text-[11px] text-stone-500">{surgeResult.voice_alert.voice_id}</span>
              </div>

              <div className="mt-3 space-y-3">
                <div className="rounded border border-[#e5e0d5] bg-[#faf8f4] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-stone-600">Hindi (hi-IN)</span>
                    <button
                      onClick={() =>
                        speakBilingualAlert(
                          surgeResult.voice_alert.text_hi,
                          surgeResult.voice_alert.text_en,
                          'hi',
                          surgeResult.voice_alert.audio_base64
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-900 hover:bg-stone-100"
                    >
                      <Volume2 className="h-3.5 w-3.5 text-[#c2410c]" />
                      Play Hindi
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-stone-800">{surgeResult.voice_alert.text_hi}</p>
                </div>

                <div className="rounded border border-[#e5e0d5] bg-[#faf8f4] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-stone-600">English (en-IN)</span>
                    <button
                      onClick={() =>
                        speakBilingualAlert(
                          surgeResult.voice_alert.text_hi,
                          surgeResult.voice_alert.text_en,
                          'en',
                          surgeResult.voice_alert.audio_base64
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded border border-stone-300 bg-white px-2.5 py-1 text-xs font-semibold text-stone-900 hover:bg-stone-100"
                    >
                      <Volume2 className="h-3.5 w-3.5 text-[#0369a1]" />
                      Play English
                    </button>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-stone-700">{surgeResult.voice_alert.text_en}</p>
                </div>

                <div>
                  <div className="font-mono text-[11px] font-semibold text-stone-500">SSML Output</div>
                  <pre className="mt-1 overflow-x-auto rounded bg-[#141820] p-2.5 font-mono text-[11px] text-slate-200">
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
