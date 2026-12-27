import type { BookletDocument, BookletPageCopy } from '../../../shared/types.ts';

export interface BookletSummaryOutput {
  headline: string;
  summary: string;
  observations: string[];
  highlights: string[];
}

export interface BookletTranslationOutput {
  sourceLanguage: string;
  targetLanguage: string;
  headline: string;
  summary: string;
  observations: string[];
  highlights: string[];
}

/**
 * Applies AI editorial copy directly onto a cloned BookletDocument while keeping
 * every deterministic statistic, chart, ranking, and date untouched.
 */
export function applySummaryToBooklet(
  doc: BookletDocument,
  output: BookletSummaryOutput
): BookletDocument {
  const [p1, p2, p3, p4] = doc.pages;

  const updatedP1: BookletPageCopy = {
    ...p1,
    headline: output.headline.trim() || p1.headline,
    leadNarrative: output.summary.trim() || p1.leadNarrative,
  };

  const nextAnnotations =
    output.observations.length > 0
      ? output.observations.slice(0, 3).map((detail, idx) => ({
          id: `ai-obs-${idx + 1}`,
          label: `Editorial 0${idx + 1}`,
          detail,
        }))
      : p2.annotations;

  const updatedP2: BookletPageCopy = {
    ...p2,
    annotations: nextAnnotations,
  };

  const updatedP3: BookletPageCopy =
    output.highlights.length > 1
      ? {
          ...p3,
          leadNarrative: output.highlights.slice(1, 3).join(' '),
        }
      : { ...p3 };

  const updatedP4: BookletPageCopy = {
    ...p4,
    closingNote: output.highlights[0]?.trim() || p4.closingNote,
  };

  return {
    ...doc,
    pages: [updatedP1, updatedP2, updatedP3, updatedP4],
  };
}

/**
 * Packs the active booklet's editorial copy into the translateBooklet task schema
 * in deterministic index order so translations map back onto every page in place.
 */
export function buildTranslatePayloadForBooklet(
  doc: BookletDocument,
  targetLanguage: string
): {
  input: {
    sourceLanguage: string;
    targetLanguage: string;
    headline: string;
    summary: string;
    observations: string[];
    highlights: string[];
  };
  hasClosingNote: boolean;
} {
  const [p1, p2, p3, p4] = doc.pages;
  const hasClosingNote = Boolean(p4.closingNote?.trim());

  const observations = [
    p1.deck,
    p2.headline,
    p2.deck,
    p2.leadNarrative,
    p3.headline,
    p3.deck,
    p3.leadNarrative,
    p4.headline,
    p4.deck,
    p4.leadNarrative,
    ...p2.annotations.map((ann) => ann.detail),
  ];

  const highlights = [
    ...(hasClosingNote ? [p4.closingNote!.trim()] : []),
    ...p2.annotations.map((ann) => ann.label),
  ];

  return {
    input: {
      sourceLanguage: 'auto',
      targetLanguage,
      headline: p1.headline,
      summary: p1.leadNarrative,
      observations,
      highlights,
    },
    hasClosingNote,
  };
}

/**
 * Applies a translateBooklet response back onto the matching BookletDocument pages
 * in place, falling back to the source string if any slot is missing.
 */
export function applyTranslationToBooklet(
  doc: BookletDocument,
  output: BookletTranslationOutput,
  hasClosingNote: boolean
): BookletDocument {
  const [p1, p2, p3, p4] = doc.pages;
  const obs = output.observations;
  const hi = output.highlights;
  const pick = (list: string[], idx: number, fallback: string): string => {
    const val = list[idx]?.trim();
    return val ? val : fallback;
  };

  const labelOffset = hasClosingNote ? 1 : 0;
  const updatedAnnotations = p2.annotations.map((ann, idx) => ({
    ...ann,
    label: pick(hi, labelOffset + idx, ann.label),
    detail: pick(obs, 10 + idx, ann.detail),
  }));

  return {
    ...doc,
    pages: [
      {
        ...p1,
        headline: output.headline.trim() || p1.headline,
        deck: pick(obs, 0, p1.deck),
        leadNarrative: output.summary.trim() || p1.leadNarrative,
      },
      {
        ...p2,
        headline: pick(obs, 1, p2.headline),
        deck: pick(obs, 2, p2.deck),
        leadNarrative: pick(obs, 3, p2.leadNarrative),
        annotations: updatedAnnotations,
      },
      {
        ...p3,
        headline: pick(obs, 4, p3.headline),
        deck: pick(obs, 5, p3.deck),
        leadNarrative: pick(obs, 6, p3.leadNarrative),
      },
      {
        ...p4,
        headline: pick(obs, 7, p4.headline),
        deck: pick(obs, 8, p4.deck),
        leadNarrative: pick(obs, 9, p4.leadNarrative),
        closingNote: hasClosingNote ? pick(hi, 0, p4.closingNote ?? '') : p4.closingNote,
      },
    ],
  };
}
