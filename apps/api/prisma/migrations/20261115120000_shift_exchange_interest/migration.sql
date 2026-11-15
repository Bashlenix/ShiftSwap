-- AlterTable
ALTER TABLE "shifts" ADD COLUMN     "exchange_open_by_membership_id" TEXT;

-- AddForeignKey
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_exchange_open_by_membership_id_fkey" FOREIGN KEY ("exchange_open_by_membership_id") REFERENCES "memberships"("id") ON DELETE SET NULL ON UPDATE CASCADE;
