import { expect, it } from "vitest";
import { csvCell } from "@/lib/audit-export";
it("protege fórmulas e preserva aspas e separadores no relatório", () => {
  expect(csvCell("=1+1")).toBe('"\'=1+1"');
  expect(csvCell('Empresa "A"; Belém')).toBe('"Empresa ""A""; Belém"');
});