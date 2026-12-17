-- Rollback of 0135_seo_indexing_protection.sql (KAN-221, D-426): drops the approval-gated submission queue (nothing
-- pending can then be sent) and the indexing state observed by Search Console / Bing URL inspection (it is read again
-- by the next inspection). The ticket asks to preserve receipts and crawl history, so seo_indexing_receipt is KEPT
-- (it has no foreign key to the queue) and seo_technical_scans / seo_technical_issues are not touched. Pause
-- submissions first (Settings → AI & SEO → IndexNow → Indexing protection, or INDEXING_SUBMISSIONS_PAUSED=true);
-- that alone stops every send without losing anything. Removing the receipts too is a separate, manual decision:
--   DROP TABLE seo_indexing_receipt;  (written without IF EXISTS on purpose: rollback tests read only executed drops)
DROP TABLE IF EXISTS "seo_indexing_submission";--> statement-breakpoint
DROP TABLE IF EXISTS "seo_indexing_status";--> statement-breakpoint
DELETE FROM "schema_migrations" WHERE "name" = '0135_seo_indexing_protection.sql';
