import { ContactNotFoundError } from "../../domain/errors/contact.errors";
import type { GetContactTimelineInput } from "../dto/contact.dto";
import type {
  ContactDrawerResult,
  ContactRepository,
} from "../interfaces/contact-repository.interface";

export class GetContactTimelineUseCase {
  constructor(private readonly contactRepo: ContactRepository) {}

  async execute(input: GetContactTimelineInput): Promise<ContactDrawerResult> {
    const result = await this.contactRepo.findByIdWithTimeline(
      input.tenantId,
      input.contactId,
      {
        page: input.page ?? 1,
        limit: input.limit ?? 10,
      },
    );

    if (!result) {
      throw new ContactNotFoundError();
    }

    return result;
  }
}
