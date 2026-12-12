// Runs before every test file, before any app module reads configuration.
process.env.NODE_ENV = "test";
process.env.DATABASE_URL ??= "postgres://app_user:docchat-app-local@localhost:5433/docchat_test";
process.env.DATABASE_URL_MIGRATOR ??= "postgres://docchat:docchat-local@localhost:5433/docchat_test";
process.env.APP_DB_PASSWORD ??= "docchat-app-local";
process.env.UPLOAD_TMP_DIR ??= `${process.cwd()}/tmp/test-uploads`;
// Fake embeddings give low absolute similarity; the threshold is tuned for the real model.
process.env.RELEVANCE_MIN_SIMILARITY ??= "0.2";
process.env.VISION_PAGE_CAP ??= "2";
