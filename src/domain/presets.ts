import type { AppSettings, StudyPresetId } from './types';

export interface StudyPresetMeta {
  id: StudyPresetId;
  label: string;
  summary: string;
}

export const STUDY_PRESETS: StudyPresetMeta[] = [
  {
    id: 'commute',
    label: '通勤・無音',
    summary: '全モード自動音声OFF / スワイプON / 2択で片手高速復習',
  },
  {
    id: 'home_speak',
    label: '自宅・発話フル',
    summary: 'Echo/Shadow自動音声ON / 解答時音声ON / Scripted Shadowing',
  },
  {
    id: 'weak_blitz',
    label: '弱点・即答反射',
    summary: '1日新規上限5語 / 4択 / 3.0秒しきい値 / 自動音声OFFで即答特訓',
  },
];

export function applyStudyPreset(current: AppSettings, preset: StudyPresetId): AppSettings {
  if (preset === 'commute') {
    return {
      ...current,
      scale: '2',
      swipeEnabled: true,
      autoSpeakOnReveal: false,
      autoSpeakModes: {
        vocab: false,
        cloze: false,
        pattern: false,
        echo: false,
        shadow: false,
        rsvp: false,
      },
      showLatencyFeedback: true,
    };
  }
  if (preset === 'home_speak') {
    return {
      ...current,
      scale: '4',
      swipeEnabled: true,
      autoSpeakOnReveal: true,
      autoSpeakModes: {
        vocab: false,
        cloze: false,
        pattern: false,
        echo: true,
        shadow: true,
        rsvp: false,
      },
      shadowShowScript: true,
      showLatencyFeedback: true,
    };
  }
  return {
    ...current,
    scale: '4',
    dailyNewLimit: 5,
    slowThresholdMs: 3000,
    autoSpeakOnReveal: false,
    autoSpeakModes: {
      vocab: false,
      cloze: false,
      pattern: false,
      echo: false,
      shadow: false,
      rsvp: false,
    },
    shadowShowScript: false,
    showLatencyFeedback: true,
    swipeEnabled: true,
  };
}

export function detectActivePreset(s: AppSettings): StudyPresetId | null {
  const m = s.autoSpeakModes;
  if (
    s.scale === '2' &&
    s.swipeEnabled &&
    !s.autoSpeakOnReveal &&
    !m.echo &&
    !m.shadow &&
    !m.vocab
  ) {
    return 'commute';
  }
  if (
    s.scale === '4' &&
    s.autoSpeakOnReveal &&
    m.echo &&
    m.shadow &&
    s.shadowShowScript
  ) {
    return 'home_speak';
  }
  if (
    s.scale === '4' &&
    s.dailyNewLimit === 5 &&
    s.slowThresholdMs === 3000 &&
    !s.autoSpeakOnReveal &&
    !s.shadowShowScript &&
    !m.vocab &&
    !m.cloze &&
    !m.pattern &&
    !m.echo &&
    !m.shadow &&
    !m.rsvp
  ) {
    return 'weak_blitz';
  }
  return null;
}
