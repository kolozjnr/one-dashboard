import type { Metadata } from "next";
import BillingClientPage from "./billing-client-page";

export const metadata: Metadata = {
  title: "Billing | Metrispot",
};

export default function BillingPage() {
  return <BillingClientPage />;
}
