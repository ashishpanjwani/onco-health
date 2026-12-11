import { redirect } from "next/navigation";

// Paste-a-document visit prep now lives in Quick Analysis (Visit Prep tab).
export default function VisitPrepPage() {
  redirect("/analyze?view=visit-prep");
}
