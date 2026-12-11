import { QuickAnalysis, QuickView } from "./QuickAnalysis";

const VIEWS: QuickView[] = ["data", "trials", "visit-prep"];

export default async function AnalyzePage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view } = await searchParams;
  return <QuickAnalysis initialView={VIEWS.includes(view as QuickView) ? (view as QuickView) : "data"} />;
}
