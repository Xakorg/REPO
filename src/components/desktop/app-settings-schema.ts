import type { DesktopApp } from './desktop-apps';

export type SettingField =
  | {
      key: string;
      label: string;
      description?: string;
      type: 'toggle';
      default: boolean;
    }
  | {
      key: string;
      label: string;
      description?: string;
      type: 'select';
      options: { value: string; label: string }[];
      default: string;
    }
  | {
      key: string;
      label: string;
      description?: string;
      type: 'slider';
      min: number;
      max: number;
      step: number;
      default: number;
    };

export interface AppSettingsSchema {
  appId: string;
  fields: SettingField[];
}

/** Per-app preferences surfaced under Settings → Apps. */
export const APP_SETTINGS_SCHEMA: AppSettingsSchema[] = [
  {
    appId: 'games',
    fields: [
      { key: 'sound', label: 'Sound effects', description: 'Play game audio.', type: 'toggle', default: true },
      { key: 'fullscreen', label: 'Launch in fullscreen', description: 'Start games in fullscreen mode.', type: 'toggle', default: false },
      { key: 'lowPower', label: 'Low power mode', description: 'Reduce effects for smoother performance.', type: 'toggle', default: false },
      {
        key: 'difficulty',
        label: 'Default difficulty',
        type: 'select',
        default: 'normal',
        options: [
          { value: 'easy', label: 'Easy' },
          { value: 'normal', label: 'Normal' },
          { value: 'hard', label: 'Hard' },
        ],
      },
    ],
  },
  {
    appId: 'translate',
    fields: [
      {
        key: 'source',
        label: 'Default source language',
        type: 'select',
        default: 'Auto Detect',
        options: ['Auto Detect', 'English', 'Spanish', 'French', 'German', 'Japanese', 'Chinese', 'Arabic'].map((v) => ({ value: v, label: v })),
      },
      {
        key: 'target',
        label: 'Default target language',
        type: 'select',
        default: 'English',
        options: ['English', 'Spanish', 'French', 'German', 'Japanese', 'Chinese', 'Arabic'].map((v) => ({ value: v, label: v })),
      },
      { key: 'autoSpeak', label: 'Speak translations aloud', type: 'toggle', default: false },
      { key: 'saveHistory', label: 'Save translation history', type: 'toggle', default: true },
    ],
  },
  {
    appId: 'authenticator',
    fields: [
      {
        key: 'autoLock',
        label: 'Auto-lock',
        description: 'Lock the authenticator when inactive.',
        type: 'select',
        default: '5',
        options: [
          { value: '1', label: 'After 1 minute' },
          { value: '5', label: 'After 5 minutes' },
          { value: '15', label: 'After 15 minutes' },
          { value: '0', label: 'Never' },
        ],
      },
      { key: 'clipboardClear', label: 'Clear clipboard after copy', type: 'toggle', default: true },
      { key: 'hideCodes', label: 'Hide codes by default', description: 'Require a tap to reveal one-time codes.', type: 'toggle', default: true },
    ],
  },
  {
    appId: 'buddy',
    fields: [
      { key: 'voice', label: 'Voice responses', type: 'toggle', default: true },
      { key: 'proactive', label: 'Proactive tips', description: 'Let Buddy offer suggestions.', type: 'toggle', default: true },
      {
        key: 'tone',
        label: 'Personality',
        type: 'select',
        default: 'friendly',
        options: [
          { value: 'friendly', label: 'Friendly' },
          { value: 'professional', label: 'Professional' },
          { value: 'playful', label: 'Playful' },
        ],
      },
    ],
  },
  {
    appId: 'art',
    fields: [
      {
        key: 'background',
        label: 'Canvas background',
        type: 'select',
        default: 'checker',
        options: [
          { value: 'checker', label: 'Transparency checker' },
          { value: 'white', label: 'White' },
          { value: 'black', label: 'Black' },
        ],
      },
      { key: 'grid', label: 'Show grid', type: 'toggle', default: false },
      { key: 'pressure', label: 'Pressure sensitivity', type: 'toggle', default: true },
    ],
  },
  {
    appId: 'plan',
    fields: [
      {
        key: 'weekStart',
        label: 'Week starts on',
        type: 'select',
        default: 'monday',
        options: [
          { value: 'monday', label: 'Monday' },
          { value: 'sunday', label: 'Sunday' },
        ],
      },
      {
        key: 'defaultView',
        label: 'Default view',
        type: 'select',
        default: 'month',
        options: [
          { value: 'day', label: 'Day' },
          { value: 'week', label: 'Week' },
          { value: 'month', label: 'Month' },
        ],
      },
      { key: 'reminders', label: 'Event reminders', type: 'toggle', default: true },
    ],
  },
  {
    appId: 'archive',
    fields: [
      { key: 'autoArchive', label: 'Auto-archive completed items', type: 'toggle', default: false },
      {
        key: 'retention',
        label: 'Keep archived items',
        type: 'select',
        default: 'forever',
        options: [
          { value: '30', label: '30 days' },
          { value: '365', label: '1 year' },
          { value: 'forever', label: 'Forever' },
        ],
      },
    ],
  },
  {
    appId: 'admin',
    fields: [
      { key: 'confirmDangerous', label: 'Confirm destructive actions', type: 'toggle', default: true },
      { key: 'showAudit', label: 'Show audit log shortcuts', type: 'toggle', default: true },
    ],
  },
];

export function getSchemaFor(app: DesktopApp): AppSettingsSchema | undefined {
  return APP_SETTINGS_SCHEMA.find((s) => s.appId === app.id);
}
