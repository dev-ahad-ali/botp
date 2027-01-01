-- CreateTable
CREATE TABLE "GroupSetting" (
    "groupId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "GroupSetting_pkey" PRIMARY KEY ("groupId","key")
);
