import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { env } from "../env.ts";
import { piperModelsDir, piperVoiceInstalled, startPiperVoiceDownload } from "./piper-voices.ts";
import { scriptPath } from "./paths.ts";

function downloads(...args: string[]) {
  const script = `
import json, runpy, sys, types
calls = []
def download(repo, filename, revision, **kwargs):
    calls.append((filename, revision))
    return filename
sys.modules["huggingface_hub"] = types.SimpleNamespace(hf_hub_download=download)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
print(json.dumps(calls))
`;
  const run = spawnSync("python3", ["-c", script, scriptPath("synthesize_piper_tts.py"), "--cache-only", ...args], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "") as [string, string][];
}

describe("Piper downloads", () => {
  it("keeps the existing Dimitar files and revision on setup and container startup", () => {
    const stem = "bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium";
    const revision = "6249c8a9178e606f0de19227d5426e5dfaf9fc9e";
    expect(downloads()).toEqual([[`${stem}.onnx.json`, revision], [`${stem}.onnx`, revision]]);
  });

  it.each(["gosia", "darkman"])("requests only the retrained %s voice when selected", (name) => {
    const stem = `pl/pl_PL/${name}/medium/pl_PL-${name}-medium`;
    const revision = "6992629d6fdfcf57cbf19cae34e747a532a390f6";
    const dir = mkdtempSync(path.join(tmpdir(), "piper-download-"));
    try {
      expect(downloads("--voice", name, "--models-dir", dir)).toEqual([
        [`${stem}.onnx.json`, revision],
        [`${stem}.onnx`, revision],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("requires both files, and installing one voice leaves the other unavailable", () => {
    const previous = env.DATA_DIR;
    env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "piper-voices-"));
    try {
      const dir = path.join(piperModelsDir(), "pl", "pl_PL", "gosia", "medium");
      mkdirSync(dir, { recursive: true });
      const model = path.join(dir, "pl_PL-gosia-medium.onnx");
      writeFileSync(`${model}.json`, "{}");
      expect(piperVoiceInstalled("pl-piper:gosia")).toBe(false);
      writeFileSync(model, "weights");
      expect(piperVoiceInstalled("pl-piper:gosia")).toBe(true);
      expect(piperVoiceInstalled("pl-piper:darkman")).toBe(false);
      expect(startPiperVoiceDownload("pl-piper:gosia")).toEqual({ started: false });
      expect(downloads("--voice", "gosia", "--models-dir", piperModelsDir())).toEqual([]);
    } finally {
      rmSync(env.DATA_DIR, { recursive: true, force: true });
      env.DATA_DIR = previous;
    }
  });
});
