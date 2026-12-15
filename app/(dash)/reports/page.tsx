import type { Metadata } from "next";
import { ReportsBody } from "./reports-body";

export const metadata: Metadata = {
  title: "Reports | Metrispot",
};

/**
 * Reports module — pick a report type, apply filters (date range, platform,
 * account, website, metrics), choose PDF, CSV or XLSX, then generate. Large
 * reports run in the background; the page polls until they complete. Every
 * report is stored under the workspace, previewed from its persisted document
 * and downloaded through the guarded backend route rather than a public file.
 */
export default function ReportsPage() {
  return (
    <div className="bg-gray-50 dark:bg-transparent">
      <div className="container mx-auto px-4 py-8 w-full">
        <ReportsBody />
      </div>
    </div>
  );
}
