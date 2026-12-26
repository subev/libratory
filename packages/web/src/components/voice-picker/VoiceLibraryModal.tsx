import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cartesiaVoiceToEntry,
  elevenlabsVoiceToEntry,
  languageLabel,
  voiceCoversLanguage,
  voiceIsForeignIn,
  pocketCustomVoiceToEntry,
  pocketVoiceToEntry,
  providerOfVoice,
  PROVIDER_ORDER,
  sayVoiceToEntry,
  staticVoices,
  voiceHasWordTiming,
  voiceSupportsSpeedControl,
  type Voice,
} from "../../lib/voices.ts";
import { trpc } from "../../trpc.ts";
import { IconArrowRight, IconClose, IconDownload } from "../icons.tsx";
import { useBodyScrollLock } from "../../lib/use-body-scroll-lock.ts";
import { PocketCloningNotice } from "./PocketCloningNotice.tsx";
import { PocketLanguageNotice } from "./PocketLanguageNotice.tsx";
import { EngineInstallNotice } from "./EngineInstallNotice.tsx";
import { ModelBundleNotice } from "../ModelBundleNotice.tsx";
import { PocketVoiceCloner } from "./PocketVoiceCloner.tsx";
import { VoiceRow } from "./VoiceRow.tsx";
import { PillToggle } from "../PillToggle.tsx";
import { Button } from "../Button.tsx";
import { Empty, Section } from "./layout.tsx";
import { useVoicePicker } from "./context.tsx";

const CLONED = "cloned";

const ALL = "all";
// Showing 500 Cartesia voices at once answers nothing; a taste of each provider does.
const PREVIEW_PER_PROVIDER = 6;
const RAIL_LANGUAGE_LIMIT = 8;
const NONE_EXPANDED: ReadonlySet<string> = new Set();

// What a listener cannot hear in a preview, so the list has to be able to ask for it. Word timing
// is judged in the language of the list, because that is what the voice will be reading.
type Needs = { wordTiming: boolean; speed: boolean };
const NEEDS_NOTHING: Needs = { wordTiming: false, speed: false };
const hasWordTiming = (voice: Voice, language: string) =>
  voiceHasWordTiming(voice.id, language === CLONED ? voice.language : language);
const meetsNeeds = (voice: Voice, language: string, needs: Needs) =>
  (!needs.wordTiming || hasWordTiming(voice, language)) && (!needs.speed || voiceSupportsSpeedControl(voice.id));

// Every other engine here is free; this one is metered, and running out mid-chapter is the
// normal case on a free month. What is left belongs where the voices are chosen.
function sectionLabel(provider: string, count: number, quota: { remaining: number; limit: number } | null | undefined): string {
  const base = `${provider} \u00b7 ${count}`;
  if (provider !== "ElevenLabs" || !quota?.limit) return base;
  return `${base} \u00b7 ${quota.remaining.toLocaleString()} of ${quota.limit.toLocaleString()} credits left`;
}

// What this book is being translated into comes first — that's what you're here to synthesize —
// then English, then the rest by how many voices they have.
function orderLanguages(counts: Map<string, number>, priority: string[]): string[] {
  const rank = (c: string) => (priority.includes(c) ? 0 : c === "en" ? 1 : 2);
  return [...counts.keys()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 0 ? priority.indexOf(a) - priority.indexOf(b) : 0) ||
      counts.get(b)! - counts.get(a)! ||
      languageLabel(a).localeCompare(languageLabel(b)),
  );
}

