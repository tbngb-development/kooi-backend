import type {
  CallReviewRepository,
  CampaignReviewCounts,
} from "../../interfaces/call-review-repository.interface";

export interface GetCampaignReviewCountsInput {
  tenantId: string;
  campaignId: string;
  currentUserId: string;
  batchId?: string;
}

export class GetCampaignReviewCountsUseCase {
  constructor(private readonly reviewRepo: CallReviewRepository) {}

  async execute(
    input: GetCampaignReviewCountsInput,
  ): Promise<CampaignReviewCounts> {
    return this.reviewRepo.getCampaignReviewCounts(
      input.tenantId,
      input.campaignId,
      input.currentUserId,
      input.batchId,
    );
  }
}
