import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { scriptPath } from "./paths.ts";

// pl_speech.py is standard library only, so any python3 runs it
function speakable(text: string): string {
  const program = `
import json, sys
sys.path.insert(0, ${JSON.stringify(scriptPath(""))})
from pl_speech import speakable
print(json.dumps(speakable(json.load(sys.stdin))))
`;
  const run = spawnSync("python3", ["-c", program], { input: JSON.stringify(text), encoding: "utf-8" });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout) as string;
}

describe("pl_speech.speakable", () => {
  it("expands abbreviations espeak would read letter by letter", () => {
    expect(speakable("Widział np. kota i inne zwierzęta, np. psa.")).toBe("Widział na przykład kota i inne zwierzęta, na przykład psa.");
    expect(speakable("Ulica Marszałkowska 1, ul. Długa 2, prof. Nowak, dr Kowalska.")).toBe(
      "Ulica Marszałkowska 1, ulica Długa 2, profesor Nowak, doktor Kowalska.",
    );
    expect(speakable("Kupił chleb, mleko itd. Potem wrócił.")).toBe("Kupił chleb, mleko i tak dalej. Potem wrócił.");
    expect(speakable("Kupił chleb, mleko itd. i wyszedł.")).toBe("Kupił chleb, mleko i tak dalej i wyszedł.");
  });

  it("spells money out in the noun's Polish paucal forms", () => {
    expect(speakable("1 zł, 2 zł, 5 zł, 22 zł, 12 zł, 11 zł")).toBe("1 złoty, 2 złote, 5 złotych, 22 złote, 12 złotych, 11 złotych");
    expect(speakable("Kosztowało 12,50 zł.")).toBe("Kosztowało 12 złotych 50 groszy.");
    expect(speakable("100 PLN")).toBe("100 złotych");
    expect(speakable("21 zł, 101 PLN, 112 zł, 122 zł")).toBe("21 złotych, 101 złotych, 112 złotych, 122 złote");
    expect(speakable("12,5 zł, 12,05 zł, 1,01 PLN, 2,21 zł")).toBe(
      "12 złotych 50 groszy, 12 złotych 5 groszy, 1 złoty 1 grosz, 2 złote 21 groszy",
    );
    expect(speakable("1 001,00 zł")).toBe("1001 złotych");
    expect(speakable("2,5 tys. zł i 5 mln PLN")).toBe("2500 złotych i 5000000 złotych");
  });

  it("spells the percent sign out and leaves the digits to espeak", () => {
    expect(speakable("Wzrost o 50% i 7 %")).toBe("Wzrost o 50 procent i 7 procent");
    expect(speakable("Wzrost o 5 proc. Potem spadek.")).toBe("Wzrost o 5 procent. Potem spadek.");
    expect(speakable("12 marca 2026 r.")).toBe("12 marca 2026 roku.");
  });
});
