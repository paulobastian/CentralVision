// Deterministic, non-production configuration so modules that read env at import time can load in unit tests.
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "fatal";
process.env.DATABASE_URL ??= "postgres://test:test@127.0.0.1:5432/central_vision_test";
process.env.REDIS_URL ??= "redis://127.0.0.1:6379/15";
process.env.JWT_SECRET ??= "unit-test-jwt-secret-0123456789abcdefghijklmnop";
process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.MEDIAMTX_INTERNAL_PASSWORD ??= "unitTestInternalPassword123";
process.env.PUBLIC_URL ??= "https://localhost";
