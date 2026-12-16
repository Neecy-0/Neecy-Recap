import { v4 as uuidv4 } from 'uuid';
import type {
  BookletAvailablePeriodsResponse,
  BookletDocument,
  BookletGenerateRequest,
} from '../../../shared/types.ts';
import { store } from '../../persistence/store.ts';
import { aggregateBookletData } from './bookletAggregationService.ts';
import { generateBookletNarratives } from './bookletNarrativeService.ts';
import {
  getAvailableBookletPeriods,
  validateAndResolveBookletPeriod,
} from './bookletPeriodService.ts';

export function getBookletAvailablePeriods(now: Date = new Date()): BookletAvailablePeriodsResponse {
  return getAvailableBookletPeriods(store.getNormalizedScrobbles(), now);
}

export function generateBookletReport(
  request: BookletGenerateRequest,
  now: Date = new Date()
): BookletDocument {
  const { period, previousPeriod } = validateAndResolveBookletPeriod(request, now);
  const scrobbles = store.getNormalizedScrobbles();
  const artists = store.getArtists();
  const albums = store.getAlbums();

  const data = aggregateBookletData(scrobbles, artists, albums, period, previousPeriod, now);
  const { pages, limitations } = generateBookletNarratives(period, data);

  return {
    id: uuidv4(),
    generatedAtUtc: now.toISOString(),
    period,
    data,
    pages,
    limitations,
  };
}
