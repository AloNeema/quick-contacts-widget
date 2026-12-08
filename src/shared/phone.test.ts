import { describe, expect, it } from "vitest";
import { normalizeUsPhone, noteWithExtension, splitExtension } from "./phone";

describe("phone numbers with extensions", () => {
  it("reads the number and keeps the extension apart", () => {
    for (const raw of ["(555) 123-4567 x204", "555-123-4567 ext 204", "555.123.4567 ext. 204", "+1 555 123 4567 extension 204", "5551234567#204", "555-123-4567, 204"]) {
      expect(splitExtension(raw)).toEqual({ number: expect.any(String), ext: "204" });
      expect(normalizeUsPhone(raw)).toBe("+15551234567");
    }
    expect(splitExtension("(555) 123-4567")).toEqual({ number: "(555) 123-4567" });
    expect(normalizeUsPhone("+44 20 7946 0958")).toBe(""); // not a US number: still refused
  });

  it("keeps the extension in the note once", () => {
    expect(noteWithExtension(undefined, "Office", "555-123-4567 x204")).toBe("Office ext. 204");
    expect(noteWithExtension("Prefers text", "Cell", "555-123-4567 x9")).toBe("Prefers text\nCell ext. 9");
    expect(noteWithExtension("Office ext. 204", "Office", "555-123-4567 x204")).toBe("Office ext. 204");
    expect(noteWithExtension("Hi", "Office", "555-123-4567")).toBe("Hi");
  });
});
