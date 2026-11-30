-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Range" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "display" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "country" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "new_Range" ("createdAt", "display", "enabled", "id", "prefix", "sortOrder") SELECT "createdAt", "display", "enabled", "id", "prefix", "sortOrder" FROM "Range";
DROP TABLE "Range";
ALTER TABLE "new_Range" RENAME TO "Range";
CREATE UNIQUE INDEX "Range_display_key" ON "Range"("display");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
