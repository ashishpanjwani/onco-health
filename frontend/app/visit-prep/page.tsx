"use client";

import { useState } from "react";
import { api, ExtractionResult } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, ClipboardList, Copy, Check } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export default function VisitPrepPage() {
  const [docText, setDocText] = useState("");
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const generate = async () => {
    if (!docText.trim()) return;
    setLoading(true);
    setError(null);
    setSummary(null);
    try {
      const extraction = await api.analyze(docText);
      if (extraction.error) {
        const msg = (extraction as { message?: string }).message || extraction.error;
        throw new Error(msg);
      }
      const result = await api.visitPrep(extraction as ExtractionResult);
      setSummary(result.summary);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Visit prep generation failed.");
    } finally {
      setLoading(false);
    }
  };

  const copy = async () => {
    if (!summary) return;
    await navigator.clipboard.writeText(summary);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900 mb-1">Visit Prep</h1>
      <p className="text-slate-500 text-sm mb-6">
        Generate a concise pre-visit oncology summary for the attending physician.
      </p>

      {/* Input */}
      <Card className="mb-6">
        <CardContent className="pt-4 space-y-3">
          <textarea
            value={docText}
            onChange={(e) => setDocText(e.target.value)}
            placeholder="Paste a pathology report or clinical note…"
            className="w-full h-40 text-xs font-mono border border-slate-200 rounded-lg p-3 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-700 bg-slate-50"
          />
          <button
            onClick={generate}
            disabled={loading || !docText.trim()}
            className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold rounded-lg transition-colors"
          >
            {loading ? (
              <><Loader2 className="w-4 h-4 animate-spin" /> Generating…</>
            ) : (
              <><ClipboardList className="w-4 h-4" /> Generate Visit Prep</>
            )}
          </button>
          {error && (
            <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2">{error}</p>
          )}
        </CardContent>
      </Card>

      {/* Loading */}
      {loading && (
        <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-500 text-sm">
          <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
          <p>Extracting data and generating oncologist summary…</p>
        </div>
      )}

      {/* Result */}
      {summary && (
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-semibold text-slate-700 flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-blue-500" />
              Pre-Visit Summary
            </CardTitle>
            <button
              onClick={copy}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-800 border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
            >
              {copied ? (
                <><Check className="w-3.5 h-3.5 text-green-500" /> Copied</>
              ) : (
                <><Copy className="w-3.5 h-3.5" /> Copy</>
              )}
            </button>
          </CardHeader>
          <CardContent>
            <div className="prose prose-sm max-w-none prose-headings:text-slate-800 prose-headings:font-semibold prose-h2:text-base prose-h2:mt-5 prose-h2:mb-2 prose-p:text-slate-600 prose-li:text-slate-600 prose-strong:text-slate-800 prose-table:text-sm">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{summary}</ReactMarkdown>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
