import { PrismaContactRepository } from "./infrastructure/repositories/prisma-contact.repository";
import { ListContactsUseCase } from "./application/use-cases/list-contacts.use-case";
import { GetContactTimelineUseCase } from "./application/use-cases/get-contact-timeline.use-case";
import { GetContactStatsUseCase } from "./application/use-cases/get-contact-stats.use-case";
import { CreateContactUseCase } from "./application/use-cases/create-contact.use-case";
import { ToggleContactDncUseCase } from "./application/use-cases/toggle-contact-dnc.use-case";
import { UpdateContactNameUseCase } from "./application/use-cases/update-contact-name.use-case";
import { TenantContactsController } from "./presentation/tenant-contact.controller";
import { AdminContactsController } from "./presentation/admin-contacts.controller";

export interface ContactsModule {
  tenantController: TenantContactsController;
  adminController: AdminContactsController;
}

export function buildContactsModule(): ContactsModule {
  const repo = new PrismaContactRepository();
  const listContacts = new ListContactsUseCase(repo);
  const getContactTimeline = new GetContactTimelineUseCase(repo);
  const getContactStats = new GetContactStatsUseCase(repo);
  const createContact = new CreateContactUseCase(repo);
  const toggleContactDnc = new ToggleContactDncUseCase(repo);
  const updateContactName = new UpdateContactNameUseCase(repo);

  return {
    tenantController: new TenantContactsController(
      listContacts,
      getContactTimeline,
      getContactStats,
      createContact,
      toggleContactDnc,
      updateContactName,
    ),
    adminController: new AdminContactsController(
      listContacts,
      getContactTimeline,
      getContactStats,
      createContact,
      toggleContactDnc,
      updateContactName,
    ),
  };
}
