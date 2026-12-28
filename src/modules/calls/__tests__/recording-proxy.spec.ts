import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import axios, { AxiosError, type AxiosResponse } from "axios";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { proxyCallRecording } from "../presentation/recording-proxy.helper";
import { BolnaClient } from "../../../shared/config/external/bolna/bolna.client";
import type { IBolnaClientFactory } from "../../../shared/config/external/bolna/bolna-client.factory";
import { AppError, NotFoundError } from "../../../shared/errors";

function createMockRes() {
  const res = new EventEmitter() as EventEmitter & {
    statusCode: number;
    headers: Record<string, string>;
    headersSent: boolean;
    writableEnded: boolean;
    chunks: Buffer[];
    status: (code: number) => typeof res;
    setHeader: (name: string, value: string) => void;
    write: (chunk: Buffer | string) => boolean;
    end: (chunk?: Buffer | string) => typeof res;
    destroy: () => void;
  };

  res.statusCode = 200;
  res.headers = {};
  res.headersSent = false;
  res.writableEnded = false;
  res.chunks = [];

  res.status = (code: number) => {
    res.statusCode = code;
    return res;
  };
  res.setHeader = (name: string, value: string) => {
    res.headers[name.toLowerCase()] = value;
  };
  res.write = (chunk: Buffer | string) => {
    res.headersSent = true;
    res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    return true;
  };
  res.end = (chunk?: Buffer | string) => {
    if (chunk !== undefined) {
      res.write(chunk);
    }
    res.headersSent = true;
    res.writableEnded = true;
    res.emit("finish");
    res.emit("close");
    return res;
  };
  res.destroy = vi.fn();

  return res;
}

function createAxiosStreamResponse(
  data: string,
  overrides: Partial<AxiosResponse<NodeJS.ReadableStream>> = {},
): AxiosResponse<NodeJS.ReadableStream> {
  return {
    data: Readable.from([Buffer.from(data)]),
    status: 200,
    statusText: "OK",
    headers: {
      "content-type": "audio/mpeg",
      "content-length": String(Buffer.byteLength(data)),
    },
    config: {} as any,
    ...overrides,
  };
}

