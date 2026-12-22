CREATE TABLE "AiBudget" (
    "id" INTEGER PRIMARY KEY,
    "requests" TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMP(3)[],
    "refreshes" TIMESTAMP(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMP(3)[],
    "blockedUntil" TIMESTAMP(3),
    "book" JSONB,
    "bookAt" TIMESTAMP(3)
);
INSERT INTO "AiBudget" ("id") VALUES (1);
