import { v2 as cloudinary } from "cloudinary";
import streamifier from "streamifier";
import type { FileStorageProvider, UploadOptions } from "./file-storage.interface";
import type { Logger } from "../../../logging/logger.interface";

// ── Configuration ────────────────────────────────────────────────────────────

function configureCloudinary(): void {
  if (process.env.CLOUDINARY_URL) {
    return; // cloudinary SDK auto-parses CLOUDINARY_URL
  }

  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

configureCloudinary();

// ── Helpers ──────────────────────────────────────────────────────────────────

export function extractCloudinaryPublicId(
  url: string,
  resourceType: UploadOptions["resourceType"] = "raw",
): string | null {
  try {
    const parsed = new URL(url);
    const marker = "/upload/";
    const markerIndex = parsed.pathname.indexOf(marker);
    if (markerIndex === -1) {
      return null;
    }

    let assetPath = parsed.pathname.slice(markerIndex + marker.length);
    if (!assetPath) {
      return null;
    }

    // Strip optional Cloudinary version segment (e.g., "v1735366738/")
    assetPath = assetPath.replace(/^v\d+\//, "");
    assetPath = decodeURIComponent(assetPath);

    // Cloudinary keeps file extensions in public_id only for "raw" assets
    if (resourceType !== "raw") {
      assetPath = assetPath.replace(/\.[^/.]+$/, "");
    }

    return assetPath || null;
  } catch {
    return null;
  }
}

// ── Implementation ───────────────────────────────────────────────────────────

export class CloudinaryStorageProvider implements FileStorageProvider {
  constructor(private readonly logger?: Logger) {}

  async uploadBuffer(
    buffer: Buffer,
    fileName: string,
    folder: string,
    options?: UploadOptions,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      this.logger?.debug("Starting file upload to Cloudinary", {
        action: "cloudinary.upload_start",
        fileName,
        folder,
        resourceType: options?.resourceType ?? "raw",
      });

      const resource_type = options?.resourceType ?? "raw";
      const sanitizedBaseName = fileName.replace(/\.[^/.]+$/, "");

      const uploadStream = cloudinary.uploader.upload_stream(
        {
          resource_type,
          folder,
          public_id: `${Date.now()}-${sanitizedBaseName}`,
        },
        (error, result) => {
          if (error) {
            this.logger?.error("Cloudinary upload transaction failed", error, {
              action: "cloudinary.upload_failed",
              fileName,
              folder,
              resourceType: resource_type,
            });
            reject(new Error(`Cloudinary upload failed: ${error.message}`));
            return;
          }
          if (!result) {
            this.logger?.error("Cloudinary returned empty upload response", undefined, {
              action: "cloudinary.upload_empty_response",
              fileName,
              folder,
            });
            reject(new Error("Cloudinary returned empty response."));
            return;
          }

          this.logger?.info("Cloudinary upload successful", {
            action: "cloudinary.upload_success",
            fileName,
            folder,
            resourceType: resource_type,
            secureUrl: result.secure_url,
          });

          resolve(result.secure_url);
        },
      );

      streamifier.createReadStream(buffer).pipe(uploadStream);
    });
  }

  async deleteByUrl(url: string, options?: UploadOptions): Promise<void> {
    const resource_type = options?.resourceType ?? "raw";
    const publicId = extractCloudinaryPublicId(url, resource_type);

    if (!publicId) {
      this.logger?.warn("Unable to extract Cloudinary public_id from URL for deletion", {
        action: "cloudinary.delete_invalid_url",
        url,
        resourceType: resource_type,
      });
      return;
    }

    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type,
    });

    if (result?.result === "ok") {
      this.logger?.info("Cloudinary asset deleted successfully", {
        action: "cloudinary.delete_success",
        publicId,
        resourceType: resource_type,
      });
    } else {
      this.logger?.warn("Cloudinary asset deletion did not report ok", {
        action: "cloudinary.delete_non_ok",
        publicId,
        resourceType: resource_type,
        result: result?.result,
      });
    }
  }
}
