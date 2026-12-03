import { describe, expect, it } from "vitest";
import { emptyRequest, exportCollection, fromCurl, importCollection, missingVars, resolve, sanitize, toCurl, type ApiRequest } from "@/lib/apiclient";

const base = (): ApiRequest => ({ ...emptyRequest(), method: "POST", url: "{{base}}/users", headers: [{ key: "X-Trace", value: "{{trace}}", enabled: true }], body: { type: "json", text: '{"id":"{{id}}"}' }, auth: { type: "bearer", token: "{{token}}" } });

describe("API Client", () => {
  it("substitue les variables d'environnement", () => {
    const vars = [{ key: "base", value: "http://localhost:8080", enabled: true }, { key: "id", value: "7", enabled: true }, { key: "token", value: "t0k", enabled: true }];
    const r = resolve(base(), vars);
    expect(r.url).toBe("http://localhost:8080/users");
    expect(r.body).toEqual({ type: "json", text: '{"id":"7"}' });
    expect(r.auth).toEqual({ type: "bearer", token: "t0k" });
    expect(missingVars(base(), vars)).toEqual(["trace"]);
  });

  it("exporte en cURL en masquant les secrets par défaut", () => {
    const r = resolve(base(), [{ key: "base", value: "http://x", enabled: true }, { key: "token", value: "SECRET", enabled: true }]);
    const c = toCurl(r);
    expect(c).toContain("-X POST");
    expect(c).toContain("'Authorization: Bearer ***'");
    expect(c).not.toContain("SECRET");
    expect(toCurl(r, true)).toContain("Bearer SECRET");
  });

  it("importe une commande cURL (méthode, en-têtes, JSON, query, bearer)", () => {
    const r = fromCurl(`curl -X PUT 'https://api.exemple.fr/v1/items?page=2' \\\n  -H 'Authorization: Bearer abc' -H "Accept: application/json" \\\n  --data-raw '{"nom":"Zoé"}'`);
    expect(r.method).toBe("PUT");
    expect(r.url).toBe("https://api.exemple.fr/v1/items");
    expect(r.query).toEqual([{ key: "page", value: "2", enabled: true }]);
    expect(r.auth).toEqual({ type: "bearer", token: "abc" });
    expect(r.headers).toEqual([{ key: "Accept", value: "application/json", enabled: true }]);
    expect(r.body).toEqual({ type: "json", text: '{"nom":"Zoé"}' });
    expect(fromCurl("curl -d 'a=1' http://x").method).toBe("POST");
    expect(() => fromCurl("wget http://x")).toThrow();
  });

  it("aller-retour cURL", () => {
    const r = { ...emptyRequest(), method: "DELETE", url: "https://h/x", headers: [{ key: "X-A", value: "it's", enabled: true }] };
    const back = fromCurl(toCurl(r));
    expect(back.method).toBe("DELETE");
    expect(back.headers[0]!.value).toBe("it's");
  });

  it("masque les secrets à l'export de collection", () => {
    const req = { ...base(), auth: { type: "basic" as const, username: "u", password: "pw" }, headers: [{ key: "Cookie", value: "s=1", enabled: true }, { key: "Accept", value: "*/*", enabled: true }] };
    const s = sanitize(req);
    expect(s.auth).toEqual({ type: "basic", username: "u", password: "***" });
    expect(s.headers.map((h) => h.value)).toEqual(["***", "*/*"]);
    const json = exportCollection({ name: "c", requests: [req] }, [{ name: "dev", vars: [{ key: "api_token", value: "zzz", enabled: true }, { key: "base", value: "http://x", enabled: true }] }]);
    expect(json).not.toContain("pw");
    expect(json).not.toContain("zzz");
    expect(json).toContain("http://x");
    const back = importCollection(json);
    expect(back.collection.requests).toHaveLength(1);
  });

  it("importe une collection Postman", () => {
    const pm = { info: { name: "P" }, item: [{ name: "dossier", item: [{ name: "liste", request: { method: "get", url: { raw: "{{base}}/a" }, header: [{ key: "Accept", value: "json" }] } }] }] };
    const r = importCollection(JSON.stringify(pm));
    expect(r.collection.name).toBe("P");
    expect(r.collection.requests[0]).toMatchObject({ name: "liste", method: "GET", url: "{{base}}/a" });
  });
});
