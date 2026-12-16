import type {
  BookletAggregatedData,
  BookletAnnotation,
  BookletPageCopy,
  BookletPeriodMetadata,
} from '../../../shared/types.ts';

function getPageHeadlines(reportType: BookletPeriodMetadata['reportType']) {
  if (reportType === 'weekly') {
    return {
      p1: 'This Week in Music',
      p2: 'The Weekly Flow',
      p3: 'Artists in Rotation',
      p4: 'Genre & Reflections',
    };
  }
  if (reportType === 'monthly') {
    return {
      p1: 'The Month in Music',
      p2: 'A Month in Three Movements',
      p3: 'The Artists Who Stayed',
      p4: 'A Landscape of Sound',
    };
  }
  return {
    p1: 'The Year in Music',
    p2: 'A Year in Motion',
    p3: 'The Soundtrack of Your Year',
    p4: 'Your Year in Sound',
  };
}

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function buildEmptyPages(period: BookletPeriodMetadata): [
  BookletPageCopy,
  BookletPageCopy,
  BookletPageCopy,
  BookletPageCopy,
] {
  const h = getPageHeadlines(period.reportType);
  const emptyReason = period.isFuture
    ? `${period.periodLabel} (${period.periodSubtitle}) has not started yet in Asia/Makassar (WITA).`
    : `No normalized scrobbles were recorded between ${period.periodSubtitle} in Asia/Makassar (WITA).`;

  return [
    {
      pageNumber: 1,
      folio: '01/04',
      sectionKicker: 'THE LISTENING OVERVIEW',
      headline: h.p1,
      deck: `No recorded playback for ${period.periodLabel}`,
      leadNarrative: `${emptyReason} Neecap Music preserves honest reporting and never fabricates listening metrics or placeholder plays.`,
      annotations: [
        {
          id: 'empty-scope',
          label: 'Zero Records in Period',
          detail: `Evaluated strict UTC interval matching ${period.startLocalIso} to ${period.endLocalInclusiveIso} (WITA).`,
        },
      ],
    },
    {
      pageNumber: 2,
      folio: '02/04',
      sectionKicker: 'THE LISTENING FLOW',
      headline: h.p2,
      deck: 'Timeline cadence unavailable without scrobble timestamps',
      leadNarrative:
        'Once listening history for this window is synced from ListenBrainz or imported via CSV/JSON, daily and period progressions will trace peaks, quiet days, and streaks here.',
      annotations: [],
    },
    {
      pageNumber: 3,
      folio: '03/04',
      sectionKicker: 'THE ARTISTS AND ALBUMS',
      headline: h.p3,
      deck: 'Artist, album, and track rotations remain empty',
      leadNarrative:
        'No artist, album, or track rankings were generated because zero scrobble events fell inside the selected period boundaries.',
      annotations: [],
    },
    {
      pageNumber: 4,
      folio: '04/04',
      sectionKicker: 'THE LISTENING LANDSCAPE',
      headline: h.p4,
      deck: 'Genre, rhythm, and reflection await listening history',
      leadNarrative:
        'Select another period with recorded scrobbles or run a ListenBrainz sync from Settings, then click Generate Booklet to compile a new edition.',
      annotations: [],
      closingNote: `Edition status: ${period.status} · Reporting Authority: ${period.timezoneLabel}.`,
    },
  ];
}

