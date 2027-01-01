ALTER TABLE "Subscription"
  RENAME COLUMN "providerCustomerId" TO "providerCustomerReference";

UPDATE "Subscription" SET "providerCustomerReference" = NULL;
ALTER TABLE "Subscription"
  ALTER COLUMN "providerCustomerReference" TYPE VARCHAR(500);

ALTER TABLE "Subscription"
  ADD COLUMN "autoRenew" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "paymentProvider" VARCHAR(40),
  ADD COLUMN "providerAuthorizationReference" VARCHAR(500),
  ADD COLUMN "nextRenewalDate" TIMESTAMPTZ(3),
  ADD COLUMN "renewalStatus" VARCHAR(40),
  ADD COLUMN "lastRenewalAttemptAt" TIMESTAMPTZ(3),
  ADD COLUMN "lastRenewalStatus" VARCHAR(40);

CREATE INDEX "Subscription_autoRenew_renewalStatus_nextRenewalDate_idx"
  ON "Subscription"("autoRenew", "renewalStatus", "nextRenewalDate");

ALTER TABLE "Payment" ADD COLUMN "providerPaymentId" VARCHAR(180);

CREATE UNIQUE INDEX "Payment_provider_providerPaymentId_key"
  ON "Payment"("provider", "providerPaymentId");
