import { describe, expect, it } from "vitest";
import { hostPorts } from "@/pages/Docker";

describe("hostPorts", () => {
  it("garde les ports publiés sur le poste, sans doublon IPv4/IPv6", () => {
    expect(hostPorts("0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 0.0.0.0:3306->3306/tcp")).toEqual([3306, 8080]);
  });

  it("ignore les ports seulement exposés dans le conteneur", () => {
    expect(hostPorts("9000/tcp")).toEqual([]);
    expect(hostPorts("")).toEqual([]);
  });
});
