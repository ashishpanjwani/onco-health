import type { PatientSource } from "@/lib/api";

/** Where a patient record came from. Same badge on every page. */
export function SourceBadge({ source }: { source?: PatientSource | null }) {
  if (source === "fhir") return <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium" title="Imported from the hospital EHR (FHIR)">EHR</span>;
  if (source === "pdf") return <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 font-medium" title="From an uploaded PDF">PDF</span>;
  return <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-medium" title="From a pasted document">Pasted</span>;
}
