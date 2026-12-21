import { ContactNotFoundError } from "../../domain/errors/contact.errors";
import { cleanContactName } from "../../infrastructure/contact-sync.helper";
import type { UpdateContactNameInput } from "../dto/contact.dto";
import type {
  ContactDrawerResult,
  ContactRepository,
} from "../interfaces/contact-repository.interface";

export class UpdateContactNameUseCase {
  constructor(private readonly contactRepo: ContactRepository) {}

  async execute(input: UpdateContactNameInput): Promise<ContactDrawerResult> {
    const cleanedName = cleanContactName(input.name);
    const updated = await this.contactRepo.updateName(
      input.tenantId,
      input.contactId,
      cleanedName,
    );

    if (!updated) {
      throw new ContactNotFoundError();
    }

    return updated;
  }
}
