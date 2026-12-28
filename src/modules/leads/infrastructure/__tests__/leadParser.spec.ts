import { describe, it, expect } from "vitest";
import { parseLeadBuffer } from "../leadParser";

describe("parseLeadBuffer with legacy company column", () => {
  it("still imports CSV files containing a company column and preserves it as a raw metadata field", () => {
    const csv = [
      "contact_number,customer_name,email,company",
      "+919876543210,Asha Rao,asha@example.com,Acme Realty",
    ].join("\n");

    const { rows, headerInfo } = parseLeadBuffer(
      Buffer.from(csv, "utf-8"),
      "leads.csv",
    );

    expect(headerInfo.hasContactNumber).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      phone: "+919876543210",
      name: "Asha",
      email: "asha@example.com",
      company: "Acme Realty",
    });
  });
});
