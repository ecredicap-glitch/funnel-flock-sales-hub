import { describe, expect, it } from "vitest";
import { formatReplyRate } from "@/lib/reply-rate";

describe("taxa de resposta do cockpit", () => {
  it("calcula 15% para 3 respondentes de 20 números com disparos enviados", () => {
    expect(formatReplyRate(20, 3)).toBe("15%");
  });
  it("calcula 80% quando 16 dos 20 números abordados respondem após o envio", () => {
    expect(formatReplyRate(20, 16)).toBe("80%");
  });

  it("não calcula taxa quando nenhum número foi abordado", () => {
    expect(formatReplyRate(0, 5)).toBe("—");
  });

  it("limita dados inconsistentes a 100% sem esconder o erro no valor absoluto", () => {
    expect(formatReplyRate(20, 22)).toBe("100%");
  });
});
