/**
 * Title-case a person's name as the doctor types it.
 *
 * - Each word starts with an upper-case letter, the rest is lower-case
 *   ("JOÃO da SILVA" -> "João da Silva").
 * - Brazilian connectors (de, da, do, dos, das, e) stay lower-case unless
 *   they are the first word ("Maria de Souza").
 * - Hyphenated and apostrophe-joined parts are capitalised too
 *   ("ana-clara" -> "Ana-Clara", "d'avila" -> "D'Avila").
 * - Spaces are preserved exactly, so a trailing space typed mid-name survives.
 */

const CONNECTORS = new Set(["de", "da", "do", "dos", "das", "e"]);

export function titleCaseName(input: string): string {
  let wordIndex = 0;
  // Split keeping separators (spaces) so spacing is preserved verbatim.
  return input
    .split(/(\s+)/)
    .map((token) => {
      if (/^\s+$/.test(token) || token === "") return token;
      const isFirstWord = wordIndex === 0;
      wordIndex += 1;
      const lower = token.toLocaleLowerCase("pt-BR");
      if (!isFirstWord && CONNECTORS.has(lower)) return lower;
      // Capitalise after start, hyphen or apostrophe.
      return lower.replace(/(^|[-'’])(\p{L})/gu, (_m, sep: string, letter: string) =>
        sep + letter.toLocaleUpperCase("pt-BR"),
      );
    })
    .join("");
}