export function generateBookletNarratives(
  period: BookletPeriodMetadata,
  data: BookletAggregatedData
): {
  pages: [BookletPageCopy, BookletPageCopy, BookletPageCopy, BookletPageCopy];
  limitations: string[];
} {
  if (data.isEmpty) {
    return {
      pages: buildEmptyPages(period),
      limitations: [
        'Zero normalized scrobbles matched the selected half-open UTC boundary for Asia/Makassar.',
      ],
    };
  }

  const h = getPageHeadlines(period.reportType);
  const leadArtist = data.topArtists[0] ?? null;
  const leadTrack = data.topTracks[0] ?? null;
  const leadGenre = data.genres.items[0] ?? null;
  const { totals, discovery, comparison, highlights, rhythm } = data;
  const isSparse = totals.scrobbles < 8 || totals.activeDays <= 1;

  // --- PAGE 01: THE LISTENING OVERVIEW ---
  let p1Deck = `${formatNumber(totals.scrobbles)} scrobbles across ${formatNumber(totals.uniqueArtists)} artists`;
  if (period.isPartial) {
    p1Deck = `${p1Deck} (${totals.activeDays} of ${totals.elapsedDaysInPeriod} elapsed days active)`;
  } else {
    p1Deck = `${p1Deck} across ${totals.activeDays} active days`;
  }

  const p1LeadParts: string[] = [];
  if (isSparse) {
    p1LeadParts.push(
      `This edition captures a quiet ${period.reportType} window (${period.periodSubtitle}), logging ${formatNumber(totals.scrobbles)} discrete plays across ${formatNumber(totals.uniqueTracks)} tracks.`
    );
  } else {
    const partialClause = period.isPartial
      ? `Through day ${totals.elapsedDaysInPeriod} of ${totals.totalDaysInPeriod} in ${period.timezoneLabel},`
      : `Across ${period.periodSubtitle} in ${period.timezoneLabel},`;
    p1LeadParts.push(
      `${partialClause} you logged ${formatNumber(totals.scrobbles)} scrobbles spanning ${formatNumber(totals.uniqueArtists)} artists and ${formatNumber(totals.uniqueTracks)} distinct tracks.`
    );
  }

  if (leadArtist) {
    if (leadArtist.share >= 25) {
      p1LeadParts.push(
        `${leadArtist.name} anchored the period with ${formatNumber(leadArtist.count)} plays (${leadArtist.share}% of total volume).`
      );
    } else if (leadTrack) {
      p1LeadParts.push(
        `${leadArtist.name} led rotation (${leadArtist.share}% share), while "${leadTrack.name}" stood out as your most-repeated track (${leadTrack.count} plays).`
      );
    }
  }

  if (comparison.hasPriorPeriodData && comparison.priorScrobbles >= 5 && comparison.scrobbleDeltaPct !== null) {
    const absPct = Math.abs(comparison.scrobbleDeltaPct);
    if (absPct >= 10) {
      const dir = comparison.scrobbleDelta > 0 ? 'up' : 'down';
      p1LeadParts.push(
        `Overall volume moved ${dir} ${absPct}% compared to ${comparison.priorPeriodLabel} (${formatNumber(comparison.priorScrobbles)} plays).`
      );
    } else {
      p1LeadParts.push(
        `Volume held steady near ${comparison.priorPeriodLabel} (${formatNumber(comparison.priorScrobbles)} plays).`
      );
    }
  }

  const p1Annotations: BookletAnnotation[] = [];
  if (leadArtist) {
    p1Annotations.push({
      id: 'p1-lead-artist',
      label: 'Dominant Voice',
      detail: `${leadArtist.name} contributed ${leadArtist.count} plays across ${leadArtist.uniqueTracks} tracks.`,
    });
  }
  if (totals.longestStreakDays >= 2) {
    p1Annotations.push({
      id: 'p1-streak',
      label: `${totals.longestStreakDays}-Day Streak`,
      detail: `Longest unbroken run of consecutive listening days in WITA.`,
    });
  }

  // --- PAGE 02: THE LISTENING FLOW ---
  const peakPt = highlights.peakTimelinePoint;
  const quietPt = highlights.quietestActivePoint;
  const p2Annotations: BookletAnnotation[] = [];

  if (peakPt) {
    p2Annotations.push({
      id: 'p2-peak',
      label: `Peak: ${peakPt.label}`,
      detail: `${formatNumber(peakPt.count)} scrobbles across ${peakPt.uniqueArtists} artists${peakPt.topGenre ? `, led by ${peakPt.topGenre}` : ''}.`,
      targetKey: peakPt.key,
    });
  }
  if (quietPt && peakPt && peakPt.count >= quietPt.count * 2) {
    p2Annotations.push({
      id: 'p2-contrast',
      label: `Lightest Active: ${quietPt.label}`,
      detail: `${formatNumber(quietPt.count)} scrobbles — ${Math.round((peakPt.count / Math.max(1, quietPt.count)) * 10) / 10}× quieter than the peak.`,
      targetKey: quietPt.key,
    });
  }
  if (highlights.zeroDaysCount > 0 && totals.activeDays > 0) {
    p2Annotations.push({
      id: 'p2-silent-days',
      label: `${highlights.zeroDaysCount} Silent ${highlights.zeroDaysCount === 1 ? 'Day' : 'Days'}`,
      detail: `Zero-play calendar days out of ${totals.elapsedDaysInPeriod} elapsed WITA days.`,
    });
  }

  let p2Deck = 'Chronological momentum in Asia/Makassar';
  if (peakPt) {
    p2Deck = `Activity crested on ${peakPt.label} (${formatNumber(peakPt.count)} plays), averaging ${totals.avgPerActiveDay} plays per active day`;
  }

  const p2Narrative = (() => {
    if (isSparse) {
      return `With ${totals.activeDays} active day${totals.activeDays === 1 ? '' : 's'} recorded in this window, listening unfolded in brief isolated sessions rather than a continuous daily arc.`;
    }
    const base = peakPt
      ? `Listening intensity peaked during ${peakPt.label} with ${formatNumber(peakPt.count)} scrobbles.`
      : `Listening spanned ${totals.activeDays} active days.`;
    const consistency =
      totals.longestStreakDays >= 4
        ? `A ${totals.longestStreakDays}-day unbroken streak anchored the period's cadence.`
        : highlights.zeroDaysCount > Math.floor(totals.elapsedDaysInPeriod / 2)
        ? `Listening arrived in focused bursts separated by ${highlights.zeroDaysCount} silent days.`
        : `Playback remained fairly evenly paced at ${totals.avgPerActiveDay} plays per active day.`;
    return `${base} ${consistency}`;
  })();

  // --- PAGE 03: THE ARTISTS AND ALBUMS ---
  const top3Share = Number(
    data.topArtists
      .slice(0, 3)
      .reduce((acc, a) => acc + a.share, 0)
      .toFixed(1)
  );
  const hasHistoryComparison = discovery.newArtistsCount + discovery.returningArtistsCount > 0;
  const discoveryHigh = discovery.newArtistSharePct >= 35;

  let p3Deck = `${formatNumber(totals.uniqueArtists)} unique artists · Top 3 represent ${top3Share}% of plays`;
  if (hasHistoryComparison && discovery.newArtistsCount > 0) {
    p3Deck = `${discovery.newArtistsCount} newly discovered artist${discovery.newArtistsCount === 1 ? '' : 's'} alongside ${discovery.returningArtistsCount} returning favorites`;
  }

  const p3NarrativeParts: string[] = [];
  if (leadArtist) {
    p3NarrativeParts.push(
      `Your rotation centered around ${leadArtist.name} (${leadArtist.count} plays)${
        data.topAlbums[0] ? `, with "${data.topAlbums[0].name}" leading album listens (${data.topAlbums[0].count})` : ''
      }.`
    );
  }
  if (discovery.newArtistsCount > 0) {
    p3NarrativeParts.push(
      discoveryHigh
        ? `Exploration defined this window: ${discovery.newArtistsCount} first-time artists generated ${discovery.newArtistSharePct}% of your plays.`
        : `Familiar voices anchored the rotation (${100 - discovery.newArtistSharePct}% returning plays), balanced by ${discovery.newArtistsCount} new artist discoveries.`
    );
  } else {
    p3NarrativeParts.push(
      `Repeat intensity averaged ${totals.avgPerTrack} plays per unique track (${discovery.trackRepeatPct}% repeat ratio).`
    );
  }

  const p3Annotations: BookletAnnotation[] = [];
  const biggestClimber = data.topArtists
    .filter((a) => a.rankDelta !== null && a.rankDelta > 0)
    .sort((a, b) => (b.rankDelta ?? 0) - (a.rankDelta ?? 0))[0];
  if (biggestClimber) {
    p3Annotations.push({
      id: 'p3-climber',
      label: `Rising: ${biggestClimber.name}`,
      detail: `Climbed +${biggestClimber.rankDelta} position${biggestClimber.rankDelta === 1 ? '' : 's'} from #${biggestClimber.previousRank} to #${biggestClimber.rank}.`,
    });
  }
  const topNewcomer = data.topArtists.find((a) => a.isNewDiscovery);
  if (topNewcomer) {
    p3Annotations.push({
      id: 'p3-newcomer',
      label: `Highest Debut: ${topNewcomer.name}`,
      detail: `Entered at #${topNewcomer.rank} (${topNewcomer.count} plays) with no prior plays before ${period.startLocalIso}.`,
    });
  }

  // --- PAGE 04: THE LISTENING LANDSCAPE ---
  const p4Annotations: BookletAnnotation[] = [];
  if (leadGenre) {
    p4Annotations.push({
      id: 'p4-genre',
      label: `Primary Palette: ${leadGenre.name}`,
      detail: `${leadGenre.share}% of period scrobbles across ${leadGenre.uniqueArtists} artists.`,
    });
  }
  if (rhythm.peakHour && rhythm.peakWeekday) {
    p4Annotations.push({
      id: 'p4-rhythm',
      label: `Peak Window: ${rhythm.peakWeekday.label} · ${rhythm.peakHour.label} WITA`,
      detail: `${rhythm.dominantDaypartLabel || 'Peak daypart'} carried your highest concentration of plays.`,
    });
  }

  const p4Deck = leadGenre
    ? `${leadGenre.name} led the sonic palette (${leadGenre.share}%), peaking around ${rhythm.peakHour?.label ?? 'evening'} WITA`
    : `Temporal listening habits and catalog diversity in ${period.timezoneLabel}`;

  const p4NarrativeParts: string[] = [];
  if (data.genres.coveragePct > 0 && leadGenre) {
    const secondGenre = data.genres.items[1];
    p4NarrativeParts.push(
      secondGenre
        ? `${leadGenre.name} (${leadGenre.share}%) and ${secondGenre.name} (${secondGenre.share}%) shaped most of your enriched catalog (${data.genres.coveragePct}% genre tag coverage).`
        : `${leadGenre.name} accounted for ${leadGenre.share}% of scrobbles across ${data.genres.coveragePct}% genre-enriched plays.`
    );
  } else {
    p4NarrativeParts.push(
      'Genre tags are currently unenriched for this period; run Metadata Enrichment in Settings to illuminate genre shifts.'
    );
  }
  if (rhythm.peakHour && rhythm.peakWeekday) {
    p4NarrativeParts.push(
      `Your clock leaned toward ${rhythm.dominantDaypartLabel?.toLowerCase() ?? 'consistent hours'}, with ${rhythm.peakWeekday.label} (${rhythm.peakWeekday.share}%) and the ${rhythm.peakHour.label} WITA hour standing out.`
    );
  }

  const closingNote = (() => {
    const paceLabel =
      discovery.artistDiversityPct >= 45
        ? 'wide-ranging exploration'
        : discovery.trackRepeatPct >= 45
        ? 'deep repeat immersion'
        : 'balanced rotation';
    return `${period.periodLabel} unfolded as a period of ${paceLabel}: ${formatNumber(totals.scrobbles)} scrobbles across ${formatNumber(totals.uniqueArtists)} artists in ${period.timezoneLabel}.`;
  })();

  const limitations: string[] = [
    'Playback duration is not present in the NormalizedScrobble schema; volume metrics measure discrete scrobble events rather than minutes.',
  ];
  if (data.artistOrigins.coveredScrobbles > 0) {
    limitations.push(
      `Origin geography reflects MusicBrainz artist origin metadata (${data.artistOrigins.coveragePct}% coverage), not the listener's physical GPS location.`
    );
  } else {
    limitations.push(
      'Listener physical location and enriched artist origin areas are unavailable for this period.'
    );
  }
  if (data.genres.missingScrobbles > 0) {
    limitations.push(
      `${formatNumber(data.genres.missingScrobbles)} of ${formatNumber(totals.scrobbles)} scrobbles lack MusicBrainz/ListenBrainz genre metadata.`
    );
  }

  return {
    pages: [
      {
        pageNumber: 1,
        folio: '01/04',
        sectionKicker: 'THE LISTENING OVERVIEW',
        headline: h.p1,
        deck: p1Deck,
        leadNarrative: p1LeadParts.join(' '),
        annotations: p1Annotations,
      },
      {
        pageNumber: 2,
        folio: '02/04',
        sectionKicker: 'THE LISTENING FLOW',
        headline: h.p2,
        deck: p2Deck,
        leadNarrative: p2Narrative,
        annotations: p2Annotations,
      },
      {
        pageNumber: 3,
        folio: '03/04',
        sectionKicker: 'THE ARTISTS AND ALBUMS',
        headline: h.p3,
        deck: p3Deck,
        leadNarrative: p3NarrativeParts.join(' '),
        annotations: p3Annotations,
      },
      {
        pageNumber: 4,
        folio: '04/04',
        sectionKicker: 'THE LISTENING LANDSCAPE',
        headline: h.p4,
        deck: p4Deck,
        leadNarrative: p4NarrativeParts.join(' '),
        annotations: p4Annotations,
        closingNote,
      },
    ],
    limitations,
  };
}
