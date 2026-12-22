import { describe, expect, it } from "vitest";

import { telefoneDoDestino } from "@/lib/messaging/telefone-do-destino";

const ficha = { phoneNumber: "+5511900000001", waLid: "123456" };

describe("telefoneDoDestino — o número que a lista de teste confere é o que recebe", () => {
  it("chat de telefone: o número do chat, não o principal da ficha", () => {
    expect(telefoneDoDestino("5511900000002@c.us", ficha)).toBe("+5511900000002");
    expect(telefoneDoDestino("5511900000002@s.whatsapp.net", ficha)).toBe("+5511900000002");
  });
  it("@lid da própria ficha vale o principal; @lid de outro não libera", () => {
    expect(telefoneDoDestino("123456@lid", ficha)).toBe("+5511900000001");
    expect(telefoneDoDestino("999@lid", ficha)).toBeNull();
    expect(telefoneDoDestino("999@lid", { phoneNumber: "+55", waLid: null })).toBeNull();
  });
  it("grupo não tem telefone de destino", () => {
    expect(telefoneDoDestino("123@g.us", ficha)).toBeNull();
  });
});
