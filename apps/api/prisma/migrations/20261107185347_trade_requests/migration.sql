-- CreateEnum
CREATE TYPE "TradeStatus" AS ENUM ('PROPOSED', 'PENDING_MANAGER_APPROVAL', 'APPROVED', 'DECLINED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'INVALIDATED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'TRADE_PROPOSED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_ACCEPTED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_DECLINED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_CANCELLED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_EXPIRED';
ALTER TYPE "NotificationType" ADD VALUE 'TRADE_INVALIDATED';

-- CreateTable
CREATE TABLE "trade_requests" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "initiator_membership_id" TEXT NOT NULL,
    "counterparty_membership_id" TEXT NOT NULL,
    "initiator_shift_id" TEXT NOT NULL,
    "counterparty_shift_id" TEXT NOT NULL,
    "initiator_shift_version" INTEGER NOT NULL,
    "counterparty_shift_version" INTEGER NOT NULL,
    "status" "TradeStatus" NOT NULL DEFAULT 'PROPOSED',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "initiator_consented_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "counterparty_consented_at" TIMESTAMPTZ(3),
    "resolved_by_membership_id" TEXT,
    "resolved_at" TIMESTAMPTZ(3),
    "resolution_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "trade_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trade_requests_organization_id_status_idx" ON "trade_requests"("organization_id", "status");

-- CreateIndex
CREATE INDEX "trade_requests_initiator_membership_id_status_idx" ON "trade_requests"("initiator_membership_id", "status");

-- CreateIndex
CREATE INDEX "trade_requests_counterparty_membership_id_status_idx" ON "trade_requests"("counterparty_membership_id", "status");

-- AddForeignKey
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_initiator_membership_id_fkey" FOREIGN KEY ("initiator_membership_id") REFERENCES "memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_counterparty_membership_id_fkey" FOREIGN KEY ("counterparty_membership_id") REFERENCES "memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_initiator_shift_id_fkey" FOREIGN KEY ("initiator_shift_id") REFERENCES "shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_counterparty_shift_id_fkey" FOREIGN KEY ("counterparty_shift_id") REFERENCES "shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_resolved_by_membership_id_fkey" FOREIGN KEY ("resolved_by_membership_id") REFERENCES "memberships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- SQL-only constraints (not expressible in Prisma); future migrations must not drop them.
-- A trade is between two different people and two different shifts.
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_distinct_members" CHECK ("initiator_membership_id" <> "counterparty_membership_id");
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_distinct_shifts" CHECK ("initiator_shift_id" <> "counterparty_shift_id");

-- resolution_reason is a code, never free text.
ALTER TABLE "trade_requests" ADD CONSTRAINT "trade_requests_resolution_reason_valid" CHECK ("resolution_reason" IS NULL OR "resolution_reason" IN ('DECLINED', 'WITHDRAWN', 'REJECTED', 'EXPIRED', 'SHIFT_CHANGED', 'SHIFT_DELETED', 'MEMBER_DEACTIVATED', 'RECHECK_FAILED'));

-- At most one active (PROPOSED / PENDING_MANAGER_APPROVAL) trade per shift and side. The
-- cross-column case (shift X as initiator shift in trade T1 and as counterparty shift in trade
-- T2) is NOT enforceable here; the service prevents it under the shift rows' FOR UPDATE locks.
CREATE UNIQUE INDEX "trade_requests_one_active_initiator_shift" ON "trade_requests" ("initiator_shift_id") WHERE "status" IN ('PROPOSED', 'PENDING_MANAGER_APPROVAL');
CREATE UNIQUE INDEX "trade_requests_one_active_counterparty_shift" ON "trade_requests" ("counterparty_shift_id") WHERE "status" IN ('PROPOSED', 'PENDING_MANAGER_APPROVAL');

-- Serves the expiry sweep: active trades by expiry time.
CREATE INDEX "trade_requests_active_expiry_idx" ON "trade_requests" ("expires_at") WHERE "status" IN ('PROPOSED', 'PENDING_MANAGER_APPROVAL');
