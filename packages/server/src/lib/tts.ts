import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { env } from "../env.ts";
import { chunkTextForTts, SENTENCE_CHUNKS } from "./tts-chunks.ts";
import { dropStaleChunks } from "./chunk-previews.ts";
import { synthesize as kokoroSynthesize, KokoroAbortedError } from "./kokoro.ts";
import { resolveSayVoice } from "./say-voices.ts";
import { cartesiaSynthesize, CartesiaAbortedError, findCartesiaVoice } from "./cartesia.ts";
import { elevenlabsSynthesize, ElevenLabsAbortedError, findElevenLabsVoice } from "./elevenlabs.ts";
import { POCKET_SCRIPT, parsePocketVoice, pocketLanguageArgs, pocketPython, resolvePocketVoiceArg } from "./pocket.ts";
import { scriptPath } from "./paths.ts";
import { ENGINE_PREFIXES, loudkitVoiceLanguage, type LocalEngine } from "./voice-catalog.ts";

const CONDA_BIN = env.CONDA_ENV_PATH;
const BG_MMS_SCRIPT = scriptPath("synthesize_mms_tts.py");
const SAY_SCRIPT = scriptPath("synthesize_say_tts.py");
const BGTTS_SCRIPT = scriptPath("synthesize_bgtts.py");
const PIPER_SCRIPT = scriptPath("synthesize_piper_tts.py");
const LOUDKIT_SCRIPT = scriptPath("synthesize_loudkit.py");

// Read on every call, not cached: building a venv with setup must show up without a restart.
export function installedLocalEngines(): Record<LocalEngine, boolean> {
  return {
    piper: existsSync(path.join(env.PIPER_ENV_PATH, "python")),
    // .installing stays until scripts/install_bgtts.sh finishes, so a half-built venv is not a voice
    bgtts: existsSync(path.join(env.BGTTS_ENV_PATH, "python")) && !existsSync(path.join(env.BGTTS_ENV_PATH, "..", ".installing")),
    loudkit: existsSync(path.join(env.LOUDKIT_ENV_PATH, "python")) && !existsSync(path.join(env.LOUDKIT_ENV_PATH, "..", ".installing")),
    pocket: existsSync(path.join(env.POCKET_ENV_PATH, "python")),
  };
}

type LogFn = (message: string) => Promise<void>;
type ProgressFn = (chunk: number, totalChunks: number) => Promise<void>;

type SynthesizeOptions = {
  inputText: string;
  outputPath: string;
  voice: string;
  speed: number;
  chunkPreviewDir?: string | null;
  chunkPreviewUrlBase?: string | null;
  log?: LogFn;
  onProgress?: ProgressFn;
  signal?: AbortSignal;
};

type ParsedTtsVoice = {
  engine: "kokoro" | "bg-mms" | "bg-bgtts" | "piper" | "say" | "cartesia" | "elevenlabs" | "pocket" | "loudkit";
  voice: string;
  raw: string;
};

const noopLog: LogFn = async () => {};
const noopProgress: ProgressFn = async () => {};

const ENGLISH_PREVIEW_TEXT = "The quick brown fox jumps over the lazy dog. A wonderful serenity has taken possession of my entire soul, like these sweet mornings of spring which I enjoy with my whole heart.";
const BULGARIAN_PREVIEW_TEXT = "В тиха пролетна утрин светът изглеждаше мек и ясен, а гласът на разказвача трябваше да носи спокойствие, ритъм и увереност през всяка страница.";

