import multer, { type FileFilterCallback } from "multer";
import path from "path";
import fs from "fs";
import type { Request, Response, NextFunction } from "express";
import { AppError } from "../errors/app.error";
import { HttpStatus } from "../constants/http-status";

// ── Ensure upload directories exist ──────────────────────────────────────────

const DOCUMENT_UPLOAD_DIR = path.join(process.cwd(), "uploads", "documents");

if (!fs.existsSync(DOCUMENT_UPLOAD_DIR)) {
  fs.mkdirSync(DOCUMENT_UPLOAD_DIR, { recursive: true });
}

// ── Shared filename sanitizer ────────────────────────────────────────────────

const buildFilename = (
  _req: Request,
  file: Express.Multer.File,
  cb: (error: Error | null, filename: string) => void,
): void => {
  const sanitized = file.originalname
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9._-]/g, "");
  cb(null, `${Date.now()}_${sanitized}`);
};

// ═════════════════════════════════════════════════════════════════════════════
// DOCUMENT UPLOAD (PDF only — disk storage, 10MB limit)
// ═════════════════════════════════════════════════════════════════════════════

const documentStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, DOCUMENT_UPLOAD_DIR),
  filename: buildFilename,
});

const pdfFileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback,
): void => {
  const allowedMimeTypes = ["application/pdf", "application/x-pdf"];
  const allowedExtensions = [".pdf"];
  const ext = path.extname(file.originalname).toLowerCase();
  const isMimeOk = allowedMimeTypes.includes(file.mimetype);
  const isExtOk = allowedExtensions.includes(ext);

  if (isMimeOk && isExtOk) {
    cb(null, true);
  } else {
    cb(
      new Error(
        `Invalid file type. Only PDF files are accepted. Got: ${file.mimetype}`,
      ),
    );
  }
};

export const documentUpload = multer({
  storage: documentStorage,
  fileFilter: pdfFileFilter,
  limits: { fileSize: 10 * 1024 * 1024, files: 1 }, // 10MB
});

// ═════════════════════════════════════════════════════════════════════════════
// LEADS UPLOAD — DISK STORAGE (legacy)
// ═════════════════════════════════════════════════════════════════════════════

const LEADS_UPLOAD_DIR = path.join(process.cwd(), "uploads", "leads");

if (!fs.existsSync(LEADS_UPLOAD_DIR)) {
  fs.mkdirSync(LEADS_UPLOAD_DIR, { recursive: true });
}

const leadsStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, LEADS_UPLOAD_DIR),
  filename: buildFilename,
});

const LEADS_ALLOWED_EXTENSIONS = [".csv", ".xls", ".xlsx"];

const leadsFileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback,
): void => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (LEADS_ALLOWED_EXTENSIONS.includes(ext)) {
    cb(null, true);
  } else {
    cb(
      new Error(
        `Invalid file type "${ext}". Only CSV, XLS, and XLSX files are allowed.`,
      ),
    );
  }
};

export const leadsUpload = multer({
  storage: leadsStorage,
  fileFilter: leadsFileFilter,
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

// ═════════════════════════════════════════════════════════════════════════════
// LEADS UPLOAD — MEMORY STORAGE
// ═════════════════════════════════════════════════════════════════════════════

export const leadsUploadMemory = multer({
  storage: multer.memoryStorage(),
  fileFilter: leadsFileFilter,
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

// ═════════════════════════════════════════════════════════════════════════════
// CAMPAIGN REFERENCE IMAGE UPLOAD — MEMORY STORAGE (JPEG/PNG/WebP, 5MB limit)
// ═════════════════════════════════════════════════════════════════════════════

export const MAX_CAMPAIGN_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_CAMPAIGN_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;
export const ALLOWED_CAMPAIGN_IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
] as const;

const CAMPAIGN_IMAGE_MIME_EXTENSIONS: Record<string, readonly string[]> = {
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
  "image/webp": [".webp"],
};

const campaignImageFileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback,
): void => {
  const ext = path.extname(file.originalname).toLowerCase();
  const validExtsForMime = CAMPAIGN_IMAGE_MIME_EXTENSIONS[file.mimetype];

  if (validExtsForMime && validExtsForMime.includes(ext)) {
    cb(null, true);
    return;
  }

  cb(
    new AppError(
      HttpStatus.BAD_REQUEST,
      "Invalid image format. Only JPEG, PNG, and WebP images are allowed.",
      "INVALID_CAMPAIGN_IMAGE_TYPE",
    ),
  );
};

export const campaignImageUploadMemory = multer({
  storage: multer.memoryStorage(),
  fileFilter: campaignImageFileFilter,
  limits: { fileSize: MAX_CAMPAIGN_IMAGE_SIZE_BYTES, files: 1 },
});

/**
 * Parses an optional single `image` file when the request is multipart/form-data.
 * Skips Multer completely for JSON requests and converts Multer errors into AppErrors
 * so the global error handler returns proper 4xx responses instead of 500.
 */
export function optionalCampaignImageUpload(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!req.is("multipart/form-data")) {
    next();
    return;
  }

  campaignImageUploadMemory.single("image")(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }

    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        next(
          new AppError(
            HttpStatus.PAYLOAD_TOO_LARGE,
            "Campaign image must be 5 MB or smaller.",
            "CAMPAIGN_IMAGE_TOO_LARGE",
          ),
        );
        return;
      }

      if (err.code === "LIMIT_UNEXPECTED_FILE" || err.code === "LIMIT_FILE_COUNT") {
        next(
          new AppError(
            HttpStatus.BAD_REQUEST,
            "Only a single image file may be uploaded in the 'image' field.",
            "INVALID_CAMPAIGN_IMAGE_FIELD",
          ),
        );
        return;
      }

      next(
        new AppError(
          HttpStatus.BAD_REQUEST,
          err.message,
          "INVALID_CAMPAIGN_IMAGE",
        ),
      );
      return;
    }

    next(err);
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// Shared cleanup helper
// ═════════════════════════════════════════════════════════════════════════════

export function cleanupUploadedFile(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.warn(`[Upload] Failed to cleanup file ${filePath}:`, err);
  }
}
