import Link from "next/link";
import { Card, CardContent } from "@/components/ui/card";
import {
  FileSearch,
  FlaskConical,
  ClipboardList,
  BarChart3,
  ArrowRight,
  Dna,
  ShieldCheck,
  Zap,
} from "lucide-react";

const FEATURES = [
  {
    href: "/analyze",
    icon: FileSearch,
    color: "bg-blue-50 text-blue-600",
    title: "Document Analysis",
    description:
      "Paste any pathology report or clinical note. The extraction agent returns structured diagnosis, TNM staging, biomarkers, and treatment history — with per-field confidence scores.",
    cta: "Analyze a document",
  },
  {
    href: "/trials",
    icon: FlaskConical,
    color: "bg-violet-50 text-violet-600",
    title: "Clinical Trial Matching",
    description:
      "Patient profile is matched against 20 synthetic trials using AI semantic reasoning. Returns top 5 with eligibility verdict, criteria met/unmet, and match rationale.",
    cta: "Match trials",
  },
  {
    href: "/visit-prep",
    icon: ClipboardList,
    color: "bg-emerald-50 text-emerald-600",
    title: "Visit Prep",
    description:
      "Generate a structured pre-visit oncologist summary: disease status, molecular profile table, treatment summary, key discussion points, and pre-visit checklist.",
    cta: "Generate summary",
  },
  {
    href: "/evaluation",
    icon: BarChart3,
    color: "bg-orange-50 text-orange-600",
    title: "Evaluation Dashboard",
    description:
      "Run the extraction agent against 5 annotated ground-truth cases. Measure field-level accuracy, biomarker recall, F1 score, and completeness — with LLM-as-judge scoring.",
    cta: "Run evaluation",
  },
];

const HOW_IT_WORKS = [
  {
    icon: FileSearch,
    step: "01",
    title: "Ingest",
    body: "Unstructured clinical text — pathology reports, progress notes, genomic panels — is fed to the extraction agent.",
  },
  {
    icon: Dna,
    step: "02",
    title: "Extract",
    body: "An AI extraction agent parses structured oncology data: diagnosis, TNM staging, biomarkers, treatment history, ECOG status.",
  },
  {
    icon: FlaskConical,
    step: "03",
    title: "Match & Summarise",
    body: "The structured profile is used for trial matching and visit prep generation — downstream agents that build on the extraction.",
  },
  {
    icon: ShieldCheck,
    step: "04",
    title: "Evaluate",
    body: "Every extraction is scored against ground truth. Field-level accuracy, recall, F1, and failure modes are tracked continuously.",
  },
];

export default function DashboardPage() {
  return (
    <div className="p-6 max-w-5xl mx-auto">
      {/* Hero */}
      <div className="mb-8">
        <div className="inline-flex items-center gap-2 px-3 py-1 bg-blue-50 text-blue-700 rounded-full text-xs font-semibold mb-3">
          <Zap className="w-3.5 h-3.5" /> AI-Native Oncology Platform
        </div>
        <h1 className="text-3xl font-bold text-slate-900 mb-2">OncoAgent</h1>
        <p className="text-slate-500 text-base max-w-2xl leading-relaxed">
          An agentic AI layer for oncology records. Paste any clinical document — pathology
          report, genomic panel, progress note — and get structured extraction, trial matching,
          visit prep, and reliability evaluation in seconds.
        </p>
      </div>

      {/* Feature cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-10">
        {FEATURES.map(({ href, icon: Icon, color, title, description, cta }) => (
          <Link key={href} href={href}>
            <Card className="h-full hover:border-blue-300 hover:shadow-md transition-all cursor-pointer group">
              <CardContent className="pt-5 pb-5">
                <div className={`inline-flex p-2.5 rounded-lg ${color} mb-3`}>
                  <Icon className="w-5 h-5" />
                </div>
                <h2 className="text-base font-semibold text-slate-800 mb-1">{title}</h2>
                <p className="text-sm text-slate-500 leading-relaxed mb-4">{description}</p>
                <span className="inline-flex items-center gap-1 text-sm font-semibold text-blue-600 group-hover:gap-2 transition-all">
                  {cta} <ArrowRight className="w-4 h-4" />
                </span>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>

      {/* How it works */}
      <div className="border-t border-slate-100 pt-8">
        <h2 className="text-sm font-semibold text-slate-400 uppercase tracking-widest mb-5">
          How It Works
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {HOW_IT_WORKS.map(({ icon: Icon, step, title, body }) => (
            <div key={step} className="space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-slate-300">{step}</span>
                <Icon className="w-4 h-4 text-slate-400" />
              </div>
              <p className="text-sm font-semibold text-slate-700">{title}</p>
              <p className="text-xs text-slate-500 leading-relaxed">{body}</p>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}