describe("proxyCallRecording", () => {
  const bolnaBaseUrl = "https://api.bolna.ai";

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("authenticates Bolna recording URLs via bolnaClientFactory and forwards Range headers", async () => {
    const getStream = vi.fn().mockResolvedValue(
      createAxiosStreamResponse("audio-slice", {
        status: 206,
        headers: {
          "content-type": "audio/mpeg",
          "content-length": "11",
          "content-range": "bytes 0-10/100",
          "accept-ranges": "bytes",
        },
      }),
    );
    const forTenant = vi.fn().mockResolvedValue({ recordings: { getStream } });
    const bolnaClientFactory: IBolnaClientFactory = {
      forTenant,
      forApiKey: vi.fn(),
    };

    const req = { headers: { range: "bytes=0-10" } } as unknown as Request;
    const res = createMockRes();
    const next = vi.fn() as unknown as NextFunction;

    await proxyCallRecording({
      req,
      res: res as unknown as Response,
      next,
      call: {
        id: "a1b2c3d4-e5f6-7890-1234-567890abcdef",
        tenantId: "tenant-1",
        provider: "BOLNA",
        recording: "https://api.bolna.ai/recordings/call/exec-123",
        lead: { name: "Jane Doe" },
      },
      bolnaClientFactory,
      mode: "inline",
      bolnaBaseUrl,
    });

    await new Promise<void>((resolve) => res.once("finish", () => resolve()));

    expect(forTenant).toHaveBeenCalledWith("tenant-1");
    expect(getStream).toHaveBeenCalledWith(
      "https://api.bolna.ai/recordings/call/exec-123",
      { range: "bytes=0-10" },
    );
    expect(res.statusCode).toBe(206);
    expect(res.headers["content-type"]).toBe("audio/mpeg");
    expect(res.headers["content-range"]).toBe("bytes 0-10/100");
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-disposition"]).toBe("inline");
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(Buffer.concat(res.chunks).toString()).toBe("audio-slice");
  });

  it("uses attachment Content-Disposition with sanitized filename in download mode", async () => {
    const getStream = vi
      .fn()
      .mockResolvedValue(createAxiosStreamResponse("mp3-data"));
    const bolnaClientFactory: IBolnaClientFactory = {
      forTenant: vi.fn().mockResolvedValue({ recordings: { getStream } }),
      forApiKey: vi.fn(),
    };

    const req = { headers: {} } as unknown as Request;
    const res = createMockRes();

    await proxyCallRecording({
      req,
      res: res as unknown as Response,
      next: vi.fn(),
      call: {
        id: "a1b2c3d4-e5f6-7890",
        tenantId: "tenant-1",
        provider: "BOLNA",
        recording: "https://api.bolna.ai/recordings/call/exec-123",
        lead: { name: "John Doe!" },
      },
      bolnaClientFactory,
      mode: "attachment",
      bolnaBaseUrl,
    });

    await new Promise<void>((resolve) => res.once("finish", () => resolve()));

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-disposition"]).toBe(
      'attachment; filename="john-doe-a1b2c3d4.mp3"',
    );
  });

  it("does not invoke bolnaClientFactory for non-Bolna recording URLs", async () => {
    const axiosGetSpy = vi
      .spyOn(axios, "get")
      .mockResolvedValue(
        createAxiosStreamResponse("cloudinary-audio", {
          headers: { "content-type": "audio/wav" },
        }),
      );
    const forTenant = vi.fn();
    const bolnaClientFactory: IBolnaClientFactory = {
      forTenant,
      forApiKey: vi.fn(),
    };

    const req = { headers: {} } as unknown as Request;
    const res = createMockRes();

    await proxyCallRecording({
      req,
      res: res as unknown as Response,
      next: vi.fn(),
      call: {
        id: "call-1",
        tenantId: "tenant-1",
        provider: "SARVAM",
        recording: "https://res.cloudinary.com/demo/video/upload/test.wav",
      },
      bolnaClientFactory,
      mode: "inline",
      bolnaBaseUrl,
    });

    await new Promise<void>((resolve) => res.once("finish", () => resolve()));

    expect(forTenant).not.toHaveBeenCalled();
    expect(axiosGetSpy).toHaveBeenCalledWith(
      "https://res.cloudinary.com/demo/video/upload/test.wav",
      expect.objectContaining({
        responseType: "stream",
        headers: undefined,
      }),
    );
    expect(res.headers["content-type"]).toBe("audio/wav");
  });

  it("maps upstream 401/403 from Bolna to 502 RECORDING_PROVIDER_AUTH_FAILED", async () => {
    const authErr = new AxiosError("Unauthorized", "ERR_BAD_REQUEST", undefined, undefined, {
      status: 401,
      statusText: "Unauthorized",
      data: { detail: "Access token not provided" },
      headers: {},
      config: {} as any,
    });
    const bolnaClientFactory: IBolnaClientFactory = {
      forTenant: vi.fn().mockResolvedValue({
        recordings: { getStream: vi.fn().mockRejectedValue(authErr) },
      }),
      forApiKey: vi.fn(),
    };

    await expect(
      proxyCallRecording({
        req: { headers: {} } as unknown as Request,
        res: createMockRes() as unknown as Response,
        next: vi.fn(),
        call: {
          id: "call-1",
          tenantId: "tenant-1",
          recording: "https://api.bolna.ai/recordings/call/exec-123",
        },
        bolnaClientFactory,
        mode: "inline",
        bolnaBaseUrl,
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: "RECORDING_PROVIDER_AUTH_FAILED",
    });
  });

  it("maps upstream 404 to NotFoundError", async () => {
    const notFoundErr = new AxiosError("Not Found", "ERR_BAD_REQUEST", undefined, undefined, {
      status: 404,
      statusText: "Not Found",
      data: {},
      headers: {},
      config: {} as any,
    });
    const bolnaClientFactory: IBolnaClientFactory = {
      forTenant: vi.fn().mockResolvedValue({
        recordings: { getStream: vi.fn().mockRejectedValue(notFoundErr) },
      }),
      forApiKey: vi.fn(),
    };

    await expect(
      proxyCallRecording({
        req: { headers: {} } as unknown as Request,
        res: createMockRes() as unknown as Response,
        next: vi.fn(),
        call: {
          id: "call-1",
          tenantId: "tenant-1",
          recording: "https://api.bolna.ai/recordings/call/missing",
        },
        bolnaClientFactory,
        mode: "inline",
        bolnaBaseUrl,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects missing and unsupported-protocol recording URLs", async () => {
    const bolnaClientFactory: IBolnaClientFactory = {
      forTenant: vi.fn(),
      forApiKey: vi.fn(),
    };

    await expect(
      proxyCallRecording({
        req: { headers: {} } as unknown as Request,
        res: createMockRes() as unknown as Response,
        next: vi.fn(),
        call: { id: "call-1", tenantId: "tenant-1", recording: null },
        bolnaClientFactory,
        mode: "inline",
        bolnaBaseUrl,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    await expect(
      proxyCallRecording({
        req: { headers: {} } as unknown as Request,
        res: createMockRes() as unknown as Response,
        next: vi.fn(),
        call: {
          id: "call-1",
          tenantId: "tenant-1",
          recording: "file:///etc/passwd",
        },
        bolnaClientFactory,
        mode: "inline",
        bolnaBaseUrl,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });
});

describe("BolnaClient.recordings.getStream", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses to send Bolna credentials to an unexpected origin", async () => {
    const axiosGetSpy = vi.spyOn(axios, "get");
    const client = new BolnaClient("secret-key", "https://api.bolna.ai");

    await expect(
      client.recordings.getStream("https://evil.example.com/recordings/call/1"),
    ).rejects.toThrow("unexpected origin");
    expect(axiosGetSpy).not.toHaveBeenCalled();
  });

  it("attaches Bearer authorization header for matching Bolna origin", async () => {
    const axiosGetSpy = vi
      .spyOn(axios, "get")
      .mockResolvedValue(createAxiosStreamResponse("ok"));
    const client = new BolnaClient("secret-key", "https://api.bolna.ai");

    await client.recordings.getStream(
      "https://api.bolna.ai/recordings/call/exec-1",
      { range: "bytes=0-1" },
    );

    expect(axiosGetSpy).toHaveBeenCalledWith(
      "https://api.bolna.ai/recordings/call/exec-1",
      expect.objectContaining({
        responseType: "stream",
        headers: {
          Authorization: "Bearer secret-key",
          Range: "bytes=0-1",
        },
      }),
    );
  });
});
