export interface RawGenreTag {
  name: string;
  count?: number;
  isGenre?: boolean;
}

const NOISE_TAGS = new Set([
  'seen live',
  'favorites',
  'favourite',
  'favorite',
  'my music',
  'under 2000 listeners',
  'spotify',
  'american',
  'british',
  'english',
  'japanese',
  'indonesian',
  'german',
  'french',
  'canadian',
  'australian',
  'swedish',
  'korean',
  'male vocalists',
  'female vocalists',
  'band',
  'solo',
  'group',
  'awesome',
  'love',
  'chill',
  'chillout',
  'instrumental',
  'acoustic',
  'cover',
  'live',
  '00s',
  '90s',
  '80s',
  '70s',
  '60s',
  '10s',
  '20s',
  '2000s',
  '2010s',
  '2020s',
  '1990s',
  '1980s',
  '1970s',
]);

const SUBGENRE_TO_MAIN: Record<string, string> = {
  // Punk
  punk: 'Punk',
  'punk rock': 'Punk',
  'pop punk': 'Punk',
  'post-punk': 'Punk',
  'post punk': 'Punk',
  'hardcore punk': 'Punk',
  hardcore: 'Punk',
  emo: 'Punk',
  screamo: 'Punk',
  'skate punk': 'Punk',
  'ska punk': 'Punk',
  'garage punk': 'Punk',
  'art punk': 'Punk',

  // Rock
  rock: 'Rock',
  'alternative rock': 'Rock',
  'indie rock': 'Rock',
  'hard rock': 'Rock',
  'classic rock': 'Rock',
  'post-rock': 'Rock',
  'post rock': 'Rock',
  'progressive rock': 'Rock',
  'prog rock': 'Rock',
  'psychedelic rock': 'Rock',
  'garage rock': 'Rock',
  shoegaze: 'Rock',
  grunge: 'Rock',
  britpop: 'Rock',
  'math rock': 'Rock',
  'art rock': 'Rock',
  'folk rock': 'Rock',
  'blues rock': 'Rock',
  'stoner rock': 'Rock',
  'noise rock': 'Rock',
  'soft rock': 'Rock',
  'glam rock': 'Rock',
  'surf rock': 'Rock',
  krautrock: 'Rock',
  'pop rock': 'Rock',
  'arena rock': 'Rock',
  'southern rock': 'Rock',
  'heartland rock': 'Rock',
  'j-rock': 'Rock',
  rockabilly: 'Rock',

  // Electronic
  electronic: 'Electronic',
  electronica: 'Electronic',
  idm: 'Electronic',
  techno: 'Electronic',
  house: 'Electronic',
  'deep house': 'Electronic',
  'tech house': 'Electronic',
  'ambient techno': 'Electronic',
  trance: 'Electronic',
  'drum and bass': 'Electronic',
  dnb: 'Electronic',
  dubstep: 'Electronic',
  'uk garage': 'Electronic',
  synthwave: 'Electronic',
  vaporwave: 'Electronic',
  glitch: 'Electronic',
  electro: 'Electronic',
  'trip hop': 'Electronic',
  'trip-hop': 'Electronic',
  downtempo: 'Electronic',
  breakbeat: 'Electronic',
  industrial: 'Electronic',
  chillwave: 'Electronic',
  minimal: 'Electronic',
  'minimal techno': 'Electronic',
  edm: 'Electronic',
  'future bass': 'Electronic',
  'acid house': 'Electronic',

  // Pop
  pop: 'Pop',
  synthpop: 'Pop',
  'synth-pop': 'Pop',
  'dream pop': 'Pop',
  'indie pop': 'Pop',
  'art pop': 'Pop',
  electropop: 'Pop',
  'chamber pop': 'Pop',
  'power pop': 'Pop',
  'j-pop': 'Pop',
  'k-pop': 'Pop',
  'city pop': 'Pop',
  'dance-pop': 'Pop',
  'dance pop': 'Pop',
  'teen pop': 'Pop',
  'baroque pop': 'Pop',
  'indo pop': 'Pop',
  'pop soul': 'Pop',
  'sophisti-pop': 'Pop',

  // Hip Hop
  'hip hop': 'Hip Hop',
  'hip-hop': 'Hip Hop',
  rap: 'Hip Hop',
  trap: 'Hip Hop',
  'boom bap': 'Hip Hop',
  'conscious hip hop': 'Hip Hop',
  'lo-fi hip hop': 'Hip Hop',
  'jazz rap': 'Hip Hop',
  drill: 'Hip Hop',
  grime: 'Hip Hop',
  'alternative hip hop': 'Hip Hop',
  'east coast hip hop': 'Hip Hop',
  'west coast hip hop': 'Hip Hop',

  // Jazz
  jazz: 'Jazz',
  'nu jazz': 'Jazz',
  'acid jazz': 'Jazz',
  'modal jazz': 'Jazz',
  bebop: 'Jazz',
  'free jazz': 'Jazz',
  'smooth jazz': 'Jazz',
  'jazz fusion': 'Jazz',
  'spiritual jazz': 'Jazz',
  'cool jazz': 'Jazz',
  'hard bop': 'Jazz',
  swing: 'Jazz',

  // Classical
  classical: 'Classical',
  neoclassical: 'Classical',
  'modern classical': 'Classical',
  'contemporary classical': 'Classical',
  minimalism: 'Classical',
  baroque: 'Classical',
  romantic: 'Classical',
  opera: 'Classical',
  orchestral: 'Classical',
  chamber: 'Classical',
  piano: 'Classical',

  // Metal
  metal: 'Metal',
  'heavy metal': 'Metal',
  'thrash metal': 'Metal',
  'death metal': 'Metal',
  'black metal': 'Metal',
  'doom metal': 'Metal',
  'progressive metal': 'Metal',
  metalcore: 'Metal',
  'nu metal': 'Metal',
  'power metal': 'Metal',
  'sludge metal': 'Metal',
  'symphonic metal': 'Metal',
  'alternative metal': 'Metal',

  // Ambient
  ambient: 'Ambient',
  'dark ambient': 'Ambient',
  drone: 'Ambient',
  'new age': 'Ambient',
  'fourth world': 'Ambient',
  'space ambient': 'Ambient',

  // Indie & Alternative
  indie: 'Indie',
  'lo-fi': 'Indie',
  'bedroom pop': 'Indie',
  alternative: 'Alternative',

  // Folk & Country
  folk: 'Folk',
  'indie folk': 'Folk',
  'folk pop': 'Folk',
  americana: 'Folk',
  'singer-songwriter': 'Folk',
  country: 'Country',
  'alt-country': 'Country',
  bluegrass: 'Country',

  // R&B / Soul / Funk
  'r&b': 'R&B / Soul',
  rnb: 'R&B / Soul',
  'contemporary r&b': 'R&B / Soul',
  'neo soul': 'R&B / Soul',
  'neo-soul': 'R&B / Soul',
  soul: 'R&B / Soul',
  funk: 'R&B / Soul',
  disco: 'R&B / Soul',
  motown: 'R&B / Soul',

  // Blues
  blues: 'Blues',
  'delta blues': 'Blues',
  'chicago blues': 'Blues',

  // Reggae
  reggae: 'Reggae',
  dub: 'Reggae',
  ska: 'Reggae',
  dancehall: 'Reggae',

  // Latin
  latin: 'Latin',
  'bossa nova': 'Latin',
  samba: 'Latin',
  salsa: 'Latin',
  reggaeton: 'Latin',

  // Experimental
  experimental: 'Experimental',
  'avant-garde': 'Experimental',
  noise: 'Experimental',

  // Soundtrack
  soundtrack: 'Soundtrack',
  'film score': 'Soundtrack',
  'video game music': 'Soundtrack',
  anime: 'Soundtrack',
};

