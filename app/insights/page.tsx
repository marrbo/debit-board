import { Suspense } from "react";
import InsightsClient from "@/app/insights/InsightsClient";
import LoadingSkeleton from "@/components/LoadingSkeleton";

export default function InsightsPage() {
  return (
    <Suspense
      fallback={
        <div className="w-full p-8">
          <LoadingSkeleton />
        </div>
      }
    >
      <InsightsClient />
    </Suspense>
  );
}
