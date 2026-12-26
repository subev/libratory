# Finish ML security upgrades

Reviewed 2026-12-26. The 15 remaining records cover nine CVEs because six have both a GHSA
and a PYSEC entry. The CI summary lists all of them. The exact-version exceptions in
`scripts/python-audit-exceptions.json` expire on **2027-01-25**. Check upstream before then,
drop exceptions as fixes land and run the offline checks in `docs/security-maintenance.md`.

## Pillow

[GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9) has no listed fix for
13.0.0. The image and OCR paths do not use ImageMath arithmetic. Recheck the next Pillow release
and exercise the searchable PDF and image-copy tests before changing the override.

## Transformers

Marker 1.10.2 requires Transformers <5. Upgrading Transformers alone previously broke extraction.
Evaluate Marker 2 and Surya 0.24 with Transformers 5.25.0 or later. That floor covers
[GHSA-p9cj-vqc4-6qf6](https://github.com/advisories/GHSA-p9cj-vqc4-6qf6), which affects the
Transformers Serve API that Libratory does not run. Recheck the other records independently.
The migration changes pdftext/pypdfium2, the Surya APIs/checkpoints and huggingface-hub. Treat this as an
extraction-runtime migration, with real PDF layout, OCR, Kokoro, BGE-M3 and both MLX narrator
checks against cached models. Do not silently replace models or download them during inference.

Review GHSA-29pf-2h5f-8g72 (model config/kernel execution) and GHSA-xrqw-3rrv-vx5w
(tokenizer save path traversal) in particular. Application-selected repositories reduce exposure
but do not eliminate upstream model compromise. Trainer checkpoint restore, X-CLIP conversion,
and LightGlue are not app entry points. Remove the matching exceptions after migration.

## Accelerate

GHSA-4j2p-28q2-5m79 has no published fix as of the audit. Monitor upstream's validation of
sharded checkpoint `weight_map` paths. The app does not offer arbitrary checkpoint imports;
that restriction is not a substitute for an upstream fix.

Checked 2026-10-08: 1.15.0 (released 2026-09-09) is still unfixed. Its `load_checkpoint_in_model`
reads `weight_map` exactly as 1.14.0 does, with no path validation added. The advisory's range stops
at `<= 1.14.0`, so the audit would stop flagging a bump to 1.15.0, but that would hide the record,
not fix it.

Checked again 2026-12-26. The [advisory](https://github.com/advisories/GHSA-4j2p-28q2-5m79)
lists no patched version. The 1.16.0 release notes do not confirm a fix. Keep 1.14.0 pending
confirmation and test cached BGE-M3 and narration checkpoints before updating.

Keep raw reports available; do not dismiss these GitHub alerts as fixed or turn off scanning.

## Routine ML updates deferred on September 9

Dependabot PRs #10–13 are being closed in favor of manually validated runtime upgrades.
They do not resolve the five remaining security alerts. The uv group (#12) includes MLX 0.32.2,
mlx-audio 0.5.1, SoundFile 0.14, PyTorch 2.14 and SciPy 1.18.1; it also applies NumPy 1.26.4
to Pocket's NumPy 2 environment. Both the uv and pip updates regenerate Pocket requirements
with CUDA dependencies, losing its CPU-only contract. Pocket 3.1 (#11/#13) is a separate major
upgrade and needs voice/language/cloning checks. Recompile with the isolated command documented
in docs/security-maintenance.md, and preserve Linux platform markers and the CPU torch index.

Version PRs for Python are disabled; security PRs and the weekly audits remain enabled.
