import type {
  CallReviewEventRecord,
  CallReviewRepository,
} from "../../interfaces/call-review-repository.interface";
import { CallReviewNotFoundError } from "../../../domain/errors/call-review.errors";

export class ListCallReviewEventsUseCase {
  constructor(private readonly reviewRepo: CallReviewRepository) {}

  async execute(
    tenantId: string,
    callId: string,
  ): Promise<CallReviewEventRecord[]> {
    const call = await this.reviewRepo.findCallReviewSnapshot(tenantId, callId);
    if (!call) {
      throw new CallReviewNotFoundError();
    }

    return this.reviewRepo.listReviewEvents(tenantId, callId);
  }
}