// A preview that reads English in a German voice tells you nothing about how German will sound —
// and sounds plausible enough to be mistaken for working. One sentence per language instead.
const PREVIEW_TEXT_BY_LANGUAGE: Record<string, string> = {
  en: ENGLISH_PREVIEW_TEXT,
  bg: BULGARIAN_PREVIEW_TEXT,
  de: "Eine wunderbare Heiterkeit hat meine ganze Seele eingenommen, gleich den süßen Frühlingsmorgen, die ich mit ganzem Herzen genieße.",
  es: "Una maravillosa serenidad se ha apoderado de mi alma entera, como estas dulces mañanas de primavera que disfruto con todo el corazón.",
  fr: "Une merveilleuse sérénité s'est emparée de mon âme entière, comme ces douces matinées de printemps dont je jouis de tout mon cœur.",
  it: "Una meravigliosa serenità si è impossessata della mia anima intera, come queste dolci mattine di primavera che godo con tutto il cuore.",
  pt: "Uma serenidade maravilhosa apoderou-se de toda a minha alma, como estas doces manhãs de primavera que desfruto de todo o coração.",
  hi: "एक अद्भुत शांति ने मेरी पूरी आत्मा को अपने वश में कर लिया है, इन मीठी वसंत सुबहों की तरह जिनका मैं पूरे मन से आनंद लेता हूँ।",
  zh: "一种奇妙的宁静占据了我的整个灵魂，就像我全心享受的这些甜美的春日清晨。",
};

// Languages added after the cache key existed. Outside the hash so that adding one does not throw
// away every cached preview, a cloud voice's included, which costs credits to make again; editing
// one of these needs a bump of the key by hand.
const ADDED_PREVIEW_TEXT_BY_LANGUAGE: Record<string, string> = {
  pl: "Cudowny spokój ogarnął całą moją duszę, jak te słodkie wiosenne poranki, którymi cieszę się całym sercem.",
  nl: "Een wonderbare rust heeft bezit genomen van mijn hele ziel, zoals deze zoete lentemorgens die ik met heel mijn hart geniet.",
  sv: "En underbar sinnesro har tagit hela min själ i besittning, liksom dessa ljuva vårmorgnar som jag njuter av av hela mitt hjärta.",
  da: "En vidunderlig ro har taget hele min sjæl i besiddelse, ligesom disse søde forårsmorgener, som jeg nyder af hele mit hjerte.",
};

// Kokoro encodes the language in the voice prefix: a/b English, e Spanish, f French, h Hindi,
// i Italian, p Portuguese, z Mandarin.
const KOKORO_LANGUAGE_BY_PREFIX: Record<string, string> = {
  a: "en", b: "en", e: "es", f: "fr", h: "hi", i: "it", p: "pt", z: "zh",
};

// Previews are cached on disk by voice id, so editing any string above would otherwise be invisible
// forever. Stamping the key means old files stop being read; sweepStalePreviews deletes them.
export const PREVIEW_TEXT_VERSION = createHash("sha1")
  .update(JSON.stringify(PREVIEW_TEXT_BY_LANGUAGE))
  .digest("hex")
  .slice(0, 8);

export function previewFileBase(voice: string, language: string | null = null): string {
  return `${encodeURIComponent(voice)}${language ? `.${language}` : ""}-${PREVIEW_TEXT_VERSION}`;
}

// A preview in a language other than the voice's own is only asked for where the voice reads it
// without being made for it — today, ElevenLabs. Every other engine reads one language per voice.
export function previewLanguageFor(voice: string, requested: string | undefined): string | null {
  if (!requested || !(requested in PREVIEW_TEXT_BY_LANGUAGE)) return null;
  return parseTtsVoice(voice).engine === "elevenlabs" ? requested : null;
}

function previewTextFor(languageCode: string): string {
  return PREVIEW_TEXT_BY_LANGUAGE[languageCode] ?? ADDED_PREVIEW_TEXT_BY_LANGUAGE[languageCode] ?? ENGLISH_PREVIEW_TEXT;
}

