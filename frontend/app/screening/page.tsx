import { ScreeningView } from "./ScreeningView";

export default async function ScreeningPage({ searchParams }: { searchParams: Promise<{ trial?: string }> }) {
  const { trial } = await searchParams;
  const id = trial?.trim().toUpperCase();
  return <ScreeningView initialTrial={id && /^NCT\d{8}$/.test(id) ? id : undefined} />;
}