const BROAD_GENRE_NAMES = new Set([
  'punk',
  'rock',
  'electronic',
  'pop',
  'hip hop',
  'hip-hop',
  'jazz',
  'classical',
  'metal',
  'ambient',
  'indie',
  'alternative',
  'folk',
  'country',
  'r&b',
  'rnb',
  'soul',
  'funk',
  'blues',
  'reggae',
  'latin',
  'experimental',
  'soundtrack',
]);

const SPECIAL_UPPER: Record<string, string> = {
  idm: 'IDM',
  edm: 'EDM',
  dnb: 'DnB',
  'r&b': 'R&B',
  rnb: 'R&B',
  'j-pop': 'J-Pop',
  'k-pop': 'K-Pop',
  'j-rock': 'J-Rock',
  'uk garage': 'UK Garage',
  'lo-fi': 'Lo-Fi',
  'lo-fi hip hop': 'Lo-Fi Hip Hop',
  'hip hop': 'Hip Hop',
  'hip-hop': 'Hip Hop',
  'r&b / soul': 'R&B / Soul',
};

const MAX_GENRE_FORMAT_CACHE = 512;
const formatGenreNameCache = new Map<string, string>();
const MAX_DERIVED_GENRE_CACHE = 1024;
const derivedGenreFromNamesCache = new Map<
  string,
  { mainGenre: string | null; subGenre: string | null }
