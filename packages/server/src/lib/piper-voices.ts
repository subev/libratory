import { existsSync } from "node:fs";
import path from "node:path";

import { env } from "../env.ts";
import { DownloadTracker } from "./downloads.ts";
import { scriptPath } from "./paths.ts";
import { polishNarratorVoices, type PolishPiperId } from "./voice-catalog.ts";

const downloads = new DownloadTracker();

export function piperModelsDir(): string {
  return path.resolve(env.DATA_DIR, "piper-voices");
}

export function piperVoiceInstalled(id: PolishPiperId): boolean {
  const name = id.slice("pl-piper:".length);
  const model = path.join(piperModelsDir(), "pl", "pl_PL", name, "medium", `pl_PL-${name}-medium.onnx`);
  return existsSync(model) && existsSync(`${model}.json`);
}

export function piperVoiceStates() {
  return polishNarratorVoices.map(({ id }) => ({
    id,
    installed: piperVoiceInstalled(id),
    downloading: downloads.downloading(id),
    error: downloads.error(id),
  }));
}

export function startPiperVoiceDownload(id: PolishPiperId) {
  if (piperVoiceInstalled(id)) return { started: false };
  const python = path.join(env.PIPER_ENV_PATH, "python");
  if (!existsSync(python)) throw new Error("Piper is not installed");
  return downloads.start(id, python, [
    scriptPath("synthesize_piper_tts.py"), "--cache-only", "--voice", id.slice("pl-piper:".length), "--models-dir", piperModelsDir(),
  ]);
}