// Auditioning a voice on a metered engine spends the credits the book needs, and a free ElevenLabs
// month is about ten minutes of audio in total. One sentence is enough to judge a narrator. loudkit
// takes it too: it speaks at ~3x realtime after a 2 s model load, so the second sentence was the
// larger half of every preview's wait.
function firstSentence(text: string): string {
  return text.match(/^[^.!?]*[.!?]/)?.[0] ?? text;
}
const BG_MMS_VOICES = new Set(["bul"]);
const BG_BGTTS_VOICES = new Set(["female", "male", "male2"]);
// Piper serves several languages; the id prefix carries the language and the voice allow-list
const PIPER_LANGUAGES: [prefix: string, language: string, voices: Set<string>][] = [
  ["bg-piper:", "bg", new Set(["dimitar"])],
  ["pl-piper:", "pl", new Set(["gosia", "darkman"])],
];
// Installed system voices are discovered at synthesis time; ids only need to be safe slugs
const SAY_VOICE_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
// Cartesia voice ids are UUIDs from the live library
const CARTESIA_VOICE_PATTERN = /^[A-Za-z0-9_-]{6,}$/;
// ElevenLabs voice ids are 20-character alphanumeric handles
const ELEVENLABS_VOICE_PATTERN = /^[A-Za-z0-9]{16,}$/;
// macOS `say` default speaking rate, scaled by the user's speed multiplier
const SAY_BASE_RATE_WPM = 175;
const KOKORO_VOICE_PATTERN = /^[a-z]{2}_[a-z]+$/;

export class TtsAbortedError extends Error {
  constructor() {
    super("TTS synthesis aborted");
    this.name = "TtsAbortedError";
  }
}

// Voices that were removed, named so a book still set to one says what to pick instead of
// "unsupported". Their recordings stay; only new synthesis is refused.
const RETIRED_VOICES: Record<string, string> = {
  "bg-mlx:": "BG-TTS V5 (bg-mlx) was retired on 2026-10-06 — pick a BgTTS-38M voice for Bulgarian",
  "kugel:": "KugelAudio was retired on 2026-10-06 — pick a voice in the book's language",
};

