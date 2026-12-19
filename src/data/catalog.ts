import tracksRaw from './tracks.json';
import coreAssetsRaw from './coreAssets.json';
import echoirAssetsRaw from './echoirAssets.json';
import type { LexisItem } from '../domain/types';

export const BUILTIN_ITEMS: LexisItem[] = [
  ...(tracksRaw.toeic990 as LexisItem[]),
  ...(tracksRaw.drama as LexisItem[]),
  ...(tracksRaw.news as LexisItem[]),
  ...(coreAssetsRaw as LexisItem[]),
  ...(echoirAssetsRaw as LexisItem[]),
];