// `footer`/`title` let a caller host the picker for its own action (synthesis) instead of stacking
// a second modal on top of it — the whole reason SynthesizeModal is a thin wrapper, not a dialog.
export function VoiceLibraryModal({
  onClose,
  title = "Choose a voice",
  footer,
  priorityLanguages = [],
}: {
  onClose: () => void;
  title?: string;
  footer?: React.ReactNode;
  /** Codes to pin at the top — what this book is actually being synthesized into. */
  priorityLanguages?: string[];
}) {
  const { state } = useVoicePicker();
  const [query, setQuery] = useState("");
  // Held across languages: wanting word timing is about the reading, not about one language
  const [needs, setNeeds] = useState<Needs>(NEEDS_NOTHING);
  const searchRef = useRef<HTMLInputElement>(null);

  useBodyScrollLock();

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  // Opened from inside other modals that keep document-level key handlers (ChapterModal closes on
  // Escape and navigates chapters on arrows). Capture-phase + stopImmediatePropagation keeps Escape
  // from closing both; the container's own handler below stops arrows leaking out of the search box.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const { data: sayVoices = [] } = trpc.sayVoices.list.useQuery(undefined, { staleTime: Infinity });
  const { data: cartesiaVoices = [] } = trpc.cartesiaVoices.list.useQuery(undefined, { staleTime: Infinity });
  const { data: elevenlabsVoices = [] } = trpc.elevenlabsVoices.list.useQuery(undefined, { staleTime: Infinity });
  const { data: elevenlabsQuota } = trpc.elevenlabsVoices.quota.useQuery(undefined, { staleTime: 60_000, enabled: elevenlabsVoices.length > 0 });
  const { data: pocket, refetch: refetchPocket } = trpc.pocketVoices.list.useQuery(undefined, {
    staleTime: Infinity,
    refetchInterval: (q) => (q.state.data?.cloning.downloading ? 1500 : false),
  });
  const { data: pocketLanguages = [] } = trpc.pocketVoices.languages.useQuery(undefined, {
    refetchInterval: (q) => (q.state.data?.some((l) => l.downloading) ? 1500 : false),
  });
  const deleteCustomVoice = trpc.pocketVoices.deleteCustom.useMutation({ onSuccess: () => void refetchPocket() });

  const clonedVoices = useMemo(() => (pocket?.custom ?? []).map(pocketCustomVoiceToEntry), [pocket]);

  // Pocket ships one checkpoint per language, so its catalogue repeats under each installed one.
  const pocketVoices = useMemo(
    () =>
      pocketLanguages
        .filter((language) => language.installed)
        .flatMap((language) => (pocket?.voices ?? []).map((voice) => pocketVoiceToEntry(voice, language.code))),
    [pocket, pocketLanguages],
  );

  const allVoices = useMemo<Voice[]>(
    () => [...staticVoices, ...sayVoices.map(sayVoiceToEntry), ...cartesiaVoices.map(cartesiaVoiceToEntry), ...elevenlabsVoices.map(elevenlabsVoiceToEntry), ...pocketVoices],
    [sayVoices, cartesiaVoices, elevenlabsVoices, pocketVoices],
  );

  const languageCounts = useMemo(() => {
    const codes = new Set(allVoices.map((v) => v.language ?? "en"));
    // Pocket languages that aren't downloaded still get a row, so they can be requested from here.
    for (const language of pocketLanguages) codes.add(language.code);
    for (const code of priorityLanguages) codes.add(code);

    const counts = new Map<string, number>();
    for (const code of codes) {
      counts.set(code, allVoices.reduce((n, v) => n + (voiceCoversLanguage(v, code) ? 1 : 0), 0));
    }
    return counts;
  }, [allVoices, pocketLanguages, priorityLanguages]);

  const languages = useMemo(() => orderLanguages(languageCounts, priorityLanguages), [languageCounts, priorityLanguages]);

  // With a toggle on, the rail answers "where can I get this" — the numbers follow it, the order
  // does not, so languages stay where the eye left them
  const neededCounts = useMemo(() => {
    if (!needs.wordTiming && !needs.speed) return languageCounts;
    const counts = new Map<string, number>();
    for (const code of languageCounts.keys()) {
      counts.set(code, allVoices.reduce((n, v) => n + (voiceCoversLanguage(v, code) && meetsNeeds(v, code, needs) ? 1 : 0), 0));
    }
    return counts;
  }, [needs, languageCounts, allVoices]);

  const [chosen, setChosen] = useState<string>(() => {
    const fromSelection = allVoicesLanguageOf(state.selectedId);
    if (fromSelection) return fromSelection;
    return priorityLanguages[0] ?? fromSelection ?? "en";
  });
  const [showAllLanguages, setShowAllLanguages] = useState(false);
  const language = chosen === CLONED || languages.includes(chosen) ? chosen : (languages[0] ?? "en");

  const matches = useCallback(
    (...fields: (string | undefined)[]) => {
      const needle = query.trim().toLowerCase();
      return !needle || fields.filter(Boolean).join(" ").toLowerCase().includes(needle);
    },
    [query],
  );

  // Most of the tail comes from Cartesia's 43-language catalogue and installed macOS voices; keep
  // the rail to what's plausibly in play, with the rest one click away.
  const railLanguages = useMemo(() => {
    if (showAllLanguages) return languages;
    const head = languages.slice(0, RAIL_LANGUAGE_LIMIT);
    return head.includes(language) || language === CLONED ? head : [...head, language];
  }, [languages, showAllLanguages, language]);

  const pocketLanguage = pocketLanguages.find((l) => l.code === language) ?? null;

  const { data: engines } = trpc.models.engines.useQuery(undefined, {
    staleTime: 30_000,
    refetchInterval: (q) =>
      Object.values(q.state.data?.install ?? {}).some((i) => i.installing) || q.state.data?.piperVoices?.some((v) => v.downloading)
        ? 1500
        : false,
  });
  // An engine the app can build is offered where one of its voices reads the language on screen
  const offeredInstalls = (["bgtts", "loudkit"] as const).filter(
    (engine) =>
      engines?.installed[engine] === false &&
      engines.install[engine].installable &&
      allVoices.some((v) => v.requiresEngine === engine && voiceCoversLanguage(v, language)),
  );

  const searched = useMemo(() => {
    const pool =
      language === CLONED
        ? clonedVoices
        // A multilingual model reads any language, so it belongs in every list.
        : allVoices.filter((v) => voiceCoversLanguage(v, language));
    // A voice made for this language before one that only reads it (stable, so each half keeps its order)
    return pool
      .filter((v) => matches(v.label, v.note, providerOfVoice(v)))
      .sort((a, b) => Number(voiceIsForeignIn(a, language)) - Number(voiceIsForeignIn(b, language)));
  }, [allVoices, clonedVoices, language, matches]);

  // Each counts with the other toggle as it stands, so the number is what this one would leave
  const capabilityCounts = useMemo(
    () => ({
      wordTiming: searched.filter((v) => meetsNeeds(v, language, { ...needs, wordTiming: true })).length,
      speed: searched.filter((v) => meetsNeeds(v, language, { ...needs, speed: true })).length,
    }),
    [searched, language, needs],
  );

  // Clones are Pocket's, which has neither, so the toggles would only ever empty that list
  const visible = useMemo(
    () =>
      language === CLONED ? searched : searched.filter((v) => meetsNeeds(v, language, needs)),
    [searched, needs, language],
  );
  const needsLabel = language === CLONED ? "" : [needs.wordTiming && "word timing", needs.speed && "speed control"].filter(Boolean).join(" and ");

  const byProvider = useMemo(() => {
    const groups = new Map<string, Voice[]>();
    for (const voice of visible) {
      const provider = providerOfVoice(voice);
      groups.set(provider, [...(groups.get(provider) ?? []), voice]);
    }
    const ordered = [...groups.keys()].sort(
      (a, b) => (PROVIDER_ORDER.indexOf(a) + 1 || 99) - (PROVIDER_ORDER.indexOf(b) + 1 || 99),
    );
    return ordered.map((provider) => ({ provider, voices: groups.get(provider)! }));
  }, [visible]);

  // Open on the provider of the current voice so the selection is visible without hunting.
  const selectedProvider = useMemo(() => {
    const current = visible.find((v) => v.id === state.selectedId);
    return current ? providerOfVoice(current) : ALL;
  }, [visible, state.selectedId]);
  // The rail and the per-provider "show all" belong to one language's list, so they are held
  // against the language that produced them and forgotten when it changes.
  const [picked, setPicked] = useState<{ language: string; provider: string | null; expanded: ReadonlySet<string> }>({
    language,
    provider: null,
    expanded: NONE_EXPANDED,
  });
  const provider = picked.language === language ? picked.provider : null;
  const expanded = picked.language === language ? picked.expanded : NONE_EXPANDED;
  const setProvider = (name: string | null) => setPicked({ language, provider: name, expanded });
  const expand = (name: string) => setPicked({ language, provider, expanded: new Set(expanded).add(name) });
  const chosenProvider = provider ?? selectedProvider;
  // A toggle can empty the provider that was open; the list falls back to all rather than to nothing
  const activeProvider = query || !byProvider.some((g) => g.provider === chosenProvider) ? ALL : chosenProvider;

  const shown = activeProvider === ALL ? byProvider : byProvider.filter((g) => g.provider === activeProvider);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-(--scrim) p-4"
      onClick={onClose}
      data-testid="voice-library-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="voice-library-title"
        className="bg-(--bg-card) rounded-lg shadow-xl w-[92vw] max-w-3xl h-[80vh] max-h-[46rem] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.stopPropagation()}
        data-testid="voice-library-modal"
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-(--border) shrink-0">
          <h2 id="voice-library-title" className="text-sm font-medium text-(--text-primary)">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="text-(--text-faint) hover:text-(--text-tertiary) p-1 rounded"
            title="Close"
            aria-label="Close voice picker"
          >
            <IconClose className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-1 min-h-0">
          <nav className="w-48 shrink-0 border-r border-(--border) p-2 overflow-y-auto" aria-label="Languages">
            {/* button-ok: a nav item in the language rail, not an action — aria-current marks the open page */}
            {/* The cloner lives in this tab, so it has to be reachable before the first clone exists */}
            {(clonedVoices.length > 0 || pocket?.installed) && (
              <button
                type="button"
                onClick={() => setChosen(CLONED)}
                aria-current={language === CLONED ? "page" : undefined}
                className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 rounded-md mb-2 text-sm ${ language === CLONED ? "bg-(--bg-selected) text-(--text-primary)" : "text-(--text-secondary) hover:bg-(--bg-subtle)" }`}
                data-testid="voice-language-cloned"
              >
                <span className="truncate">Your voices</span>
                <span className="text-xs text-(--text-faint) tabular-nums">{clonedVoices.length}</span>
              </button>
            )}

            {/* button-ok: nav items in the language rail, not actions — aria-current marks the open page */}
            {railLanguages.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setChosen(code)}
                aria-current={code === language ? "page" : undefined}
                className={`w-full flex items-center justify-between gap-2 text-left px-3 py-2 rounded-md mb-1 text-sm ${ code === language ? "bg-(--bg-selected) text-(--text-primary)" : "text-(--text-secondary) hover:bg-(--bg-subtle)" }`}
                data-testid={`voice-language-${code}`}
              >
                <span className="truncate">{languageLabel(code)}</span>
                <span className="text-xs text-(--text-faint) tabular-nums" title={languageCounts.get(code) ? undefined : "Not downloaded yet"}>
                  {languageCounts.get(code) ? neededCounts.get(code) : <IconDownload className="h-3 w-3" />}
                </span>
              </button>
            ))}

            {!showAllLanguages && languages.length > railLanguages.length && (
              <Button
                variant="primary"
                soft
                size="sm"
                onClick={() => setShowAllLanguages(true)}
                className="w-full"
                data-testid="voice-show-all-languages"
              >
                <span className="flex-1 text-left">Show all {languages.length} languages</span>
              </Button>
            )}
          </nav>

          <div className="flex-1 min-w-0 flex flex-col">
            <div className="p-2 border-b border-(--border) shrink-0 flex items-center gap-2">
              <input
                ref={searchRef}
                type="search"
                name="voice-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={language === CLONED ? "Search your voices…" : `Search ${languageLabel(language)} voices…`}
                aria-label="Search voices"
                className="flex-1 min-w-0 rounded-md border border-(--border-input) bg-(--bg-input) px-3 py-1.5 text-sm"
                data-testid="voice-search"
              />
              {language !== CLONED && (
              <div className="flex gap-1 shrink-0" role="group" aria-label="Only voices with">
                <PillToggle
                  selected={needs.wordTiming}
                  onClick={() => setNeeds((n) => ({ ...n, wordTiming: !n.wordTiming }))}
                  title="Only voices that time every word, so read-along and two-language reading follow word by word"
                  testId="voice-need-word-timing"
                >
                  Word timing <span className="tabular-nums opacity-70">{capabilityCounts.wordTiming}</span>
                </PillToggle>
                <PillToggle
                  selected={needs.speed}
                  onClick={() => setNeeds((n) => ({ ...n, speed: !n.speed }))}
                  title="Only voices whose speed can be set"
                  testId="voice-need-speed"
                >
                  Speed control <span className="tabular-nums opacity-70">{capabilityCounts.speed}</span>
                </PillToggle>
              </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain p-2" data-testid="voice-list">
              {language === CLONED ? (
                <>
                  {visible.map((voice) => (
                    <VoiceRow
                      key={voice.id}
                      voice={voice}
                      action={
                        <button
                          type="button"
                          onClick={() => deleteCustomVoice.mutate({ id: voice.id.slice("pocket:custom:".length) })}
                          disabled={deleteCustomVoice.isPending}
                          title={`Delete ${voice.label}`}
                          aria-label={`Delete ${voice.label}`}
                          className="shrink-0 px-2 py-1 text-xs text-(--text-faint) hover:text-(--danger-text) disabled:opacity-50 rounded"
                          data-testid={`pocket-delete-${voice.id}`}
                        >
                          Delete
                        </button>
                      }
                    />
                  ))}
                  {pocket?.cloning.available ? (
                    <PocketVoiceCloner onAdded={() => void refetchPocket()} />
                  ) : (
                    pocket && <PocketCloningNotice cloning={pocket.cloning} />
                  )}
                </>
              ) : (
                <>
                  {pocketLanguage && !pocketLanguage.installed && <PocketLanguageNotice language={pocketLanguage} />}
                  {engines &&
                    offeredInstalls.map((engine) => <EngineInstallNotice key={engine} engine={engine} state={engines.install[engine]} />)}

                  {byProvider.length > 1 && (
                    <div className="flex flex-wrap gap-1 px-1 pb-2" role="group" aria-label="Providers">
                      <ProviderChip
                        label="All"
                        count={visible.length}
                        active={activeProvider === ALL}
                        onClick={() => setProvider(ALL)}
                      />
                      {byProvider.map(({ provider: name, voices }) => (
                        <ProviderChip
                          key={name}
                          label={name}
                          count={voices.length}
                          active={activeProvider === name}
                          onClick={() => setProvider(name)}
                        />
                      ))}
                    </div>
                  )}

                  {language === "bg" && (
                    <div className="mx-1 mb-3 space-y-2">
                      <ModelBundleNotice id="bulgarian" verb="Narrating in Bulgarian" />
                    </div>
                  )}

                  {shown.length > 0
                    ? shown.map(({ provider: name, voices }) => {
                        // In the combined view each provider shows a taste; one provider shows all.
                        const capped = activeProvider === ALL && !expanded.has(name) && voices.length > PREVIEW_PER_PROVIDER;
                        const rows = capped ? voices.slice(0, PREVIEW_PER_PROVIDER) : voices;
                        return (
                          <Section key={name} label={sectionLabel(name, voices.length, elevenlabsQuota)}>
                            {rows.map((voice) => <VoiceRow key={voice.id} voice={voice} language={language} />)}
                            {capped && (
                              <button
                                type="button"
                                onClick={() => expand(name)}
                                className="w-full text-left px-3 py-1.5 text-xs text-(--accent-text) hover:underline rounded"
                                data-testid={`voice-show-all-${name}`}
                              >
                                Show all {voices.length} {name} voices
                              </button>
                            )}
                          </Section>
                        );
                      })
                    : (needsLabel || !pocketLanguage) && (
                        <Empty>
                          {needsLabel && searched.length > 0 ? (
                            <>
                              No {languageLabel(language)} voices {query ? `matching “${query}” ` : ""}have {needsLabel}.{" "}
                              <Button variant="ghost" size="sm" onClick={() => setNeeds(NEEDS_NOTHING)}>
                                Show them all
                              </Button>
                            </>
                          ) : query ? (
                            `No ${languageLabel(language)} voices match “${query}”.`
                          ) : (
                            <>
                              No {languageLabel(language)} voices installed.
                              {cartesiaVoices.length === 0 && " Cartesia's cloud catalogue covers most languages."}
                              {elevenlabsVoices.length === 0 && " ElevenLabs' free tier gives an API key and 10,000 characters a month."}
                              {(cartesiaVoices.length === 0 || elevenlabsVoices.length === 0) && (
                                <> Add a key under Settings <IconArrowRight className="inline h-4 w-4 align-text-bottom" /> Cloud voices.</>
                              )}
                            </>
                          )}
                        </Empty>
                      )}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="border-t border-(--border) shrink-0">
          {footer ?? (
            <div className="flex items-center justify-end gap-2 px-4 py-3">
              <Button onClick={onClose} data-testid="voice-library-done">
                Done
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Opens on the language of the current selection so the picker lands where the user already is.
function allVoicesLanguageOf(voiceId: string): string | null {
  if (voiceId.startsWith("pocket:custom:")) return CLONED;
  const known = staticVoices.find((v) => v.id === voiceId);
  if (known?.language) return known.language;
  if (voiceId.startsWith("pocket:")) {
    const rest = voiceId.slice("pocket:".length);
    const separator = rest.indexOf(":");
    return separator === -1 ? "en" : rest.slice(0, separator);
  }
  return null;
}

function ProviderChip({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <PillToggle selected={active} onClick={onClick} testId={`voice-provider-${label}`}>
      {/* Dimmed, not recoloured: a faint grey vanished on the selected chip's accent fill */}
      {label} <span className="tabular-nums opacity-70">{count}</span>
    </PillToggle>
  );
}