>();

export function formatGenreName(raw: string): string {
  const clean = raw.trim().toLowerCase();
  const cached = formatGenreNameCache.get(clean);
  if (cached !== undefined) return cached;
  const formatted = SPECIAL_UPPER[clean] || clean.replace(/\b\w/g, (c) => c.toUpperCase());
  if (clean.length <= 64) {
    if (formatGenreNameCache.size >= MAX_GENRE_FORMAT_CACHE) {
      formatGenreNameCache.clear();
    }
    formatGenreNameCache.set(clean, formatted);
  }
  return formatted;
}

export function deriveMainAndSubGenreFromNames(tagNames: readonly string[]): {
  mainGenre: string | null;
  subGenre: string | null;
} {
  if (tagNames.length === 0) return { mainGenre: null, subGenre: null };
  const canCache = tagNames.length <= 16;
  const cacheKey = canCache ? tagNames.join('\u001f') : '';
  if (canCache) {
    const cached = derivedGenreFromNamesCache.get(cacheKey);
    if (cached) return cached;
  }

  let bestScore = -1;
  let bestName = '';
  let secondScore = -1;
  let secondName = '';
  let broadScore = -1;
  let broadName = '';
  const seen = tagNames.length > 1 ? new Set<string>() : null;

  for (let i = 0; i < tagNames.length; i++) {
    const clean = tagNames[i]?.trim().toLowerCase();
    if (!clean || clean.length < 2) continue;
    if (seen) {
      if (seen.has(clean)) continue;
      seen.add(clean);
    }
    if (NOISE_TAGS.has(clean)) continue;
    if (/^\d{4}$/.test(clean)) continue;

    const weight = 1 + (SUBGENRE_TO_MAIN[clean] ? 10 : 0);
    if (weight > bestScore) {
      secondScore = bestScore;
      secondName = bestName;
      bestScore = weight;
      bestName = clean;
    } else if (weight > secondScore) {
      secondScore = weight;
      secondName = clean;
    }
    if (BROAD_GENRE_NAMES.has(clean) && weight > broadScore) {
      broadScore = weight;
      broadName = clean;
    }
  }

  let result: { mainGenre: string | null; subGenre: string | null };
  if (!bestName) {
    result = { mainGenre: null, subGenre: null };
  } else {
    const mappedParent = SUBGENRE_TO_MAIN[bestName];
    let mainGenre: string;
    let subGenre: string | null = null;

    if (mappedParent) {
      mainGenre = mappedParent;
      if (bestName !== mappedParent.toLowerCase()) {
        subGenre = formatGenreName(bestName);
      } else if (secondName) {
        const cand = formatGenreName(secondName);
        subGenre = cand !== mainGenre ? cand : null;
      }
    } else if (broadName) {
      mainGenre = SUBGENRE_TO_MAIN[broadName] || formatGenreName(broadName);
      for (let i = 0; i < tagNames.length; i++) {
        const clean = tagNames[i]?.trim().toLowerCase();
        if (!clean || clean === broadName || clean.length < 2 || NOISE_TAGS.has(clean) || /^\d{4}$/.test(clean)) {
          continue;
        }
        const cand = formatGenreName(clean);
        if (cand !== mainGenre) {
          subGenre = cand;
          break;
        }
      }
    } else {
      mainGenre = formatGenreName(bestName);
      if (secondName) {
        const cand = formatGenreName(secondName);
        subGenre = cand !== mainGenre ? cand : null;
      }
    }
    result = { mainGenre, subGenre };
  }

  if (canCache) {
    if (derivedGenreFromNamesCache.size >= MAX_DERIVED_GENRE_CACHE) {
      derivedGenreFromNamesCache.clear();
    }
    derivedGenreFromNamesCache.set(cacheKey, result);
  }
  return result;
}

