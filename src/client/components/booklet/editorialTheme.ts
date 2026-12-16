import type { BookletReportType } from '../../../shared/types.ts';

export interface EditionPalette {
  name: string;
  accentLight: string;
  accentDark: string;
  accentSoftLight: string;
  accentSoftDark: string;
  secondaryLight: string;
  secondaryDark: string;
  shadesLight: [string, string, string, string, string];
  shadesDark: [string, string, string, string, string];
}

const EDITION_PALETTES: Record<BookletReportType, EditionPalette> = {
  // Weekly: Muted Slate Cobalt + warm vermilion inflection
  weekly: {
    name: 'Cobalt Editorial',
    accentLight: '#24477A',
    accentDark: '#8FB1E9',
    accentSoftLight: '#EDF1F7',
    accentSoftDark: '#1E2735',
    secondaryLight: '#B44A2B',
    secondaryDark: '#E08B67',
    shadesLight: ['#24477A', '#476A9C', '#B44A2B', '#6E7F94', '#A8B1BD'],
    shadesDark: ['#8FB1E9', '#6C90CC', '#E08B67', '#8996A8', '#525B69'],
  },
  // Monthly: Restrained Vermilion / Coral + slate counterpoint
  monthly: {
    name: 'Vermilion Press',
    accentLight: '#A84224',
    accentDark: '#E38D6F',
    accentSoftLight: '#F8EFEA',
    accentSoftDark: '#2E1F1A',
    secondaryLight: '#2C4B73',
    secondaryDark: '#93B4DF',
    shadesLight: ['#A84224', '#C4684B', '#2C4B73', '#7D746B', '#B8B0A6'],
    shadesDark: ['#E38D6F', '#CC7256', '#93B4DF', '#A39B90', '#5E5952'],
  },
  // Yearly: Deep Editorial Indigo-Slate + bronze-coral highlight
  yearly: {
    name: 'Archival Indigo',
    accentLight: '#1E3A5F',
    accentDark: '#93B7E8',
    accentSoftLight: '#EEF2F6',
    accentSoftDark: '#1C2530',
    secondaryLight: '#B35334',
    secondaryDark: '#DF9274',
    shadesLight: ['#1E3A5F', '#4A678C', '#B35334', '#727D8A', '#ADB4BD'],
    shadesDark: ['#93B7E8', '#6B90C2', '#DF9274', '#8B94A1', '#535A64'],
  },
};

export function getEditionPalette(reportType: BookletReportType): EditionPalette {
  return EDITION_PALETTES[reportType] || EDITION_PALETTES.weekly;
}
