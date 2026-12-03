import type { IPhoneNumberRepository } from "../interfaces/phone-number-repository.interface";
import type {
  UpdatePhoneNumberDto,
  PhoneNumberDetailDto,
} from "../dto/phone-number.dto";
import { NotFoundError } from "../../../../shared/errors";
import type { Logger } from "../../../../shared/logging/logger.interface";

import type { ChargePhoneNumberRentalsUseCase } from "./charge-phone-number-rentals.use-case";

export class UpdatePhoneNumberUseCase {
  constructor(
    private readonly repo: IPhoneNumberRepository,
    private readonly logger?: Logger,
    private readonly chargeRentals?: ChargePhoneNumberRentalsUseCase,
  ) {}

  async execute(
    id: string,
    dto: UpdatePhoneNumberDto,
  ): Promise<PhoneNumberDetailDto> {
    const existing = await this.repo.findById(id);
    if (!existing) {
      throw new NotFoundError(`Phone number with ID "${id}" not found`);
    }

    const updated = await this.repo.update(id, dto);

    this.logger?.info("Updated phone number settings", {
      action: "phone_number.update",
      id,
      status: updated.status,
      capabilities: updated.capabilities,
      provider: updated.provider,
    });

    if (
      this.chargeRentals &&
      updated.tenantId &&
      updated.status === "ACTIVE" &&
      updated.monthlyRentalPaisa > 0
    ) {
      const charged = await this.chargeRentals.chargeSingleIfDue({
        phoneNumberId: updated.id,
        tenantId: updated.tenantId,
      });
      if (charged) return charged;
    }

    return updated;
  }
}
