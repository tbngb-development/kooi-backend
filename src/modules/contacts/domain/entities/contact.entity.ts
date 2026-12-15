export interface ContactEntityData {
  id: string;
  tenantId: string;
  phone: string;
  name: string | null;
  doNotCall: boolean;
  dncReason: string | null;
  dncUpdatedAt: Date | null;
  dncUpdatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export class ContactEntity {
  constructor(private readonly data: ContactEntityData) {}

  get id(): string {
    return this.data.id;
  }

  get tenantId(): string {
    return this.data.tenantId;
  }

  get phone(): string {
    return this.data.phone;
  }

  get name(): string | null {
    return this.data.name;
  }

  get doNotCall(): boolean {
    return this.data.doNotCall;
  }

  get createdAt(): Date {
    return this.data.createdAt;
  }

  get updatedAt(): Date {
    return this.data.updatedAt;
  }

  toPrimitives(): ContactEntityData {
    return { ...this.data };
  }
}
