#!/usr/bin/env python3
"""Piper (piper-tts, GPL-3.0, run as a subprocess) with the Bulgarian `dimitar` and Polish
`gosia`/`darkman` voices.

Runs in its own venv (.venv-piper): onnxruntime and numpy 2 must not touch the main env's pins.
ONNX on the CPU, ~20x realtime, and the one local Bulgarian engine with working speed control
(`length_scale` = 1 / speed). espeak-ng, bundled in the wheel, expands digits in any language;
bg_speech (Bulgarian) and pl_speech (Polish) still run first for dates, currency and abbreviations,
which espeak reads letter by letter.

Every chunk also gets word timings from Piper's own phoneme durations (phoneme_words.py), written
beside the chunk WAV as Kokoro's are, so the read-along lights words, not just sentences.
"""

import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bg_speech import speakable as speakable_bg  # noqa: E402
from pl_speech import speakable as speakable_pl  # noqa: E402
from phoneme_words import chunk_words  # noqa: E402
from chunk_io import load_existing_chunk, read_chunks, write_chunk_manifest, write_chunk_words  # noqa: E402

VOICE_REPO = "rhasspy/piper-voices"
DIMITAR_REVISION = "6249c8a9178e606f0de19227d5426e5dfaf9fc9e"
POLISH_REVISION = "6992629d6fdfcf57cbf19cae34e747a532a390f6"
# The stem's first segment is the language: the normalizer is chosen from it
VOICES = {
    "dimitar": "bg/bg_BG/dimitar/medium/bg_BG-dimitar-medium",
    "gosia": "pl/pl_PL/gosia/medium/pl_PL-gosia-medium",
    "darkman": "pl/pl_PL/darkman/medium/pl_PL-darkman-medium",
}
NORMALIZERS = {"bg": speakable_bg, "pl": speakable_pl}
PAUSE_MS = 250


def espeak_data_dir() -> Path:
    """Piper's bundled espeak-ng data, by a path espeak can hold.

    espeak-ng keeps its data path in a fixed buffer: a venv under a long home (a long user name,
    a deep install directory) truncates it to ".../piper//phontab" and every chunk fails. Measured:
    173 characters failed, 113 worked. A short symlink in /tmp stands in for a long path.
    """
    from piper.phonemize_espeak import ESPEAK_DATA_DIR

    if len(str(ESPEAK_DATA_DIR)) < 120:
        return ESPEAK_DATA_DIR
    link = Path(f"/tmp/libratory-espeak-{os.getuid()}")
    if not (link.is_symlink() and link.resolve() == ESPEAK_DATA_DIR.resolve()):
        link.unlink(missing_ok=True)
        link.symlink_to(ESPEAK_DATA_DIR)
    return link


def voice_files(voice: str, local_only: bool, models_dir: str | None) -> Path:
    from huggingface_hub import hf_hub_download
    stem = VOICES[voice]
    if voice == "dimitar":
        # Keep the existing HF cache intact across desktop upgrades.
        revision = DIMITAR_REVISION
        models_dir = None
    else:
        if not models_dir:
            raise ValueError("A models directory is required for a Polish voice")
        if local_only:
            model = Path(models_dir) / f"{stem}.onnx"
            if not (model.is_file() and Path(f"{model}.json").is_file()):
                raise FileNotFoundError(model)
            return model
        revision = POLISH_REVISION
    for ext in (".onnx.json", ".onnx"):
        filename = hf_hub_download(VOICE_REPO, stem + ext, revision=revision,
                                   local_files_only=local_only, local_dir=models_dir)
    return Path(filename)


