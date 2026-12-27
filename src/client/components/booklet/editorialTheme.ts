import type { BookletReportType } from '../../../shared/types.ts';

export const BOOKLET_CANVAS_WIDTH = 1080;
export const BOOKLET_CANVAS_HEIGHT = 1920;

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
  weekly: {
    name: 'Cobalt Editorial',
    accentLight: '#2348D9',
    accentDark: '#8FA8FF',
    accentSoftLight: '#E3E9FB',
    accentSoftDark: '#1A2747',
    secondaryLight: '#B63A0E',
    secondaryDark: '#FFA07A',
    shadesLight: ['#2348D9', '#476A9C', '#D94A1E', '#5E7A94', '#A8B6C4'],
    shadesDark: ['#8FA8FF', '#6C90CC', '#FF8A5C', '#8FA0B2', '#4E5B69'],
  },
  monthly: {
    name: 'Vermilion Press',
    accentLight: '#C8451C',
    accentDark: '#FF8A5C',
    accentSoftLight: '#FFE4DA',
    accentSoftDark: '#331A1A',
    secondaryLight: '#2348D9',
    secondaryDark: '#8FA8FF',
    shadesLight: ['#C8451C', '#D9704A', '#2348D9', '#7A6E68', '#B8ADA6'],
    shadesDark: ['#FF8A5C', '#CC7256', '#8FA8FF', '#A39B90', '#5E5952'],
  },
  yearly: {
    name: 'Archival Teal',
    accentLight: '#0E6B66',
    accentDark: '#5CC4BE',
    accentSoftLight: '#DDF1EF',
    accentSoftDark: '#17302F',
    secondaryLight: '#B63A0E',
    secondaryDark: '#FFA07A',
    shadesLight: ['#0E6B66', '#3F8A85', '#C8451C', '#5D7E7A', '#A9BDBA'],
    shadesDark: ['#5CC4BE', '#459B96', '#FF8A5C', '#8BA3A1', '#4F6260'],
  },
};

export function getEditionPalette(reportType: BookletReportType): EditionPalette {
  return EDITION_PALETTES[reportType] || EDITION_PALETTES.weekly;
}
