import { describe, it, expect, vi, beforeEach } from "vitest";
import { ProcessSarvamWebhookUseCase } from "../application/use-cases/process-sarvam-webhook.use-case";
import type { SarvamLeadCorrelationService } from "../application/services/sarvam-lead-correlation.service";
import type {
  ISarvamWebhookRepository,
  AggregateCallCandidate,
  SarvamAttemptHistoryEntry,
} from "../application/interfaces/sarvam-webhook-repository.interface";
import type { SarvamWebhookAttemptPayload } from "../application/dto/sarvam-webhook.dto";
import type { Logger } from "../../../shared/logging/logger.interface";
import { UnauthorizedError } from "../../../shared/errors/unauthorized.error";
import { AppError } from "../../../shared/errors/app.error";

describe("ProcessSarvamWebhookUseCase", () => {
  let useCase: ProcessSarvamWebhookUseCase;
  let mockCorrelationService: SarvamLeadCorrelationService;
  let mockRepo: ISarvamWebhookRepository;
  let mockLogger: Logger;

  const tenantId = "tenant-sarvam-1";
  const campaignId = "camp-sarvam-101";
  const batchId = "batch-sarvam-202";
  const leadId = "lead-sarvam-303";
  const callId = "call-kooi-aggregate-1";
  const sarvamCampaignId = "sarvam-camp-ext-1";
  const sarvamCohortId = "sarvam-cohort-ext-2";
  const sarvamAgentId = "agent-sarvam-app-1";
  const userPhoneNumber = "+919876543210";
  const userIdentifier = "usr-ref-999";
  const testSecret = "test-sarvam-secret-xyz";

  const defaultCorrelationSuccess = {
    success: true as const,
    data: {
      tenantId,
      campaign: {
        id: campaignId,
        name: "Q1 Campaign",
        provider: "SARVAM" as const,
        sarvamCampaignId,
        sarvamAgentId,
        status: "RUNNING" as const,
      },
      batch: {
        id: batchId,
        name: "Batch 1",
        provider: "SARVAM" as const,
        sarvamCohortId,
        status: "RUNNING" as const,
      },
      lead: {
        id: leadId,
        phone: userPhoneNumber,
        name: "Rohan Gupta",
        status: "CALLING" as const,
        metadata: { account_id: "ACC-555" },
      },
      normalizedPhone: userPhoneNumber,
    },
  };

  const basePayload: SarvamWebhookAttemptPayload = {
    app_id: "agent-sarvam-app-1",
    app_version: 1,
    attempt_id: "attempt-uuid-001",
    campaign_id: sarvamCampaignId,
    cohort_id: sarvamCohortId,
    completion_status: "completed",
    connectivity_status: "connected",
    next_action_status: null,
    failure_reason: null,
    user_identifier: userIdentifier,
    user_phone_number: userPhoneNumber,
    agent_phone_number: "+918041234567",
    duration: 45.2,
    interaction_id: "inter-sarvam-001",
    retry_attempt: 0,
    executed_at: "2026-04-01T10:00:00Z",
    start_datetime: "2026-04-01T10:00:05Z",
    end_datetime: "2026-04-01T10:00:50Z",
    initial_agent_variables: { customer_name: "Rohan Gupta" },
    final_agent_variables: { payment_confirmed: "yes" },
    output_agent_variables: { payment_confirmed: "yes" },
    interaction_transcript: [
      { role: "agent", en_text: "Hello Rohan, this is an automated confirmation." },
      { role: "user", en_text: "Yes, I confirmed." },
    ],
    metadata: {
      tenantId,
      campaignId,
      secret: testSecret,
    },
  };

  let inMemoryCalls: AggregateCallCandidate[] = [];
  let inMemoryCall: AggregateCallCandidate | null = null;
  let inMemoryLeadStatus = "CALLING";

  beforeEach(() => {
    vi.clearAllMocks();

    process.env.SARVAM_WEBHOOK_SECRET = testSecret;

    inMemoryCalls = [];
    inMemoryCall = null;
    inMemoryLeadStatus = "CALLING";

    mockCorrelationService = {
      correlate: vi.fn().mockResolvedValue(defaultCorrelationSuccess),
    } as unknown as SarvamLeadCorrelationService;

    mockRepo = {
      executeInAdvisoryLock: vi.fn().mockImplementation(async (_lockKey, op) => {
        return op(mockRepo);
      }),
      findAggregateCall: vi.fn().mockImplementation(async () => inMemoryCall),
      findCallBySarvamAttemptId: vi
        .fn()
        .mockImplementation(
          async (attemptId: string) =>
            inMemoryCalls.find((c) => c.sarvamAttemptId === attemptId) ?? null,
        ),
      findSarvamCallsForLeadBatch: vi
        .fn()
        .mockImplementation(async (lId: string, bId: string) =>
          inMemoryCalls.filter(
            (c) =>
              c.leadId === lId && c.batchId === bId && c.provider === "SARVAM",
          ),
        ),
      createAggregateCall: vi.fn().mockImplementation(async (data) => {
        const created: AggregateCallCandidate = {
          id: inMemoryCalls.length === 0 ? callId : `${callId}-${inMemoryCalls.length + 1}`,
          tenantId: data.tenantId,
          campaignId: data.campaignId,
          batchId: data.batchId,
          leadId: data.leadId,
          provider: data.provider,
          status: data.status,
          sarvamAttemptId: data.sarvamAttemptId,
          sarvamInteractionId: data.sarvamInteractionId ?? null,
          sarvamUserIdentifier: data.sarvamUserIdentifier,
          duration: data.duration ?? null,
          recording: null,
          transcript: data.transcript ?? null,
          transcriptMessages: data.transcriptMessages ?? null,
          callHistory: data.callHistory,
          extractionResult: data.extractionResult ?? null,
          startedAt: data.startedAt ?? null,
          endedAt: data.endedAt ?? null,
          agentNumber: data.agentNumber ?? null,
          reviewStatus: data.reviewStatus ?? null,
        };
        inMemoryCalls.push(created);
        inMemoryCall = created;
        return created;
      }),
      updateAggregateCall: vi.fn().mockImplementation(async (id, data) => {
        const target = inMemoryCalls.find((c) => c.id === id);
        if (!target) return;
        Object.assign(target, data);
      }),
      updateLeadStatus: vi.fn().mockImplementation(async (_leadId, status) => {
        inMemoryLeadStatus = status;
      }),
      findSarvamAgentForTenant: vi.fn().mockResolvedValue(null),
      getCallAnalysis: vi.fn().mockResolvedValue(null),
      upsertCallAnalysisOutputVariables: vi.fn().mockResolvedValue(undefined),
      findCampaignGoals: vi.fn().mockResolvedValue([]),
      upsertCallGoalResults: vi.fn().mockResolvedValue(undefined),
      markCallGoalPassed: vi.fn().mockResolvedValue(undefined),
      updateCampaignStatus: vi.fn().mockResolvedValue(undefined),
      markCampaignRunningIfActive: vi.fn().mockResolvedValue(true),
    } as unknown as ISarvamWebhookRepository;

    mockLogger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn().mockReturnThis(),
    } as unknown as Logger;

    useCase = new ProcessSarvamWebhookUseCase(
      mockCorrelationService,
      mockRepo,
      mockLogger,
      testSecret,
    );
  });

  describe("1. First Attempt Creation", () => {
    it("creates an initial aggregate Call row and sets attempt in callHistory", async () => {
      const result = await useCase.execute(basePayload);

      expect(result.status).toBe("SUCCESS");
      expect(result.callId).toBe(callId);
      expect(result.attemptId).toBe("attempt-uuid-001");

      expect(mockRepo.createAggregateCall).toHaveBeenCalledTimes(1);
      const createCallArg = vi.mocked(mockRepo.createAggregateCall).mock.calls[0][0];

      expect(createCallArg.tenantId).toBe(tenantId);
      expect(createCallArg.campaignId).toBe(campaignId);
      expect(createCallArg.batchId).toBe(batchId);
      expect(createCallArg.leadId).toBe(leadId);
      expect(createCallArg.provider).toBe("SARVAM");
      expect(createCallArg.status).toBe("COMPLETED");
      expect(createCallArg.sarvamAttemptId).toBe("attempt-uuid-001");
      expect(createCallArg.sarvamUserIdentifier).toBe(userIdentifier);
      expect(createCallArg.duration).toBe(45);
      expect(createCallArg.transcript).toContain("Agent: Hello Rohan");
      expect(createCallArg.transcript).toContain("User: Yes, I confirmed.");
      expect(createCallArg.extractionResult).toEqual({ payment_confirmed: "yes" });

      expect(createCallArg.callHistory).toHaveLength(1);
      const historyEntry = createCallArg.callHistory[0];
      expect(historyEntry.attempt_id).toBe("attempt-uuid-001");
      expect(historyEntry.connectivity_status).toBe("connected");
      expect(historyEntry.completion_status).toBe("completed");
      expect(historyEntry.status).toBe("COMPLETED");

      expect(mockRepo.updateLeadStatus).toHaveBeenCalledWith(leadId, "CALLED");
    });
  });

  describe("2. Subsequent Attempts & Multiple Attempts for One Lead", () => {
    it("creates a new Call row for each subsequent attempt with its own single-entry callHistory", async () => {
      // 1st attempt: busy with retry scheduled
      const attempt1: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-001",
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: "retry",
        failure_reason: "User busy",
        duration: null,
        interaction_transcript: null,
      };

      await useCase.execute(attempt1);

      expect(mockRepo.createAggregateCall).toHaveBeenCalledTimes(1);
      expect(inMemoryCall?.status).toBe("BUSY");
      expect(inMemoryLeadStatus).toBe("CALLING"); // Retrying, lead remains in calling

      // 2nd attempt: connected and completed
      const attempt2: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-002",
        retry_attempt: 1,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: null, // Terminal attempt
        duration: 52.4,
        interaction_transcript: [
          { role: "agent", en_text: "Hello again Rohan" },
          { role: "user", en_text: "Done" },
        ],
      };

      const result2 = await useCase.execute(attempt2);

      expect(result2.status).toBe("SUCCESS");
      expect(mockRepo.createAggregateCall).toHaveBeenCalledTimes(2);
      expect(mockRepo.updateAggregateCall).not.toHaveBeenCalled();

      expect(inMemoryCalls).toHaveLength(2);
      const [row1, row2] = inMemoryCalls;

      expect(row1.sarvamAttemptId).toBe("attempt-001");
      expect(row1.status).toBe("BUSY");
      expect(row1.reviewStatus).toBeNull();
      expect(row1.callHistory as SarvamAttemptHistoryEntry[]).toHaveLength(1);
      expect((row1.callHistory as SarvamAttemptHistoryEntry[])[0].retry_attempt).toBe(0);

      expect(row2.sarvamAttemptId).toBe("attempt-002");
      expect(row2.status).toBe("COMPLETED");
      expect(row2.duration).toBe(52);
      expect(row2.transcript).toContain("Hello again Rohan");
      expect(row2.reviewStatus).toBe("PENDING");
      expect(row2.callHistory as SarvamAttemptHistoryEntry[]).toHaveLength(1);
      expect((row2.callHistory as SarvamAttemptHistoryEntry[])[0].retry_attempt).toBe(1);

      // Terminal attempt transitions Lead to CALLED
      expect(inMemoryLeadStatus).toBe("CALLED");
    });

    it("creates 3 separate rows for busy -> no_answer -> connected with independent review status", async () => {
      await useCase.execute({
        ...basePayload,
        attempt_id: "att-1",
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: "retry",
        duration: 0,
        interaction_transcript: null,
        output_agent_variables: null,
      });
      await useCase.execute({
        ...basePayload,
        attempt_id: "att-2",
        retry_attempt: 1,
        connectivity_status: "no_answer",
        completion_status: "failed",
        next_action_status: "retry",
        duration: 0,
        interaction_transcript: null,
        output_agent_variables: null,
      });
      await useCase.execute({
        ...basePayload,
        attempt_id: "att-3",
        retry_attempt: 2,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: null,
        duration: 60,
      });

      expect(inMemoryCalls).toHaveLength(3);
      expect(inMemoryCalls.map((c) => c.status)).toEqual([
        "BUSY",
        "NO_ANSWER",
        "COMPLETED",
      ]);
      expect(inMemoryCalls.map((c) => c.reviewStatus)).toEqual([
        null,
        null,
        "PENDING",
      ]);
      expect(
        inMemoryCalls.map((c) => (c.callHistory as SarvamAttemptHistoryEntry[]).length),
      ).toEqual([1, 1, 1]);
      expect(
        inMemoryCalls.map((c) => (c.callHistory as SarvamAttemptHistoryEntry[])[0].retry_attempt + 1),
      ).toEqual([1, 2, 3]);
    });

    it("saves late older attempt as its own row without moving lead status backwards", async () => {
      await useCase.execute({
        ...basePayload,
        attempt_id: "att-newer",
        retry_attempt: 1,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: null,
        duration: 40,
      });
      expect(inMemoryLeadStatus).toBe("CALLED");

      await useCase.execute({
        ...basePayload,
        attempt_id: "att-older",
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: "retry",
        duration: 0,
        interaction_transcript: null,
      });

      expect(inMemoryCalls).toHaveLength(2);
      expect(inMemoryLeadStatus).toBe("CALLED");
    });

    it("ignores redelivery of an attempt_id stored only inside a legacy row's callHistory", async () => {
      inMemoryCalls.push({
        id: "legacy-call-1",
        tenantId,
        campaignId,
        batchId,
        leadId,
        provider: "SARVAM",
        status: "COMPLETED",
        sarvamAttemptId: "legacy-att-2",
        sarvamInteractionId: "legacy-int-2",
        sarvamUserIdentifier: userPhoneNumber,
        duration: 50,
        recording: null,
        transcript: "old",
        transcriptMessages: null,
        callHistory: [
          {
            attempt_id: "legacy-att-1",
            user_identifier: userPhoneNumber,
            retry_attempt: 0,
            connectivity_status: "busy",
            completion_status: "failed",
            timestamp: "2026-04-01T10:00:00Z",
            status: "BUSY",
          },
          {
            attempt_id: "legacy-att-2",
            user_identifier: userPhoneNumber,
            retry_attempt: 1,
            connectivity_status: "connected",
            completion_status: "completed",
            timestamp: "2026-04-01T10:05:00Z",
            status: "COMPLETED",
          },
        ],
        extractionResult: null,
        startedAt: null,
        endedAt: null,
        agentNumber: null,
      });

      const res = await useCase.execute({
        ...basePayload,
        attempt_id: "legacy-att-1",
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
      });

      expect(res.status).toBe("IDEMPOTENT_IGNORED");
      expect(mockRepo.createAggregateCall).not.toHaveBeenCalled();
    });

    it("queues each connected completed/partial attempt separately for review", async () => {
      await useCase.execute({
        ...basePayload,
        attempt_id: "att-partial",
        retry_attempt: 0,
        connectivity_status: "connected",
        completion_status: "partial",
        next_action_status: "short_duration_retry",
        duration: 5,
      });
      await useCase.execute({
        ...basePayload,
        attempt_id: "att-completed",
        retry_attempt: 1,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: null,
        duration: 45,
      });

      expect(inMemoryCalls).toHaveLength(2);
      expect(inMemoryCalls[0].reviewStatus).toBe("PENDING");
      expect(inMemoryCalls[1].reviewStatus).toBe("PENDING");
    });
  });

  describe("3. Idempotency & Concurrency Safety", () => {
    it("ignores duplicate deliveries with the same attempt_id without appending to history", async () => {
      await useCase.execute(basePayload);
      expect(mockRepo.createAggregateCall).toHaveBeenCalledTimes(1);

      // Redeliver exact same webhook payload
      const dupResult = await useCase.execute(basePayload);

      expect(dupResult.status).toBe("IDEMPOTENT_IGNORED");
      expect(dupResult.attemptId).toBe("attempt-uuid-001");
      expect(mockRepo.createAggregateCall).toHaveBeenCalledTimes(1);
      expect(mockRepo.updateAggregateCall).not.toHaveBeenCalled();

      const history = inMemoryCall?.callHistory as SarvamAttemptHistoryEntry[];
      expect(history).toHaveLength(1);
    });

    it("serializes execution using PostgreSQL advisory lock on (leadId, batchId)", async () => {
      await useCase.execute(basePayload);

      expect(mockRepo.executeInAdvisoryLock).toHaveBeenCalledWith(
        `sarvam-call:${leadId}:${batchId}`,
        expect.any(Function),
      );
    });
  });

  describe("4. Status & Disposition Mappings", () => {
    it("maps busy non-retryable attempt to CallStatus.BUSY and LeadStatus.BUSY", async () => {
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: null,
      };

      await useCase.execute(payload);

      expect(inMemoryCall?.status).toBe("BUSY");
      expect(inMemoryLeadStatus).toBe("BUSY");
    });

    it("maps no_answer non-retryable attempt to CallStatus.NO_ANSWER and LeadStatus.NO_ANSWER", async () => {
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        connectivity_status: "no_answer",
        completion_status: "failed",
        next_action_status: null,
      };

      await useCase.execute(payload);

      expect(inMemoryCall?.status).toBe("NO_ANSWER");
      expect(inMemoryLeadStatus).toBe("NO_ANSWER");
    });

    it("maps hyphenated no-answer non-retryable attempt to CallStatus.NO_ANSWER and LeadStatus.NO_ANSWER", async () => {
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        connectivity_status: "no-answer",
        completion_status: "failed",
        next_action_status: null,
      };

      await useCase.execute(payload);

      expect(inMemoryCall?.status).toBe("NO_ANSWER");
      expect(inMemoryLeadStatus).toBe("NO_ANSWER");
    });

    it("maps failed non-retryable attempt to CallStatus.FAILED and LeadStatus.FAILED", async () => {
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        connectivity_status: "failed",
        completion_status: "failed",
        next_action_status: null,
        failure_reason: "Carrier rejected call",
      };

      await useCase.execute(payload);

      expect(inMemoryCall?.status).toBe("FAILED");
      expect(inMemoryLeadStatus).toBe("FAILED");
      const history = inMemoryCall?.callHistory as SarvamAttemptHistoryEntry[];
      expect(history[0].failure_reason).toBe("Carrier rejected call");
    });

    it("keeps LeadStatus in CALLING when next_action_status indicates retryable state", async () => {
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        connectivity_status: "no_answer",
        completion_status: "failed",
        next_action_status: "reschedule",
      };

      await useCase.execute(payload);

      expect(inMemoryCall?.status).toBe("NO_ANSWER");
      expect(inMemoryLeadStatus).toBe("CALLING");
    });
  });

  describe("5. Missing Optional Fields & Attempt Row Isolation", () => {
    it("stores each attempt's own fields without overwriting the earlier attempt row", async () => {
      // 1st attempt: has full transcript & duration
      await useCase.execute(basePayload);
      expect(inMemoryCalls[0].transcript).toBeTruthy();
      expect(inMemoryCalls[0].duration).toBe(45);

      // 2nd attempt: incomplete or missing transcript/duration
      const partialPayload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-uuid-002",
        retry_attempt: 1,
        duration: null,
        interaction_transcript: null,
        output_agent_variables: null,
        next_action_status: null,
      };

      await useCase.execute(partialPayload);

      // Row 1 remains untouched with its own transcript & duration
      expect(inMemoryCalls).toHaveLength(2);
      expect(inMemoryCalls[0].transcript).toBeTruthy();
      expect(inMemoryCalls[0].duration).toBe(45);
      // Row 2 holds only its own fields
      expect(inMemoryCalls[1].transcript).toBeNull();
      expect(inMemoryCalls[1].duration).toBeNull();
    });
  });

  describe("6. Authentication & Validation", () => {
    it("rejects malformed payloads with 400 AppError", async () => {
      await expect(
        useCase.execute({ invalid: "payload" }),
      ).rejects.toThrow(AppError);
    });

    it("rejects unauthorized webhook when metadata secret and headers do not match", async () => {
      const unauthorizedPayload = {
        ...basePayload,
        metadata: { secret: "wrong-secret" },
      };

      await expect(
        useCase.execute(unauthorizedPayload),
      ).rejects.toThrow(UnauthorizedError);
    });

    it("accepts valid webhook via x-webhook-secret header even if metadata secret is absent", async () => {
      const noMetaPayload = {
        ...basePayload,
        metadata: null,
      };

      const result = await useCase.execute(noMetaPayload, {
        "x-webhook-secret": testSecret,
      });

      expect(result.status).toBe("SUCCESS");
    });

    it("accepts valid webhook via query secret even if metadata secret and headers are absent", async () => {
      const noMetaPayload = {
        ...basePayload,
        metadata: null,
      };

      const result = await useCase.execute(noMetaPayload, {}, { secret: testSecret });

      expect(result.status).toBe("SUCCESS");
    });

    it("rejects webhook when wrong query secret is provided", async () => {
      const noMetaPayload = {
        ...basePayload,
        metadata: null,
      };

      await expect(
        useCase.execute(noMetaPayload, {}, { secret: "wrong-secret" }),
      ).rejects.toThrow(UnauthorizedError);
    });

    it("accepts webhook with metadata: null and no secrets when database correlation succeeds", async () => {
      const noSecretPayload = {
        ...basePayload,
        metadata: null,
      };

      const result = await useCase.execute(noSecretPayload);

      expect(result.status).toBe("SUCCESS");
      expect(result.callId).toBe(callId);
    });

    it("rejects webhook with metadata: null and no secrets when database correlation fails", async () => {
      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        success: false,
        failure: {
          code: "UNKNOWN_CAMPAIGN",
          message: "No campaign found",
        },
      });

      const noSecretPayload = {
        ...basePayload,
        metadata: null,
      };

      await expect(useCase.execute(noSecretPayload)).rejects.toThrow(UnauthorizedError);
    });
  });

  describe("7. Correlation Rejection Handling", () => {
    it("acknowledges correlation rejections without throwing or creating calls", async () => {
      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        success: false,
        failure: {
          code: "UNKNOWN_CAMPAIGN",
          message: "No campaign found",
        },
      });

      const result = await useCase.execute(basePayload);

      expect(result.status).toBe("CORRELATION_REJECTED");
      expect(result.reason).toBe("No campaign found");
      expect(mockRepo.createAggregateCall).not.toHaveBeenCalled();
    });
  });

  describe("8. Campaign Status Lifecycle: DRAFT to RUNNING Transition", () => {
    it("transitions campaign from DRAFT to RUNNING on first valid call webhook event when call is connected", async () => {
      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        ...defaultCorrelationSuccess,
        data: {
          ...defaultCorrelationSuccess.data,
          campaign: {
            ...defaultCorrelationSuccess.data.campaign,
            status: "DRAFT" as any,
          },
        },
      });

      const result = await useCase.execute(basePayload);

      expect(result.status).toBe("SUCCESS");
      expect(mockRepo.markCampaignRunningIfActive).toHaveBeenCalledWith(campaignId);
    });

    it("transitions campaign from DRAFT to RUNNING on first valid call webhook event even when call outcome is failed", async () => {
      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        ...defaultCorrelationSuccess,
        data: {
          ...defaultCorrelationSuccess.data,
          campaign: {
            ...defaultCorrelationSuccess.data.campaign,
            status: "DRAFT" as any,
          },
        },
      });

      const failedPayload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-failed-001",
        completion_status: "failed",
        connectivity_status: "not_connected",
        failure_reason: "user_busy",
        duration: 0,
      };

      const result = await useCase.execute(failedPayload);

      expect(result.status).toBe("SUCCESS");
      expect(mockRepo.markCampaignRunningIfActive).toHaveBeenCalledWith(campaignId);
    });

    it("does not re-transition campaign if campaign is already in RUNNING status", async () => {
      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        ...defaultCorrelationSuccess,
        data: {
          ...defaultCorrelationSuccess.data,
          campaign: {
            ...defaultCorrelationSuccess.data.campaign,
            status: "RUNNING",
          },
        },
      });

      const result = await useCase.execute(basePayload);

      expect(result.status).toBe("SUCCESS");
      // updateCampaignStatus was not called for DRAFT transition
      expect(mockRepo.updateCampaignStatus).not.toHaveBeenCalled();
      expect(mockRepo.markCampaignRunningIfActive).not.toHaveBeenCalled();
    });

    it("leaves a finalized campaign terminal when the guarded start loses the race", async () => {
      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        ...defaultCorrelationSuccess,
        data: {
          ...defaultCorrelationSuccess.data,
          campaign: {
            ...defaultCorrelationSuccess.data.campaign,
            status: "DRAFT" as any,
          },
        },
      });
      vi.mocked(mockRepo.markCampaignRunningIfActive).mockResolvedValueOnce(false);

      const result = await useCase.execute(basePayload);

      expect(result.status).toBe("SUCCESS");
      expect(mockRepo.markCampaignRunningIfActive).toHaveBeenCalledWith(campaignId);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        "Ignored campaign start on finalized campaign",
        expect.objectContaining({
          action: "webhook.sarvam.campaign_start_ignored",
          campaignId,
        }),
      );
    });

    it("does not transition campaign on duplicate idempotent webhook event", async () => {
      // Simulate existing call already has this attempt_id in callHistory
      vi.mocked(mockRepo.findSarvamCallsForLeadBatch!).mockResolvedValueOnce([
        {
          id: callId,
          tenantId,
          campaignId,
          batchId,
          leadId,
          status: "COMPLETED",
          callHistory: [
            {
              attempt_id: basePayload.attempt_id,
              status: "COMPLETED",
            } as SarvamAttemptHistoryEntry,
          ],
        } as AggregateCallCandidate,
      ]);

      vi.mocked(mockCorrelationService.correlate).mockResolvedValueOnce({
        ...defaultCorrelationSuccess,
        data: {
          ...defaultCorrelationSuccess.data,
          campaign: {
            ...defaultCorrelationSuccess.data.campaign,
            status: "DRAFT" as any,
          },
        },
      });

      const result = await useCase.execute(basePayload);

      expect(result.status).toBe("IDEMPOTENT_IGNORED");
      expect(mockRepo.updateCampaignStatus).not.toHaveBeenCalled();
      expect(mockRepo.markCampaignRunningIfActive).not.toHaveBeenCalled();
    });
  });

  describe("Timestamp Fallbacks for Not-Connected Attempts", () => {
    it("falls back startedAt to executed_at while keeping endedAt null when start_datetime/end_datetime are null", async () => {
      const executedAt = "2026-04-01T11:22:33.000Z";
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-busy-no-start",
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: null,
        duration: null,
        executed_at: executedAt,
        start_datetime: null,
        end_datetime: null,
      };

      const result = await useCase.execute(payload);

      expect(result.status).toBe("SUCCESS");
      expect(inMemoryCall?.status).toBe("BUSY");
      expect(inMemoryCall?.startedAt).toEqual(new Date(executedAt));
      expect(inMemoryCall?.endedAt).toBeNull();
    });

    it("falls back startedAt to webhook receipt time when start_datetime and executed_at are missing", async () => {
      const before = Date.now();
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-no-answer-no-dates",
        connectivity_status: "no_answer",
        completion_status: "failed",
        next_action_status: null,
        duration: 0,
        executed_at: null,
        start_datetime: null,
        end_datetime: null,
      };

      const result = await useCase.execute(payload);
      const after = Date.now();

      expect(result.status).toBe("SUCCESS");
      expect(inMemoryCall?.status).toBe("NO_ANSWER");
      expect(inMemoryCall?.startedAt).toBeInstanceOf(Date);
      expect(inMemoryCall!.startedAt!.getTime()).toBeGreaterThanOrEqual(before);
      expect(inMemoryCall!.startedAt!.getTime()).toBeLessThanOrEqual(after);
      expect(inMemoryCall?.endedAt).toBeNull();
    });

    it("ignores invalid start_datetime strings and falls back cleanly to executed_at", async () => {
      const executedAt = "2026-04-02T08:15:00.000Z";
      const payload: SarvamWebhookAttemptPayload = {
        ...basePayload,
        attempt_id: "attempt-failed-invalid-start",
        connectivity_status: "failed",
        completion_status: "failed",
        next_action_status: null,
        duration: 0,
        executed_at: executedAt,
        start_datetime: "invalid-date",
        end_datetime: "invalid-end",
      };

      const result = await useCase.execute(payload);

      expect(result.status).toBe("SUCCESS");
      expect(inMemoryCall?.status).toBe("FAILED");
      expect(inMemoryCall?.startedAt).toEqual(new Date(executedAt));
      expect(inMemoryCall?.endedAt).toBeNull();
    });
  });
});
