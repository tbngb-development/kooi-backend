import type { ListContactsInput } from "../dto/contact.dto";
import type {
  ContactRepository,
  PaginatedContactsResult,
} from "../interfaces/contact-repository.interface";

export class ListContactsUseCase {
  constructor(private readonly contactRepo: ContactRepository) {}

  async execute(input: ListContactsInput): Promise<PaginatedContactsResult> {
    return this.contactRepo.list(input.tenantId, {
      campaignId: input.campaignId,
      source: input.source,
      status: input.status,
      search: input.search,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      sortBy: input.sortBy,
      sortOrder: input.sortOrder,
      page: input.page,
      limit: input.limit,
    });
  }
}
