"use client";

import { use } from "react";

import PrintPage from "@/components/visualisation/dashboard/print-page";

// What a PNG or PDF of a dashboard is a picture of (T4.9.2). The worker's browser
// opens it without being signed in, and answers what it asks of the API itself
// (cx-api modules/dashboards/render.py). In any other browser the API answers, or
// refuses, as it does for every page.
export default function VisualisationPrintPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return <PrintPage id={Number(id)} />;
}
