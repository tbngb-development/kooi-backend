import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import {
  optionalCampaignImageUpload,
  MAX_CAMPAIGN_IMAGE_SIZE_BYTES,
} from "../../../shared/middleware/upload";
import { validate } from "../../../shared/middleware/validate";
import { createCampaignSchema } from "../presentation/campaign.schema";
import { createErrorHandler } from "../../../shared/middleware/error-handler";
import type { Logger } from "../../../shared/logging/logger.interface";

const noopLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
  child: () => noopLogger,
};

function buildTestApp() {
  const app = express();
  app.use(express.json());
  app.post(
    "/campaigns",
    optionalCampaignImageUpload,
    validate(createCampaignSchema),
    (req, res) => {
      res.status(201).json({
        success: true,
        body: req.body,
        file: req.file
          ? {
              originalname: req.file.originalname,
              mimetype: req.file.mimetype,
              size: req.file.size,
            }
          : null,
      });
    },
  );
  app.use(createErrorHandler(noopLogger));
  return app;
}

describe("POST /campaigns optional image upload middleware + schema", () => {
  const assistantId = "a11d1956-fdf9-4c80-be34-e4210e7ee61a";

  it("keeps application/json requests working unchanged", async () => {
    const app = buildTestApp();
    const res = await request(app)
      .post("/campaigns")
      .send({
        name: "JSON Campaign",
        assistantId,
        variables: { company_name: "KOOI" },
      });

    expect(res.status).toBe(201);
    expect(res.body.file).toBeNull();
    expect(res.body.body.variables).toEqual({ company_name: "KOOI" });
  });

  it("parses multipart/form-data with valid PNG and JSON-stringified nested fields", async () => {
    const app = buildTestApp();
    const res = await request(app)
      .post("/campaigns")
      .field("name", "Multipart Campaign")
      .field("assistantId", assistantId)
      .field("variables", JSON.stringify({ company_name: "KOOI" }))
      .field("defaultRetryConfig", JSON.stringify({ enabled: true, max_retries: 2 }))
      .attach("image", Buffer.from([137, 80, 78, 71]), {
        filename: "ref.png",
        contentType: "image/png",
      });

    expect(res.status).toBe(201);
    expect(res.body.file).toEqual({
      originalname: "ref.png",
      mimetype: "image/png",
      size: 4,
    });
    expect(res.body.body.variables).toEqual({ company_name: "KOOI" });
    expect(res.body.body.defaultRetryConfig).toEqual({
      enabled: true,
      max_retries: 2,
    });
  });

  it("rejects invalid file types with HTTP 400", async () => {
    const app = buildTestApp();
    const res = await request(app)
      .post("/campaigns")
      .field("name", "Bad File Campaign")
      .field("assistantId", assistantId)
      .attach("image", Buffer.from("<svg></svg>"), {
        filename: "vector.svg",
        contentType: "image/svg+xml",
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it("rejects oversized images (> 5 MB) with HTTP 413", async () => {
    const app = buildTestApp();
    const oversized = Buffer.alloc(MAX_CAMPAIGN_IMAGE_SIZE_BYTES + 1, 1);
    const res = await request(app)
      .post("/campaigns")
      .field("name", "Oversized Image Campaign")
      .field("assistantId", assistantId)
      .attach("image", oversized, {
        filename: "huge.jpg",
        contentType: "image/jpeg",
      });

    expect(res.status).toBe(413);
    expect(res.body.success).toBe(false);
  });

  it("rejects invalid JSON string in variables field with HTTP 422", async () => {
    const app = buildTestApp();
    const res = await request(app)
      .post("/campaigns")
      .field("name", "Bad JSON Campaign")
      .field("assistantId", assistantId)
      .field("variables", "{not-json");

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
  });
});
