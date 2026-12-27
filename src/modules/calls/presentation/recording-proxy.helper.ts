import axios, { type AxiosResponse } from "axios";
import type { Request, Response, NextFunction } from "express";
import { env } from "../../../shared/config/env";
import { HttpStatus } from "../../../shared/constants/http-status";
import { AppError, NotFoundError } from "../../../shared/errors";
import type { IBolnaClientFactory } from "../../../shared/config/external/bolna/bolna-client.factory";

export interface ProxyCallRecordingCall {
  id: string;
  tenantId: string;
  recording?: string | null;
  provider?: string | null;
  lead?: { name?: string | null } | null;
}

export interface ProxyCallRecordingParams {
  req: Request;
  res: Response;
  next: NextFunction;
  call: ProxyCallRecordingCall;
  bolnaClientFactory: IBolnaClientFactory;
  mode: "inline" | "attachment";
  bolnaBaseUrl?: string;
}

function buildRecordingFilename(
  call: Pick<ProxyCallRecordingCall, "id" | "lead">,
  ext: string,
): string {
  const idSlice = call.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8) || "call";
  const safeName = (call.lead?.name ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return safeName ? `${safeName}-${idSlice}.${ext}` : `${idSlice}.${ext}`;
}

function destroyStream(stream: NodeJS.ReadableStream): void {
  if (
    "destroy" in stream &&
    typeof (stream as { destroy?: () => void }).destroy === "function"
  ) {
    (stream as { destroy: () => void }).destroy();
  }
}

export function isBolnaRecordingOrigin(
  url: URL,
  bolnaBaseUrl: string = env.bolna.apiUrl,
): boolean {
  try {
    return url.origin === new URL(bolnaBaseUrl).origin;
  } catch {
    return false;
  }
}

export async function proxyCallRecording({
  req,
  res,
  next,
  call,
  bolnaClientFactory,
  mode,
  bolnaBaseUrl = env.bolna.apiUrl,
}: ProxyCallRecordingParams): Promise<void> {
  if (!call.recording) {
    throw new NotFoundError("Call recording");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(call.recording);
  } catch {
    throw new AppError(
      HttpStatus.BAD_REQUEST,
      "Invalid recording URL",
      "INVALID_RECORDING_URL",
    );
  }

  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new AppError(
      HttpStatus.BAD_REQUEST,
      "Unsupported recording URL protocol",
      "INVALID_RECORDING_URL",
    );
  }

  const rangeHeader =
    typeof req.headers.range === "string" && req.headers.range.trim()
      ? req.headers.range.trim()
      : undefined;

  let upstream: AxiosResponse<NodeJS.ReadableStream>;
  try {
    if (isBolnaRecordingOrigin(parsedUrl, bolnaBaseUrl)) {
      const bolnaClient = await bolnaClientFactory.forTenant(call.tenantId);
      upstream = await bolnaClient.recordings.getStream(parsedUrl.toString(), {
        range: rangeHeader,
      });
    } else {
      upstream = await axios.get<NodeJS.ReadableStream>(parsedUrl.toString(), {
        headers: rangeHeader ? { Range: rangeHeader } : undefined,
        responseType: "stream",
        timeout: 30_000,
        validateStatus: (status) =>
          (status >= 200 && status < 300) || status === 416,
      });
    }
  } catch (err) {
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      if (status === 401 || status === 403) {
        // Map provider auth failures to 502 so client interceptors do not treat
        // them as an expired KOOI user session.
        throw new AppError(
          HttpStatus.BAD_GATEWAY,
          "Unable to authenticate recording request with provider",
          "RECORDING_PROVIDER_AUTH_FAILED",
        );
      }
      if (status === 404) {
        throw new NotFoundError("Call recording");
      }
      throw new AppError(
        HttpStatus.BAD_GATEWAY,
        "Failed to retrieve recording from provider",
        "RECORDING_FETCH_FAILED",
      );
    }
    throw err;
  }

  if (upstream.status === 416) {
    const contentRange = upstream.headers["content-range"];
    if (contentRange) {
      res.setHeader("Content-Range", String(contentRange));
    }
    destroyStream(upstream.data);
    res.status(416).end();
    return;
  }

  const upstreamType = String(
    upstream.headers["content-type"] ?? "",
  ).toLowerCase();
  const isWav =
    parsedUrl.pathname.toLowerCase().endsWith(".wav") ||
    upstreamType.includes("wav");
  const ext = isWav ? "wav" : "mp3";
  const contentType =
    upstreamType && upstreamType.startsWith("audio/")
      ? upstreamType
      : isWav
        ? "audio/wav"
        : "audio/mpeg";

  const statusCode = upstream.status === 206 ? 206 : HttpStatus.OK;
  res.status(statusCode);
  res.setHeader("Content-Type", contentType);
  res.setHeader(
    "Content-Disposition",
    mode === "attachment"
      ? `attachment; filename="${buildRecordingFilename(call, ext)}"`
      : "inline",
  );
  res.setHeader("Cache-Control", "private, no-store");

  const contentLength = upstream.headers["content-length"];
  if (contentLength) {
    res.setHeader("Content-Length", String(contentLength));
  }

  const contentRange = upstream.headers["content-range"];
  if (contentRange) {
    res.setHeader("Content-Range", String(contentRange));
  }

  const acceptRanges = upstream.headers["accept-ranges"];
  if (acceptRanges) {
    res.setHeader("Accept-Ranges", String(acceptRanges));
  } else if (mode === "inline") {
    res.setHeader("Accept-Ranges", "bytes");
  }

  const stream = upstream.data;
  const handleClose = () => {
    if (!res.writableEnded) {
      destroyStream(stream);
    }
  };
  res.on("close", handleClose);

  stream.on("error", (streamErr: unknown) => {
    res.off("close", handleClose);
    if (!res.headersSent) {
      next(streamErr);
    } else {
      res.destroy();
    }
  });

  stream.on("end", () => {
    res.off("close", handleClose);
  });

  stream.pipe(res);
}
