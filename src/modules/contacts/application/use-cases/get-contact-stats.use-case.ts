import type { GetContactStatsInput } from "../dto/contact.dto";
import type {
  ContactRepository,
  ContactStatsResult,
} from "../interfaces/contact-repository.interface";

export class GetContactStatsUseCase {
  constructor(private readonly contactRepo: ContactRepository) {}

  async execute(input: GetContactStatsInput): Promise<ContactStatsResult> {
    return this.contactRepo.getStats(input.tenantId, input.campaignId);
  }
}
