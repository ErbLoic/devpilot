import { describe, expect, it } from "vitest";
import * as dt from "@/lib/devtools";

describe("Dev Tools", () => {
  it("JSON : format, minify, validation, YAML", () => {
    expect(dt.formatJson('{"a":1,"b":[1,2]}')).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}');
    expect(dt.minifyJson('{ "a" : 1 }')).toBe('{"a":1}');
    expect(dt.validateJson("{x}").ok).toBe(false);
    expect(dt.jsonToYaml('{"a":{"b":true}}')).toBe("a:\n  b: true\n");
    expect(JSON.parse(dt.yamlToJson("a:\n  - 1\n  - 2\n"))).toEqual({ a: [1, 2] });
  });

  it("XML et SQL", () => {
    expect(dt.formatXml("<a><b x=\"1\">t</b><c/></a>")).toBe('<a>\n  <b x="1">t</b>\n  <c/>\n</a>');
    expect(() => dt.formatXml("<a>")).toThrow();
    expect(dt.formatSql("select id, nom from users where a = 1 and b = 2")).toBe("SELECT id,\n  nom\nFROM users\nWHERE a = 1\n  AND b = 2");
  });

  it("Base64 avec accents et JWT", () => {
    expect(dt.base64Decode(dt.base64Encode("Été à Paris"))).toBe("Été à Paris");
    const payload = dt.base64Encode(JSON.stringify({ sub: "42", exp: 1 })).replace(/=+$/, "");
    const jwt = `${dt.base64Encode('{"alg":"HS256"}')}.${payload}.signature`;
    const d = dt.decodeJwt(jwt);
    expect(d.payload.sub).toBe("42");
    expect(d.expired).toBe(true);
    expect(() => dt.decodeJwt("abc")).toThrow();
  });

  it("hash SHA-256", async () => {
    expect(await dt.hash("SHA-256", "abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("mot de passe : longueur et jeux de caractères", () => {
    const p = dt.generatePassword(24, { upper: true, lower: true, digits: true, symbols: false });
    expect(p).toHaveLength(24);
    expect(/[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p)).toBe(true);
    expect(() => dt.generatePassword(8, { upper: false, lower: false, digits: false, symbols: false })).toThrow();
  });

  it("regex, timestamp, couleurs, permissions", () => {
    expect(dt.testRegex("(\\d+)-(\\d+)", "", "a 1-2 b 30-4")).toEqual([{ match: "1-2", index: 2, groups: ["1", "2"] }, { match: "30-4", index: 8, groups: ["30", "4"] }]);
    expect(dt.convertTimestamp("0").iso).toBe("1970-01-01T00:00:00.000Z");
    expect(dt.convertTimestamp("1700000000000").unix).toBe(1700000000);
    expect(dt.hexToRgb("#f80")).toEqual([255, 136, 0]);
    expect(dt.rgbToHex(255, 136, 0)).toBe("#ff8800");
    expect(dt.rgbToHsl(255, 0, 0)).toEqual([0, 100, 50]);
    expect(dt.octalToSymbolic("755")).toBe("rwxr-xr-x");
    expect(dt.symbolicToOctal("rw-r--r--")).toBe("644");
  });

  it(".env, diff texte, cron, CSV", () => {
    expect(dt.compareEnv("A=1\nB=2\n# c\nC=3", "A=1\nB=9\nD=4")).toEqual({ onlyA: ["C"], onlyB: ["D"], different: ["B"] });
    expect(dt.textDiff("a\nb\nc", "a\nx\nc")).toEqual([{ op: " ", text: "a" }, { op: "-", text: "b" }, { op: "+", text: "x" }, { op: " ", text: "c" }]);
    expect(dt.describeCron("*/15 9-18 * * 1-5")).toEqual(["toutes les 15 unités de minute", "heure de 9 à 18", "chaque jour du mois", "chaque mois", "jour de la semaine de lundi à vendredi"]);
    expect(dt.parseCsv('a,b\n"x, y","z""q"\n')).toEqual([["a", "b"], ["x, y", 'z"q']]);
  });
});
