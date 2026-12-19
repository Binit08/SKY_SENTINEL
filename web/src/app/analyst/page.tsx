"use client";

import { useMutation } from "@tanstack/react-query";
import { Bot, Send, ShieldAlert, Wrench } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { extractCitationSeq, skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";
import type { AnalystAnswer } from "@/lib/types";

const STARTER_PROMPTS = [
  "Give me a summary of this run and how many alerts fired.",
  "Were there any signal loss or unknown visibility gaps?",
  "What happened with vehicles during this run?",
  "What was the lowest drone battery recorded?",
  "Who was the person at the gate?",
];

export default function AnalystPage() {
  const { activeRunId } = useOpsStore();
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<AnalystAnswer[]>([]);

  const askMutation = useMutation({
    mutationFn: (q: string) => skyApi.askQuestion(activeRunId!, q),
    onSuccess: (ans) => {
      setHistory((prev) => [ans, ...prev]);
      setInput("");
    },
  });

  const submit = (q: string) => {
    const trimmed = q.trim();
    if (!trimmed || !activeRunId || askMutation.isPending) return;
    askMutation.mutate(trimmed);
  };

  return (
    <div className="space-y-5 max-w-[1100px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">AI Investigator</h1>
          <p className="text-sm text-[#a1a1aa] mt-1">
            Natural-language Q&amp;A strictly grounded in parameterized SQL tools. Claims are backed by frame citations or refused with{" "}
            <span className="mono text-amber-300">insufficient_evidence</span>.
          </p>
        </div>
        {activeRunId && (
          <span className="mono text-[11px] px-2.5 py-1 rounded-md bg-[#161616] border border-[#282828] text-[#a1a1aa]">
            RUN: {activeRunId}
          </span>
        )}
      </div>

      {!activeRunId ? (
        <div className="rounded-xl bg-[#161616] border border-dashed border-[#282828] p-12 text-center text-sm text-[#a1a1aa]">
          No active run selected. Launch a patrol from{" "}
          <Link href="/dashboard" className="text-[#f05a1f] hover:underline">
            Command Center
          </Link>{" "}
          before querying the investigator.
        </div>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(input);
            }}
            className="rounded-xl bg-[#161616] border border-[#282828] p-4 space-y-3"
          >
            <div className="flex gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={500}
                placeholder="Ask about events, tracks, gaps, vehicles, battery, or coverage…"
                className="flex-1 h-10 rounded-lg bg-[#121212] border border-[#282828] px-3.5 text-sm text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
              />
              <button
                type="submit"
                disabled={!input.trim() || askMutation.isPending}
                className="h-10 px-4 rounded-lg bg-[#f05a1f] text-[#111111] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {askMutation.isPending ? "Querying…" : "Investigate"}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => submit(prompt)}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-[#1f1f1f] border border-[#282828] text-[#d4d4d8] hover:border-orange-500/45 transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
            {askMutation.isError && (
              <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 rounded-md px-3 py-2">
                {askMutation.error.message}
              </div>
            )}
          </form>

          <div className="space-y-3">
            {history.length === 0 ? (
              <div className="rounded-xl bg-[#161616] border border-dashed border-[#282828] p-10 text-center text-xs text-[#a1a1aa]">
                <Bot className="h-6 w-6 mx-auto mb-2 text-[#f05a1f]" />
                Select a starter prompt above or ask a question about the recorded run.
              </div>
            ) : (
              history.map((item, idx) => (
                <div
                  key={`${item.question}-${idx}`}
                  className="rounded-xl bg-[#161616] border border-[#282828] p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-[#f5f5f4]">{item.question}</div>
                    <div className="flex items-center gap-1.5 mono text-[10px]">
                      <span
                        className={`px-2 py-0.5 rounded border uppercase ${
                          item.status === "supported"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        }`}
                      >
                        {item.status}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded border ${
                          item.mode === "gemini_agent"
                            ? "border-orange-500/45 bg-orange-500/15 text-[#ffb08f]"
                            : "border-[#282828] text-[#a1a1aa]"
                        }`}
                      >
                        {item.mode === "gemini_agent"
                          ? `GEMINI AGENT · ${item.model ?? "flash"}`
                          : item.mode}
                      </span>
                      {item.tokens && (
                        <span className="px-2 py-0.5 rounded border border-[#282828] text-[#a1a1aa]">
                          {item.tokens.input + item.tokens.output} tok
                        </span>
                      )}
                      <span className="px-2 py-0.5 rounded border border-[#282828] text-[#a1a1aa]">
                        cov {item.coverage_pct}%
                      </span>
                    </div>
                  </div>

                  <p className="text-sm text-[#d4d4d8] leading-relaxed whitespace-pre-line flex items-start gap-2">
                    {item.status === "insufficient_evidence" && (
                      <ShieldAlert className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
                    )}
                    <span>{item.answer}</span>
                  </p>

                  {item.citations.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[10px] mono uppercase text-[#a1a1aa]">Verified Citations (click to jump to Replay)</div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.citations.map((cite) => {
                          const targetSeq = extractCitationSeq(cite);
                          return (
                            <Link
                              key={cite}
                              href={targetSeq !== null ? `/replay?seq=${targetSeq}` : "/incidents"}
                              className="mono text-[10px] px-2 py-1 rounded bg-[#121212] border border-orange-500/30 text-[#f05a1f] hover:border-[#f05a1f]"
                            >
                              {cite}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {item.agent_steps && item.agent_steps.length > 0 && (
                    <div className="rounded-lg bg-[#121212] border border-orange-500/25 p-3 space-y-1.5">
                      <div className="text-[10px] mono uppercase tracking-wider text-[#f05a1f]">
                        Live Agent Tool-Call Trace ({item.agent_steps.length} step{item.agent_steps.length === 1 ? "" : "s"})
                      </div>
                      {item.agent_steps.map((s, si) => (
                        <div key={si} className="mono text-[11px] text-[#d4d4d8] flex flex-wrap gap-2">
                          <span className="text-[#e5e5e5]">#{si + 1} {s.tool}</span>
                          <span className="text-[#a1a1aa]">{JSON.stringify(s.args)}</span>
                          <span className="text-[#71717a]">→ {s.summary}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {item.follow_ups && item.follow_ups.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] mono uppercase text-[#71717a]">Suggested Follow-ups</div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.follow_ups.map((fq) => (
                          <button
                            key={fq}
                            type="button"
                            onClick={() => submit(fq)}
                            className="text-[11px] px-2.5 py-1 rounded-full bg-[#1f1f1f] border border-[#282828] text-[#d4d4d8] hover:border-[#f05a1f] transition-colors"
                          >
                            {fq}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t border-[#282828] flex flex-wrap items-center gap-2 text-[10px] mono text-[#71717a]">
                    <Wrench className="h-3 w-3" />
                    <span>Tools:</span>
                    {item.tools_used.map((t) => (
                      <span key={t} className="px-1.5 py-0.5 rounded bg-[#121212] border border-[#282828] text-[#a1a1aa]">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}
