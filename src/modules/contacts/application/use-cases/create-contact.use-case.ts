import {
  isValidE164,
  normalizePhoneNumber,
} from "../../../leads/domain/rules/phone.rules";
import { InvalidContactPhoneError } from "../../domain/errors/contact.errors";
import type { CreateContactInput } from "../dto/contact.dto";
import type {
  ContactCardItem,
  ContactRepository,
} from "../interfaces/contact-repository.interface";

export class CreateContactUseCase {
  constructor(private readonly contactRepo: ContactRepository) {}

  async execute(input: CreateContactInput): Promise<ContactCardItem> {
    const normalizedPhone = normalizePhoneNumber(input.phone.trim());
    if (!isValidE164(normalizedPhone)) {
      throw new InvalidContactPhoneError();
    }

    const trimmedName = input.name?.trim();
    const cleanedName = trimmedName && trimmedName.length > 0 ? trimmedName : null;
    const doNotCall = Boolean(input.doNotCall);

    return this.contactRepo.create({
      tenantId: input.tenantId,
      phone: normalizedPhone,
      name: cleanedName,
      doNotCall,
      dncReason: doNotCall ? "Added with Do Not Call flag" : null,
      dncUpdatedAt: doNotCall ? new Date() : null,
      dncUpdatedBy: doNotCall ? (input.createdByUserId ?? null) : null,
    });
  }
}
