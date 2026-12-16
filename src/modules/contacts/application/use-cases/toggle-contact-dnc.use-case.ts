import { ContactNotFoundError } from "../../domain/errors/contact.errors";
import type { ToggleContactDncInput } from "../dto/contact.dto";
import type {
  ContactDrawerResult,
  ContactRepository,
} from "../interfaces/contact-repository.interface";

export class ToggleContactDncUseCase {
  constructor(private readonly contactRepo: ContactRepository) {}

  async execute(input: ToggleContactDncInput): Promise<ContactDrawerResult> {
    const cleanedReason = input.reason?.trim();
    const reason =
      cleanedReason && cleanedReason.length > 0
        ? cleanedReason
        : input.doNotCall
          ? "Marked Do Not Call from Contacts drawer"
          : "Removed Do Not Call from Contacts drawer";

    const updated = await this.contactRepo.updateDnc(
      input.tenantId,
      input.contactId,
      {
        doNotCall: input.doNotCall,
        reason,
        updatedByUserId: input.updatedByUserId,
      },
    );

    if (!updated) {
      throw new ContactNotFoundError();
    }

    return updated;
  }
}
