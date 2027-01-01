import CheckoutClientPage from "./checkout-client-page";

export default async function CheckoutPage({
  params,
}: {
  params: Promise<{ planId: string }>;
}) {
  const { planId } = await params;
  return <CheckoutClientPage planId={planId} />;
}
