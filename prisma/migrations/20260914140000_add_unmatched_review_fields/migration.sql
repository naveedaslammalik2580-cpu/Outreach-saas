-- AlterTable
ALTER TABLE "UnprocessedInboundEmail" ADD COLUMN     "reviewedById" TEXT;

-- CreateIndex
CREATE INDEX "UnprocessedInboundEmail_reviewedById_idx" ON "UnprocessedInboundEmail"("reviewedById");

-- AddForeignKey
ALTER TABLE "UnprocessedInboundEmail" ADD CONSTRAINT "UnprocessedInboundEmail_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