def main() -> None:
    parser = argparse.ArgumentParser(description="Synthesize Bulgarian or Polish text to WAV using Piper")
    parser.add_argument("--input")
    parser.add_argument("--output")
    parser.add_argument("--voice", choices=VOICES)
    parser.add_argument("--models-dir")
    parser.add_argument("--speed", type=float, default=1.0)
    parser.add_argument("--chunks-dir", default=None)
    parser.add_argument("--cache-only", action="store_true", help="Download one voice (default: dimitar), then exit")
    args = parser.parse_args()

    if args.cache_only:
        # The cache first: run at every container start, it must stay quiet and offline once warm
        voice = args.voice or "dimitar"
        try:
            voice_files(voice, local_only=True, models_dir=args.models_dir)
        except FileNotFoundError:
            voice_files(voice, local_only=False, models_dir=args.models_dir)
        print(json.dumps({"type": "cached"}), flush=True)
        return
    if not (args.input and args.output and args.voice):
        parser.error("--input, --output and --voice are required")
    if not 0.25 <= args.speed <= 4:
        raise RuntimeError(f"Speed out of range: {args.speed}")

    import numpy as np
    import soundfile as sf
    from piper import PiperVoice, SynthesisConfig

    try:
        model_path = voice_files(args.voice, local_only=True, models_dir=args.models_dir)
    except Exception as exc:
        hint = "run `pnpm run setup`" if args.voice == "dimitar" else "download it in the voice picker"
        raise RuntimeError(f"The Piper voice {args.voice} is not downloaded — {hint}") from exc
    # Patches the graph in memory to return per-phoneme sample counts; without the onnx package it
    # loads unpatched and every chunk simply has no word timings
    voice = PiperVoice.load(str(model_path), include_alignments=True, espeak_data_dir=espeak_data_dir())

    def phonemize_word(token: str) -> str:
        return "".join("".join(sentence) for sentence in voice.phonemize(token))
    sample_rate = voice.config.sample_rate
    config = SynthesisConfig(length_scale=1 / args.speed)
    normalize = NORMALIZERS[VOICES[args.voice].split("/", 1)[0]]

    chunks = read_chunks(args.input)
    if args.chunks_dir:
        write_chunk_manifest(args.chunks_dir, chunks)
    print(json.dumps({"type": "chunks", "total": len(chunks)}), flush=True)

    if not chunks:
        raise RuntimeError("No audio chunks were produced")

    silence = np.zeros(int(sample_rate * PAUSE_MS / 1000), dtype=np.float32)
    # Streamed to disk rather than held: a long chapter's float32 audio runs to a gigabyte
    partial_output = args.output + ".partial"
    total_samples = 0
    out = sf.SoundFile(partial_output, "w", samplerate=sample_rate, channels=1, format="WAV")
    for index, chunk in enumerate(chunks, start=1):
        # A chunk spoken before word timings existed is spoken again; Piper does it in a fraction of a second
        waveform = load_existing_chunk(args.chunks_dir, index, needs_words=True)
        if waveform is None:
            spoken = normalize(chunk)
            pieces, timed = [], []
            offset = 0
            for part in voice.synthesize(spoken, syn_config=config, include_alignments=True):
                for alignment in part.phoneme_alignments or []:
                    timed.append((alignment.phoneme, offset, offset + int(alignment.num_samples)))
                    offset += int(alignment.num_samples)
                # The sentence's own length is the truth; its phoneme counts must not drift past it
                offset = sum(len(p) for p in pieces) + len(part.audio_float_array)
                pieces.append(part.audio_float_array)
            if not pieces:
                raise RuntimeError(f"No audio generated for chunk {index}")
            waveform = np.concatenate(pieces).astype(np.float32)
            if args.chunks_dir:
                os.makedirs(args.chunks_dir, exist_ok=True)
                sf.write(os.path.join(args.chunks_dir, f"chunk-{index:03d}.wav"), waveform, sample_rate)
                try:
                    words = chunk_words(chunk, spoken, phonemize_word, timed, sample_rate)
                except Exception as exc:  # timings are a bonus; a failure costs them, not the chapter
                    print(f"word timings failed for chunk {index}: {exc}", file=sys.stderr)
                    words = []
                write_chunk_words(args.chunks_dir, index, words)

        out.write(waveform)
        total_samples += len(waveform)
        if index < len(chunks):
            out.write(silence)
            total_samples += len(silence)

        total_seconds = round(total_samples / sample_rate, 1)
        print(json.dumps({"type": "progress", "chunk": index, "totalChunks": len(chunks), "audioSeconds": total_seconds}), flush=True)

    out.close()
    os.replace(partial_output, args.output)
    print(json.dumps({"type": "done", "audioSeconds": round(total_samples / sample_rate, 1), "chunks": len(chunks)}), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)
