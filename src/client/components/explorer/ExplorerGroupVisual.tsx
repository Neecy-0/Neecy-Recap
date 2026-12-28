import React, { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import type { DimensionKey } from '../../../shared/types.ts';

/**
 * Crisp inline vector icon of a half note (minim) with a fermata symbol directly above it.
 * Used as the fallback artwork across Data Explorer whenever cover art is missing or fails to load.
 */
export const FermataHalfNoteIcon: React.FC<{ className?: string }> = ({
  className = 'w-6 h-6 text-ink-muted',
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    {/* Fermata arch + center dot */}
    <path
      d="M5.5 8.5C7 3.8 17 3.8 18.5 8.5"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
    <circle cx="12" cy="7.5" r="1.2" fill="currentColor" />
    {/* Half note (hollow oval head + vertical stem on right) */}
    <ellipse
      cx="9.6"
      cy="18.2"
      rx="3.45"
      ry="2.25"
      transform="rotate(-18 9.6 18.2)"
      stroke="currentColor"
      strokeWidth="1.7"
    />
    <line
      x1="12.9"
      y1="17.3"
      x2="12.9"
      y2="10.4"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    />
  </svg>
);

const COUNTRY_ALIASES: Record<string, string> = {
  uk: 'GB',
  gb: 'GB',
  'united kingdom': 'GB',
  england: 'GB',
  scotland: 'GB',
  wales: 'GB',
  'northern ireland': 'GB',
  'great britain': 'GB',
  us: 'US',
  usa: 'US',
  'united states': 'US',
  'united states of america': 'US',
  indonesia: 'ID',
  japan: 'JP',
  'south korea': 'KR',
  'korea, republic of': 'KR',
  'republic of korea': 'KR',
  korea: 'KR',
  'north korea': 'KP',
  'korea, democratic people’s republic of': 'KP',
  'russian federation': 'RU',
  russia: 'RU',
  'viet nam': 'VN',
  vietnam: 'VN',
  'czech republic': 'CZ',
  czechia: 'CZ',
  turkey: 'TR',
  'türkiye': 'TR',
  'turkiye': 'TR',
  taiwan: 'TW',
  'taiwan, province of china': 'TW',
  'hong kong': 'HK',
  'iran, islamic republic of': 'IR',
  iran: 'IR',
  'venezuela, bolivarian republic of': 'VE',
  venezuela: 'VE',
  'bolivia, plurinational state of': 'BO',
  bolivia: 'BO',
  'syrian arab republic': 'SY',
  syria: 'SY',
  'palestine, state of': 'PS',
  palestine: 'PS',
  'tanzania, united republic of': 'TZ',
  tanzania: 'TZ',
  'moldova, republic of': 'MD',
  moldova: 'MD',
  'brunei darussalam': 'BN',
  brunei: 'BN',
  "lao people's democratic republic": 'LA',
  laos: 'LA',
  'ivory coast': 'CI',
  "côte d'ivoire": 'CI',
  "cote d'ivoire": 'CI',
};

let cachedRegionNameToCode: Map<string, string> | null = null;

function getRegionNameToCodeMap(): Map<string, string> {
  if (cachedRegionNameToCode) return cachedRegionNameToCode;
  const map = new Map<string, string>();
  for (const [name, code] of Object.entries(COUNTRY_ALIASES)) {
    map.set(name, code);
  }

  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      const displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (let i = 0; i < alphabet.length; i++) {
        for (let j = 0; j < alphabet.length; j++) {
          const code = `${alphabet[i]}${alphabet[j]}`;
          const name = displayNames.of(code);
          if (name && name !== code && !/^\d+$/.test(name)) {
            const key = name.trim().toLowerCase();
            if (!map.has(key)) {
              map.set(key, code);
            }
          }
        }
      }
    }
  } catch {
    // Keep explicit alias map if Intl.DisplayNames is unavailable
  }

  cachedRegionNameToCode = map;
  return map;
}

function normalizeIso2(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === 'UK') return 'GB';
  if (/^[A-Z]{2}$/.test(cleaned) && cleaned !== 'XX' && cleaned !== 'XW' && cleaned !== 'UN') {
    return cleaned;
  }
  return null;
}

export function resolveCountryCode(
  areaLabel?: string | null,
  explicitCountryCode?: string | null
): string | null {
  const fromExplicit = normalizeIso2(explicitCountryCode);
  if (fromExplicit) return fromExplicit;

  if (!areaLabel) return null;
  const trimmed = areaLabel.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unavailable' || trimmed === '__unavailable__') {
    return null;
  }

  const directIso = normalizeIso2(trimmed);
  if (directIso) return directIso;

  const lower = trimmed.toLowerCase();
  const map = getRegionNameToCodeMap();
  return map.get(lower) ?? null;
}

export function countryCodeToFlagEmoji(iso2: string): string {
  const code = iso2.toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return '';
  const A = 0x1f1e6;
  return String.fromCodePoint(A + (code.charCodeAt(0) - 65), A + (code.charCodeAt(1) - 65));
}

interface ExplorerGroupVisualProps {
  dimension: DimensionKey;
  label: string;
  coverArtUrl?: string | null;
  countryCode?: string | null;
}

export const ExplorerGroupVisual: React.FC<ExplorerGroupVisualProps> = ({
  dimension,
  label,
  coverArtUrl,
  countryCode,
}) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [coverArtUrl]);

  if (dimension === 'area') {
    const resolved = resolveCountryCode(label, countryCode);
    const flag = resolved ? countryCodeToFlagEmoji(resolved) : '';
    return (
      <span
        className="w-10 h-10 shrink-0 bg-surface-muted border border-border overflow-hidden flex items-center justify-center select-none"
        aria-hidden="true"
      >
        {flag ? (
          <span className="text-[22px] leading-none" title={resolved ?? undefined}>
            {flag}
          </span>
        ) : (
          <Globe className="w-4 h-4 text-ink-muted" />
        )}
      </span>
    );
  }

  if (dimension === 'track' || dimension === 'artist' || dimension === 'album') {
    return (
      <span className="w-10 h-10 shrink-0 bg-surface-muted border border-border overflow-hidden flex items-center justify-center">
        {coverArtUrl && !failed ? (
          <img
            src={coverArtUrl}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(true)}
            className="w-full h-full object-cover"
          />
        ) : (
          <FermataHalfNoteIcon className="w-6 h-6 text-ink-muted" />
        )}
      </span>
    );
  }

  return null;
};