export function deriveMainAndSubGenre(rawTags: RawGenreTag[]): {
  mainGenre: string | null;
  subGenre: string | null;
  cleanTags: string[];
} {
  const deduped = new Map<string, { name: string; score: number; isGenre: boolean }>();

  for (const t of rawTags) {
    const clean = t.name?.trim().toLowerCase();
    if (!clean || clean.length < 2) continue;
    if (NOISE_TAGS.has(clean)) continue;
    if (/^\d{4}$/.test(clean)) continue;

    // Official MusicBrainz genres receive a strong boost over untyped tags
    const weight = (t.count ?? 1) + (t.isGenre ? 50 : 0) + (SUBGENRE_TO_MAIN[clean] ? 10 : 0);
    const prev = deduped.get(clean);
    if (!prev || weight > prev.score) {
      deduped.set(clean, {
        name: clean,
        score: weight,
        isGenre: Boolean(t.isGenre),
      });
    }
  }

  const ranked = Array.from(deduped.values()).sort((a, b) => b.score - a.score);
  if (ranked.length === 0) {
    return { mainGenre: null, subGenre: null, cleanTags: [] };
  }

  const cleanTags = ranked.slice(0, 6).map((r) => formatGenreName(r.name));

  // Find the top specific subgenre and broad main genre
  const topTag = ranked[0];
  const mappedParent = SUBGENRE_TO_MAIN[topTag.name];
  const explicitBroad = ranked.find((r) => BROAD_GENRE_NAMES.has(r.name));

  let mainGenre: string;
  let subGenre: string | null = null;

  if (mappedParent) {
    mainGenre = mappedParent;
    if (topTag.name !== mappedParent.toLowerCase()) {
      subGenre = formatGenreName(topTag.name);
    } else {
      const nextSub = ranked.find(
        (r) => r.name !== topTag.name && formatGenreName(r.name) !== mainGenre
      );
      subGenre = nextSub ? formatGenreName(nextSub.name) : null;
    }
  } else if (explicitBroad) {
    mainGenre = SUBGENRE_TO_MAIN[explicitBroad.name] || formatGenreName(explicitBroad.name);
    const nextSub = ranked.find(
      (r) => r.name !== explicitBroad.name && formatGenreName(r.name) !== mainGenre
    );
    subGenre = nextSub ? formatGenreName(nextSub.name) : null;
  } else {
    mainGenre = formatGenreName(topTag.name);
    const nextSub = ranked.find((r) => formatGenreName(r.name) !== mainGenre);
    subGenre = nextSub ? formatGenreName(nextSub.name) : null;
  }

  return { mainGenre, subGenre, cleanTags };
}
