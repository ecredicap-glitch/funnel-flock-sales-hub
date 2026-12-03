import { describe, expect, it } from "vitest";
import { guessImportField, importConsent, importTags } from "@/lib/business-import";

describe("Importação de empresas", () => {
  it("mapeia title, empresa e razao_social como nome sem confundir place_id com telefone", () => {
    expect(["title", "empresa", "razao_social"].map(guessImportField)).toEqual(["name", "name", "name"]);
    expect(guessImportField("phone")).toBe("phone");
    expect(guessImportField("place_id")).toBeNull();
  });
  it("identifica e etiqueta uma lista do Maps sem duplicar etiquetas", () => {
    expect(importTags(["title", "phone", "address", "rating"], ["Auditoria - Google Maps"])).toEqual(["Auditoria - Google Maps"]);
  });
  it("não presume consentimento para telefone público", () => {
    expect(importConsent(false, "Google Maps", "2026-12-03T10:00:00Z")).toEqual({ opt_in: false, opt_in_source: null, opt_in_at: null });
  });
  it("exige origem e confirmação para registrar autorização", () => {
    expect(importConsent(true, "", "2026-12-03T10:00:00Z").opt_in).toBe(false);
    expect(importConsent(true, " formulário ", "2026-12-03T10:00:00Z")).toEqual({ opt_in: true, opt_in_source: "formulário", opt_in_at: "2026-12-03T10:00:00Z" });
  });
});