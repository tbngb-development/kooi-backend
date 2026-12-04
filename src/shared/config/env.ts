import dotenv from "dotenv";
import { resolveAppEnvironment } from "./external/notifications/discord-environment";

dotenv.config();

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

export const env = {
  port: Number(process.env.PORT) || 5001,
  nodeEnv: process.env.NODE_ENV || "development",
  isDev: (process.env.NODE_ENV || "development") === "development",
  logLevel:
    process.env.LOG_LEVEL ||
    ((process.env.NODE_ENV || "development") === "development"
      ? "debug"
      : "info"),
  jwt: {
    secret: requireEnv("JWT_SECRET"),
    accessExpiry: process.env.JWT_ACCESS_EXPIRY || "15m",
    refreshExpiry: process.env.JWT_REFRESH_EXPIRY || "7d",
    inviteExpiry: process.env.JWT_INVITE_EXPIRY || "7d",
    passwordResetExpiry: process.env.JWT_PASSWORD_RESET_EXPIRY || "10m",
  },

  database: {
    url: requireEnv("DATABASE_URL"),
  },

  redis: {
    url: process.env.REDIS_URL || "redis://localhost:6379",
    prefix: process.env.REDIS_PREFIX || `{${process.env.NODE_ENV || "development"}}`,
  },

  cors: {
    origins: (process.env.CORS_ORIGINS || "http://localhost:3001").split(","),
  },

  frontendUrl: process.env.FRONTEND_URL || "http://localhost:3001",

  bolna: {
    apiUrl: process.env.BOLNA_API_URL || "https://api.bolna.ai",
    encryptionSecret: requireEnv("BOLNA_KEY_ENCRYPTION_SECRET"),
    bolnaInboundAuthToken: process.env.BOLNA_INBOUND_AUTH_TOKEN ?? "",
  },

  sarvam: {
    apiUrl: process.env.SARVAM_API_URL || "https://apps.sarvam.ai",
    costPerMinutePaisa: parseInt(process.env.SARVAM_COST_PER_MINUTE_PAISA || "0", 10),
    encryptionSecret: requireEnv("SARVAM_KEY_ENCRYPTION_SECRET"),
    webhookSecret:
      process.env.SARVAM_WEBHOOK_SECRET ||
      "kooi-sarvam-secret",
    telephonyRentalSchedulerEnabled:
      process.env.TELEPHONY_RENTAL_SCHEDULER_ENABLED !== undefined
        ? process.env.TELEPHONY_RENTAL_SCHEDULER_ENABLED === "true"
        : (process.env.NODE_ENV || "development") === "production",
  },

  webhook: {
    baseUrl: process.env.WEBHOOK_BASE_URL || "",
    webhookSecret: process.env.WEBHOOK_SECRET || "",
  },

  // Backend -> Discord notification service (separate from provider webhooks).
  discordNotifications: {
    serviceUrl:
      process.env.DISCORD_NOTIFICATION_SERVICE_URL || "http://localhost:3005",
    // Must equal the notification service's KOOI_WEBHOOK_SECRET.
    webhookSecret: process.env.DISCORD_WEBHOOK_SECRET || "",
    timeoutMs: Number(process.env.DISCORD_NOTIFICATION_TIMEOUT_MS) || 3000,
    enabled: process.env.DISCORD_NOTIFICATIONS_ENABLED === "true",
    // Deployment label stamped on every event ( development |
    // staging | production). Derived from APP_ENV, then NODE_ENV.
    environment: resolveAppEnvironment(
      process.env.APP_ENV,
      process.env.NODE_ENV,
    ),
    // Durable publication: envelopes are written to the outbox and relayed.
    outboxEnabled: process.env.DISCORD_OUTBOX_ENABLED !== "false",
    outboxPollMs: Number(process.env.DISCORD_OUTBOX_POLL_MS) || 5000,
    outboxBatchSize: Number(process.env.DISCORD_OUTBOX_BATCH_SIZE) || 50,
  },

  resend: {
    apiKey: process.env.RESEND_API_KEY || "",
    fromEmail: process.env.RESEND_FROM_EMAIL || "noreply@localhost",
  },

  // Team invitation email transport.
  // 'auto' logs the accept link in development and uses Resend otherwise.
  teamInvites: {
    emailMode: (process.env.TEAM_INVITE_EMAIL_MODE || "auto") as
      | "auto"
      | "console"
      | "resend",
  },

  // U-08: durable email delivery. Empty outboxes make enabling harmless.
  emailOutbox: {
    enabled: process.env.EMAIL_OUTBOX_ENABLED !== "false",
    pollMs: Number(process.env.EMAIL_OUTBOX_POLL_MS) || 5000,
    batchSize: Number(process.env.EMAIL_OUTBOX_BATCH_SIZE) || 20,
    maxAttempts: Number(process.env.EMAIL_OUTBOX_MAX_ATTEMPTS) || 3,
    baseBackoffMs: Number(process.env.EMAIL_OUTBOX_BASE_BACKOFF_MS) || 1000,
    staleAfterMs: Number(process.env.EMAIL_OUTBOX_STALE_AFTER_MS) || 60_000,
  },

  contact: {
    salesEmail: process.env.CONTACT_SALES_EMAIL || "sales@kooi.in",
    supportEmail: process.env.CONTACT_SUPPORT_EMAIL || "support@kooi.in",
    demoEmail: process.env.CONTACT_DEMO_EMAIL || "sales@kooi.in",
    bugReportEmail: process.env.CONTACT_BUG_REPORT_EMAIL || "support@kooi.in",
  },

  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || "",
    keySecret: process.env.RAZORPAY_KEY_SECRET || "",
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || "",
  },

  classifier: {
    // Provider: 'native' | 'ai-gateway'
    provider: (process.env.CLASSIFIER_PROVIDER || "native") as
      "native" | "ai-gateway",

    // Native TypeSafe API Key
    typesafeApiKey: process.env.TYPESAFE_API_KEY || "",
    typesafeBaseUrl: process.env.TYPESAFE_BASE_URL || "https://api.typesafe.ai",

    // Vercel AI Gateway (alternative)
    aiGatewayApiKey: process.env.AI_GATEWAY_API_KEY || "",
    aiGatewayBaseUrl:
      process.env.AI_GATEWAY_BASE_URL ||
      "https://ai-gateway.vercel.sh/typesafe",

    model:
      process.env.CLASSIFIER_MODEL ||
      ((process.env.CLASSIFIER_PROVIDER || "native") === "native"
        ? "jev-latest"
        : "typesafe-ai/jev"),
    maxTranscriptLength:
      Number(process.env.CLASSIFIER_MAX_TRANSCRIPT_LENGTH) || 8000,
  },

  skipCrossBatchDedup: process.env.SKIP_CROSS_BATCH_DEDUP === "true",
} as const;
