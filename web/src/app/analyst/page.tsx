"use client";

import { useMutation } from "@tanstack/react-query";
import { Bot, Send, ShieldAlert, Wrench } from "lucide-react";
import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { extractCitationSeq, skyApi } from "@/lib/api";
import { useOpsStore } from "@/lib/store";
import type { AnalystAnswer } from "@/lib/types";

const STARTER_PROMPTS = [
  "Give me a summary of this run and how many alerts fired.",
  "Were there any signal loss or unknown visibility gaps?",
  "What happened with vehicles during this run?",
  "What was the lowest drone battery recorded?",
  "When was a person seen at the gate?",
];

/** Zero-dependency, XSS-safe inline Markdown renderer (bold, code, citations). */
function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[run=[^\]]+\])/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="text-[#f5f5f4] font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={i}
          className="mono text-[12px] px-1 py-0.5 bg-[#121212] border border-[#282828] text-[#ff8b5e]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("[run=") && part.endsWith("]")) {
      const seq = extractCitationSeq(part);
      return (
        <Link
          key={i}
          href={seq !== null ? `/replay?seq=${seq}` : "/incidents"}
          className="mono text-[11px] px-1.5 py-0.5 bg-[#121212] border border-orange-500/35 text-[#f05a1f] hover:border-[#f05a1f]"
        >
          {part}
        </Link>
      );
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function FormattedAnswer({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];

  const flushBullets = (keyPrefix: string) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`${keyPrefix}-ul`} className="list-disc pl-5 space-y-1.5 text-sm text-[#e4e4e7]">
        {bullets.map((b, bi) => (
          <li key={bi} className="leading-relaxed">
            {renderInline(b)}
          </li>
        ))}
      </ul>
    );
    bullets = [];
  };

  lines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      flushBullets(`b-${idx}`);
      return;
    }
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      flushBullets(`h-${idx}`);
      blocks.push(
        <h3 key={`h-${idx}`} className="text-xs mono uppercase tracking-[0.12em] text-[#f05a1f] pt-1">
          {renderInline(headingMatch[2])}
        </h3>
      );
      return;
    }
    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
    if (bulletMatch) {
      bullets.push(bulletMatch[1]);
      return;
    }
    flushBullets(`p-${idx}`);
    blocks.push(
      <p key={`p-${idx}`} className="text-sm text-[#e4e4e7] leading-relaxed">
        {renderInline(trimmed)}
      </p>
    );
  });
  flushBullets("end");
  return <div className="space-y-2">{blocks}</div>;
}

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
    <div className="space-y-4 max-w-[1100px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">Investigator</h1>
      </div>

      {!activeRunId ? (
        <div className="bg-[#161616] border border-dashed border-[#282828] p-12 text-center text-sm text-[#a1a1aa]">
          No active run selected. Launch a patrol from{" "}
          <Link href="/dashboard" className="text-[#f05a1f] hover:underline">
            Dashboard
          </Link>{" "}
          first.
        </div>
      ) : (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(input);
            }}
            className="bg-[#161616] border border-[#282828] p-4 space-y-3"
          >
            <div className="flex gap-2">
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={500}
                placeholder="Ask about events, tracks, gaps, vehicles, or battery…"
                className="flex-1 h-10 bg-[#121212] border border-[#282828] px-3.5 text-sm text-[#f5f5f4] focus:outline-none focus:border-[#f05a1f]"
              />
              <button
                type="submit"
                disabled={!input.trim() || askMutation.isPending}
                className="h-10 px-4 bg-[#f05a1f] text-[#111111] mono text-[11px] uppercase tracking-[0.12em] font-medium flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                {askMutation.isPending ? "Querying…" : "Ask"}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => submit(prompt)}
                  className="text-xs px-2.5 py-1 bg-[#1f1f1f] border border-[#282828] text-[#d4d4d8] hover:border-orange-500/45 transition-colors"
                >
                  {prompt}
                </button>
              ))}
            </div>
            {askMutation.isError && (
              <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/35 px-3 py-2">
                {askMutation.error.message}
              </div>
            )}
          </form>

          <div className="space-y-3">
            {askMutation.isPending && (
              <div className="bg-[#161616] border border-orange-500/30 p-4 text-xs mono text-[#ff8b5e] animate-pulse">
                Searching records &amp; checking evidence…
              </div>
            )}
            {history.length === 0 && !askMutation.isPending ? (
              <div className="bg-[#161616] border border-dashed border-[#282828] p-10 text-center text-xs text-[#a1a1aa]">
                <Bot className="h-6 w-6 mx-auto mb-2 text-[#f05a1f]" />
                Select a prompt above or ask a question about the active run.
              </div>
            ) : (
              history.map((item, idx) => (
                <div
                  key={`${item.question}-${idx}`}
                  className="bg-[#161616] border border-[#282828] p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-semibold text-[#f5f5f4]">{item.question}</div>
                    <div className="flex items-center gap-1.5 mono text-[11px]">
                      <span
                        className={`px-2 py-0.5 border uppercase ${
                          item.status === "supported"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        }`}
                      >
                        {item.status === "supported" ? "supported" : "insufficient evidence"}
                      </span>
                      <span className="px-2 py-0.5 border border-[#282828] text-[#b4b4bc]">
                        {item.coverage_pct}% vis
                      </span>
                    </div>
                  </div>

                  <div className="flex items-start gap-2">
                    {item.status === "insufficient_evidence" && (
                      <ShieldAlert className="h-4 w-4 text-amber-300 shrink-0 mt-1" />
                    )}
                    <div className="flex-1 min-w-0">
                      <FormattedAnswer text={item.answer} />
                    </div>
                  </div>

                  {item.citations.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] mono uppercase text-[#a1a1aa]">Verified Incident Citations</div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.citations.map((cite) => {
                          const targetSeq = extractCitationSeq(cite);
                          return (
                            <Link
                              key={cite}
                              href={targetSeq !== null ? `/replay?seq=${targetSeq}` : "/incidents"}
                              className="mono text-[11px] px-2 py-1 bg-[#121212] border border-orange-500/30 text-[#f05a1f] hover:border-[#f05a1f]"
                            >
                              {cite}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {item.agent_steps && item.agent_steps.length > 0 && (
                    <div className="bg-[#121212] border border-[#282828] p-3 space-y-1">
                      <div className="text-[11px] mono uppercase tracking-wider text-[#a1a1aa]">
                        Tool Trace ({item.agent_steps.length})
                      </div>
                      {item.agent_steps.map((s, si) => (
                        <div key={si} className="mono text-[11px] text-[#d4d4d8] flex flex-wrap gap-2">
                          <span className="text-[#f05a1f]">#{si + 1} {s.tool}</span>
                          <span className="text-[#a1a1aa]">{JSON.stringify(s.args)}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {item.follow_ups && item.follow_ups.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {item.follow_ups.map((fq) => (
                        <button
                          key={fq}
                          type="button"
                          onClick={() => submit(fq)}
                          className="text-xs px-2.5 py-1 bg-[#1f1f1f] border border-[#282828] text-[#d4d4d8] hover:border-[#f05a1f] transition-colors"
                        >
                          {fq}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="pt-2 border-t border-[#282828] flex flex-wrap items-center gap-2 text-[11px] mono text-[#a1a1aa]">
                    <Wrench className="h-3 w-3" />
                    {item.tools_used.map((t) => (
                      <span key={t} className="px-1.5 py-0.5 bg-[#121212] border border-[#282828]">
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
