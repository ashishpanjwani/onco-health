import { redirect } from "next/navigation";

// Paste-a-document trial matching now lives in Quick Analysis (Matching Trials tab).
export default function TrialsPage() {
  redirect("/analyze?view=trials");
}
