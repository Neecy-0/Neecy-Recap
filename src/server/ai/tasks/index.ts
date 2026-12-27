/**
 * AI task registry.
 * Exports all task implementations: genreClassify, bookletSummary,
 * translateBooklet, metadataCorrection.
 * Tasks only import ports; they never access the database or know concrete providers.
 */

export {
  genreClassifyTask,
  type GenreClassifyInput,
  type GenreClassifyOutput,
  runGenreClassify,
  runGenreClassifyBatch,
} from './genreClassify.ts';

export {
  bookletSummaryTask,
  type BookletSummaryInput,
  type BookletSummaryOutput,
  runBookletSummary,
  runBookletSummaryBatch,
} from './bookletSummary.ts';

export {
  translateBookletTask,
  type TranslateBookletInput,
  type TranslateBookletOutput,
  runTranslateBooklet,
  runTranslateBookletBatch,
} from './translateBooklet.ts';

export {
  metadataCorrectionTask,
  type MetadataCorrectionInput,
  type MetadataCorrectionOutput,
  runMetadataCorrection,
  runMetadataCorrectionBatch,
} from './metadataCorrection.ts';

/** All registered tasks, keyed by task id. */
export const TASKS: Record<string, { id: string; version: number }> = {
  genreClassify: { id: 'genreClassify', version: 1 },
  bookletSummary: { id: 'bookletSummary', version: 1 },
  translateBooklet: { id: 'translateBooklet', version: 1 },
  metadataCorrection: { id: 'metadataCorrection', version: 1 },
};