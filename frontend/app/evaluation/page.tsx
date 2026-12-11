"use client";

import { FileSearch, FlaskConical } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/PageHeader";
import { TrialBenchmark } from "./TrialBenchmark";
import { ExtractionEvaluation } from "./ExtractionEvaluation";

export default function EvaluationPage() {
  return (
    <div className="p-6 max-w-5xl mx-auto">
      <PageHeader
        title="Evaluation"
        description="How well OncoAgent works, measured: trial matching against expert judgments from a public benchmark, and document extraction against hand-checked documents."
      />
      <Tabs defaultValue="trials">
        <TabsList className="mb-4">
          <TabsTrigger value="trials" className="flex items-center gap-1.5"><FlaskConical className="w-3.5 h-3.5" /> Trial matching</TabsTrigger>
          <TabsTrigger value="extraction" className="flex items-center gap-1.5"><FileSearch className="w-3.5 h-3.5" /> Document extraction</TabsTrigger>
        </TabsList>
        <TabsContent value="trials"><TrialBenchmark /></TabsContent>
        <TabsContent value="extraction"><ExtractionEvaluation /></TabsContent>
      </Tabs>
    </div>
  );
}