export function parseTtsVoice(rawVoice: string): ParsedTtsVoice {
  const retired = Object.entries(RETIRED_VOICES).find(([prefix]) => rawVoice.startsWith(prefix));
  if (retired) throw new Error(retired[1]);

  if (rawVoice.startsWith("kokoro:")) {
    const voice = rawVoice.slice("kokoro:".length);
    if (!KOKORO_VOICE_PATTERN.test(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "kokoro", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("bg-mms:")) {
    const voice = rawVoice.slice("bg-mms:".length);
    if (!BG_MMS_VOICES.has(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "bg-mms", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("bg-bgtts:")) {
    const voice = rawVoice.slice("bg-bgtts:".length);
    if (!BG_BGTTS_VOICES.has(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "bg-bgtts", voice, raw: rawVoice };
  }

  const piper = PIPER_LANGUAGES.find(([prefix]) => rawVoice.startsWith(prefix));
  if (piper) {
    const [prefix, , voices] = piper;
    const voice = rawVoice.slice(prefix.length);
    if (!voices.has(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "piper", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("say:")) {
    const voice = rawVoice.slice("say:".length);
    if (!SAY_VOICE_PATTERN.test(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "say", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("cartesia:")) {
    const voice = rawVoice.slice("cartesia:".length);
    if (!CARTESIA_VOICE_PATTERN.test(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "cartesia", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("elevenlabs:")) {
    const voice = rawVoice.slice("elevenlabs:".length);
    if (!ELEVENLABS_VOICE_PATTERN.test(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "elevenlabs", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("pocket:")) {
    const voice = rawVoice.slice("pocket:".length);
    if (!parsePocketVoice(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "pocket", voice, raw: rawVoice };
  }

  if (rawVoice.startsWith("loudkit:")) {
    const voice = rawVoice.slice("loudkit:".length);
    if (!loudkitVoiceLanguage(voice)) {
      throw new Error(`Unsupported voice ID: ${rawVoice}`);
    }
    return { engine: "loudkit", voice, raw: rawVoice };
  }

  if (rawVoice.includes(":")) {
    throw new Error(`Unsupported voice ID: ${rawVoice}`);
  }

  if (!KOKORO_VOICE_PATTERN.test(rawVoice)) {
    throw new Error(`Unsupported voice ID: ${rawVoice}`);
  }

  return { engine: "kokoro", voice: rawVoice, raw: rawVoice };
}

export async function getPreviewTextForVoice(voice: string, language: string | null = null): Promise<string> {
  const resolved = parseTtsVoice(voice);
  if (language) {
    const text = previewTextFor(language);
    return resolved.engine === "elevenlabs" || resolved.engine === "loudkit" ? firstSentence(text) : text;
  }
  if (resolved.engine === "kokoro") {
    return previewTextFor(KOKORO_LANGUAGE_BY_PREFIX[resolved.voice[0] ?? ""] ?? "en");
  }
  if (resolved.engine === "pocket") {
    const parsed = parsePocketVoice(resolved.voice);
    return previewTextFor(parsed?.kind === "catalog" ? parsed.language.code : "en");
  }
  if (resolved.engine === "loudkit") {
    return firstSentence(previewTextFor(loudkitVoiceLanguage(resolved.voice) ?? "en"));
  }
  if (resolved.engine === "say") {
    const sayVoice = await resolveSayVoice(resolved.voice);
    return previewTextFor(sayVoice?.locale.split(/[_-]/)[0]?.toLowerCase() ?? "en");
  }
  if (resolved.engine === "cartesia") {
    const cartesiaVoice = await findCartesiaVoice(resolved.voice);
    return previewTextFor(cartesiaVoice?.language.split(/[_-]/)[0]?.toLowerCase() ?? "en");
  }
  if (resolved.engine === "elevenlabs") {
    const elevenVoice = await findElevenLabsVoice(resolved.voice);
    return firstSentence(previewTextFor(elevenVoice?.language.split(/[_-]/)[0]?.toLowerCase() ?? "en"));
  }
  if (resolved.engine === "piper") {
    return previewTextFor(PIPER_LANGUAGES.find(([prefix]) => resolved.raw.startsWith(prefix))?.[1] ?? "bg");
  }
  return BULGARIAN_PREVIEW_TEXT;
}

// One table says which engines take a speed, shared with the picker
export function voiceSupportsSpeed(voice: string): boolean {
  return ENGINE_PREFIXES.find((entry) => voice.startsWith(entry.prefix))?.supportsSpeed ?? true;
}

export async function synthesize({ inputText, outputPath, voice, speed, chunkPreviewDir = null, chunkPreviewUrlBase = null, log = noopLog, onProgress = noopProgress, signal }: SynthesizeOptions): Promise<void> {
  const resolved = parseTtsVoice(voice);

  if (resolved.engine === "kokoro") {
    try {
      await kokoroSynthesize({ inputText, outputPath, voice: resolved.voice, speed, chunkPreviewDir, chunkPreviewUrlBase, log, onProgress, signal });
      return;
    } catch (error) {
      if (error instanceof KokoroAbortedError) {
        throw new TtsAbortedError();
      }
      throw error;
    }
  }

  if (resolved.engine === "cartesia") {
    try {
      await cartesiaSynthesize({
        inputText,
        outputPath,
        voiceId: resolved.voice,
        speed,
        chunkPreviewDir,
        chunkPreviewUrlBase,
        log,
        onProgress,
        signal,
      });
      return;
    } catch (error) {
      if (error instanceof CartesiaAbortedError) {
        throw new TtsAbortedError();
      }
      throw error;
    }
  }

  if (resolved.engine === "elevenlabs") {
    try {
      await elevenlabsSynthesize({
        inputText,
        outputPath,
        voiceId: resolved.voice,
        speed,
        chunkPreviewDir,
        chunkPreviewUrlBase,
        log,
        onProgress,
        signal,
      });
      return;
    } catch (error) {
      if (error instanceof ElevenLabsAbortedError) {
        throw new TtsAbortedError();
      }
      throw error;
    }
  }

  if (resolved.engine === "say") {
    const sayVoice = await resolveSayVoice(resolved.voice);
    if (!sayVoice) {
      throw new Error(`macOS voice "${resolved.voice}" is not installed — add it in System Settings → Accessibility → Spoken Content`);
    }
    await synthesizeChunkedBackend({
      backendName: "macOS say",
      scriptPath: SAY_SCRIPT,
      inputText,
      outputPath,
      voice: sayVoice.name,
      speed,
      extraArgs: ["--rate", String(Math.round(SAY_BASE_RATE_WPM * speed))],
      speedLabel: `speed ${speed}x`,
      chunkPreviewDir,
      chunkPreviewUrlBase,
      log,
      onProgress,
      signal,
    });
    return;
  }

  if (resolved.engine === "pocket") {
    await synthesizeChunkedBackend({
      backendName: "Pocket TTS",
      scriptPath: POCKET_SCRIPT,
      pythonBin: pocketPython(),
      inputText,
      outputPath,
      voice: await resolvePocketVoiceArg(resolved.voice),
      extraArgs: pocketLanguageArgs(resolved.voice),
      speed,
      chunkPreviewDir,
      chunkPreviewUrlBase,
      log,
      onProgress,
      signal,
    });
    return;
  }

  if (resolved.engine === "bg-bgtts") {
    await synthesizeChunkedBackend({
      backendName: "BgTTS-38M",
      scriptPath: BGTTS_SCRIPT,
      pythonBin: path.join(env.BGTTS_ENV_PATH, "python"),
      missingHint: "BgTTS-38M is not installed — run `pnpm run setup --bgtts`",
      inputText,
      outputPath,
      voice: resolved.voice,
      speed,
      chunkPreviewDir,
      chunkPreviewUrlBase,
      log,
      onProgress,
      signal,
    });
    return;
  }

  if (resolved.engine === "loudkit") {
    await synthesizeChunkedBackend({
      backendName: "loudkit",
      scriptPath: LOUDKIT_SCRIPT,
      pythonBin: path.join(env.LOUDKIT_ENV_PATH, "python"),
      missingHint: "loudkit is not installed — download it from the voice picker",
      inputText,
      outputPath,
      voice: resolved.voice,
      speed,
      extraArgs: ["--speed", String(speed)],
      speedLabel: `speed ${speed}x`,
      chunkPreviewDir,
      chunkPreviewUrlBase,
      log,
      onProgress,
      signal,
    });
    return;
  }

  if (resolved.engine === "piper") {
    await synthesizeChunkedBackend({
      backendName: "Piper",
      scriptPath: PIPER_SCRIPT,
      pythonBin: path.join(env.PIPER_ENV_PATH, "python"),
      missingHint: "Piper is not installed — run `pnpm run setup`",
      inputText,
      outputPath,
      voice: resolved.voice,
      speed,
      extraArgs: ["--speed", String(speed)],
      speedLabel: `speed ${speed}x`,
      chunkPreviewDir,
      chunkPreviewUrlBase,
      log,
      onProgress,
      signal,
    });
    return;
  }

  await synthesizeChunkedBackend({
    backendName: "Bulgarian MMS",
    scriptPath: BG_MMS_SCRIPT,
    inputText,
    outputPath,
    voice: resolved.voice,
    speed,
    chunkPreviewDir,
    chunkPreviewUrlBase,
    log,
    onProgress,
    signal,
  });
}

async function synthesizeChunkedBackend({
  backendName,
  scriptPath,
  pythonBin: pythonBinOverride,
  missingHint,
  inputText,
  outputPath,
  voice,
  extraArgs = [],
  speedLabel = "fixed speed",
  chunkPreviewDir = null,
  chunkPreviewUrlBase = null,
  log = noopLog,
  onProgress = noopProgress,
  signal,
}: SynthesizeOptions & {
  backendName: string;
  scriptPath: string;
  pythonBin?: string;
  /** Said instead of a bare ENOENT when the engine's own venv was never built. */
  missingHint?: string;
  extraArgs?: string[];
  speedLabel?: string;
}): Promise<void> {
  const chunks = chunkTextForTts(inputText, SENTENCE_CHUNKS);
  if (chunks.length === 0) {
    throw new Error("Narrator input is empty after chunking");
  }

  if (chunkPreviewDir) await dropStaleChunks(chunkPreviewDir, chunks);

  const textPath = outputPath.replace(/\.wav$/, ".txt");
  await writeFile(textPath, chunks.join("\f"), "utf-8");

  const pythonBin = pythonBinOverride ?? path.join(CONDA_BIN, "python");
  const wordCount = inputText.split(/\s+/).filter(Boolean).length;
  await log(`Starting ${backendName} synthesis (${wordCount.toLocaleString()} words, voice: ${voice}, ${speedLabel})`);
  if (chunkPreviewUrlBase) {
    await log(`Chunk previews: ${chunkPreviewUrlBase}/chunk-001.wav`);
  }

  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new TtsAbortedError());
      return;
    }

    const proc = spawn(
      pythonBin,
      [
        scriptPath,
        "--input", textPath,
        "--output", outputPath,
        "--voice", voice,
        ...extraArgs,
        ...(chunkPreviewDir ? ["--chunks-dir", chunkPreviewDir] : []),
      ],
      {
        env: {
          ...process.env,
          HF_HUB_OFFLINE: "1",
          PYTORCH_ENABLE_MPS_FALLBACK: "1",
          PATH: `${path.dirname(pythonBin)}:${process.env.PATH}`,
        },
      }
    );

    const timeout = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`${backendName} synthesis timed out after 3 hours`));
    }, 3 * 60 * 60 * 1000);

    let aborted = false;
    const handleAbort = () => {
      aborted = true;
      proc.kill("SIGKILL");
    };
    signal?.addEventListener("abort", handleAbort);

    let stderrBuf = "";
    const stdoutRl = createInterface({ input: proc.stdout });
    stdoutRl.on("line", (line) => {
      try {
        const data = JSON.parse(line);
        if (data.type === "chunks") {
          void log(`Prepared ${data.total} ${backendName} chunks`);
        } else if (data.type === "progress") {
          const previewSuffix = chunkPreviewUrlBase ? ` — ${chunkPreviewUrlBase}/chunk-${String(data.chunk).padStart(3, "0")}.wav` : "";
          void log(`Chunk ${data.chunk}/${data.totalChunks} — ${data.audioSeconds}s of audio${previewSuffix}`);
          void onProgress(data.chunk, data.totalChunks);
        } else if (data.type === "done") {
          void log(`Synthesis complete — ${data.audioSeconds}s of audio in ${data.chunks} chunks`);
        }
      } catch {
        // Ignore non-JSON stdout.
      }
    });

    const stderrRl = createInterface({ input: proc.stderr });
    stderrRl.on("line", (line) => {
      stderrBuf += line + "\n";
      if (line.includes("Error") || line.includes("Traceback")) {
        void log(`stderr: ${line.trim()}`);
      }
    });

    proc.on("close", (code) => {
      clearTimeout(timeout);
      stdoutRl.close();
      stderrRl.close();
      signal?.removeEventListener("abort", handleAbort);
      // The script streams into <output>.partial and renames it only once the chapter is whole
      if (aborted || code !== 0) void rm(`${outputPath}.partial`, { force: true }).catch(() => {});

      if (aborted) {
        reject(new TtsAbortedError());
        return;
      }

      if (code !== 0) {
        reject(new Error(`${backendName} synthesis failed: ${stderrBuf.trim()}`));
        return;
      }

      resolve();
    });

    proc.on("error", (error) => {
      clearTimeout(timeout);
      stdoutRl.close();
      stderrRl.close();
      signal?.removeEventListener("abort", handleAbort);

      if (aborted) {
        reject(new TtsAbortedError());
        return;
      }

      reject(missingHint && "code" in error && error.code === "ENOENT" ? new Error(missingHint) : error);
    });
  });
}
