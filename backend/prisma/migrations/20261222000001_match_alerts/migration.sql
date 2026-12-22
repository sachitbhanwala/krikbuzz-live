-- Existing devices opted in only to the original India vs Australia demo.
ALTER TABLE "PushSubscription" ADD COLUMN "matchIds" TEXT[] NOT NULL DEFAULT ARRAY['demo']::TEXT[];
