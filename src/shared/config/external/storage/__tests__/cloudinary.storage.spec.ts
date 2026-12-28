import { describe, it, expect, vi, beforeEach } from "vitest";
import { v2 as cloudinary } from "cloudinary";
import {
  CloudinaryStorageProvider,
  extractCloudinaryPublicId,
} from "../cloudinary.storage";

vi.mock("cloudinary", () => ({
  v2: {
    config: vi.fn(),
    uploader: {
      upload_stream: vi.fn(),
      destroy: vi.fn(),
    },
  },
}));

describe("CloudinaryStorageProvider.deleteByUrl & extractCloudinaryPublicId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("extracts public_id for versioned image URL without extension", () => {
    const url =
      "https://res.cloudinary.com/demo/image/upload/v1735366738/kooi/tenant-1/campaigns/reference-images/1735366738-banner.png";
    expect(extractCloudinaryPublicId(url, "image")).toBe(
      "kooi/tenant-1/campaigns/reference-images/1735366738-banner",
    );
  });

  it("extracts public_id for unversioned image URL and decodes URI components", () => {
    const url =
      "https://res.cloudinary.com/demo/image/upload/kooi/tenant-1/campaigns/reference-images/my%20banner.jpg";
    expect(extractCloudinaryPublicId(url, "image")).toBe(
      "kooi/tenant-1/campaigns/reference-images/my banner",
    );
  });

  it("preserves extension for raw assets", () => {
    const url =
      "https://res.cloudinary.com/demo/raw/upload/v123/kooi/tenant-1/batches/leads.csv";
    expect(extractCloudinaryPublicId(url, "raw")).toBe(
      "kooi/tenant-1/batches/leads.csv",
    );
  });

  it("returns null for invalid or non-upload URLs", () => {
    expect(extractCloudinaryPublicId("not-a-url", "image")).toBeNull();
    expect(
      extractCloudinaryPublicId("https://example.com/static/banner.png", "image"),
    ).toBeNull();
  });

  it("calls cloudinary.uploader.destroy with extracted public_id and resource_type", async () => {
    vi.mocked(cloudinary.uploader.destroy).mockResolvedValueOnce({ result: "ok" });
    const provider = new CloudinaryStorageProvider();

    await provider.deleteByUrl(
      "https://res.cloudinary.com/demo/image/upload/v1735366738/kooi/t1/campaigns/reference-images/ref.png",
      { resourceType: "image" },
    );

    expect(cloudinary.uploader.destroy).toHaveBeenCalledWith(
      "kooi/t1/campaigns/reference-images/ref",
      { resource_type: "image" },
    );
  });

  it("returns early without calling destroy when URL cannot be parsed", async () => {
    const provider = new CloudinaryStorageProvider();

    await provider.deleteByUrl("https://example.com/not-cloudinary.png", {
      resourceType: "image",
    });

    expect(cloudinary.uploader.destroy).not.toHaveBeenCalled();
  });
});
