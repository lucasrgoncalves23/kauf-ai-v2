import { describe, it, expect } from "vitest";
import { titleCaseName } from "../app/lib/nameCase";

describe("titleCaseName", () => {
  it("capitalises each word", () => {
    expect(titleCaseName("helena duarte ramos")).toBe("Helena Duarte Ramos");
  });

  it("normalises all-caps input", () => {
    expect(titleCaseName("MARIA SILVA")).toBe("Maria Silva");
  });

  it("keeps Brazilian connectors lower-case after the first word", () => {
    expect(titleCaseName("maria de souza da silva")).toBe("Maria de Souza da Silva");
    expect(titleCaseName("joão dos santos e costa")).toBe("João dos Santos e Costa");
  });

  it("capitalises a connector when it opens the name", () => {
    expect(titleCaseName("da silva")).toBe("Da Silva");
  });

  it("capitalises after hyphens and apostrophes", () => {
    expect(titleCaseName("ana-clara d'avila")).toBe("Ana-Clara D'Avila");
  });

  it("preserves a trailing space typed mid-name", () => {
    expect(titleCaseName("helena ")).toBe("Helena ");
    expect(titleCaseName("helena  duarte")).toBe("Helena  Duarte");
  });

  it("handles empty input", () => {
    expect(titleCaseName("")).toBe("");
  });
});
