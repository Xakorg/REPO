/**
 * Bundled catalog.
 *
 * Shown when the Firebase SDK cannot be reached (or a live snapshot fails).
 * Every listing points at a real container in `public/downloads/`, so the
 * offline catalog is fully downloadable. The live Firestore catalog uses the
 * same shape with Storage URLs.
 */
const stamp = (iso) => Date.parse(iso);

export const DEMO_ITEMS = Object.freeze([
  {
    id: 'bdfos-1-0',
    title: 'BandForge OS 1.0',
    type: 'app',
    description:
      'The full eight-applet suite: BandForge Mail, BandForge Chat, BandForge Tasks, BandForge Notes, BandForge Calendar, BandForge Music, BandForge Remote and BandForge Games in one 638,121-byte bundle.',
    version: '1.0.0',
    authorName: 'BandForge Labs',
    downloads: 0,
    verified: true,
    createdAt: stamp('2026-12-01T09:15:00Z'),
    binUrl: 'downloads/bdfos-1.0.bin',
    previewUrl: '',
    demo: true
  },
  {
    id: 'salah-dublin',
    title: 'Salah Dublin',
    type: 'watchface',
    description:
      'Compass-free Dublin prayer watchface at 53.3498 N, 6.2603 W. Live RTC clock, next-prayer countdown and all five daily prayers.',
    version: '1.0.0',
    authorName: 'BandForge Labs',
    downloads: 0,
    verified: true,
    createdAt: stamp('2026-11-28T18:40:00Z'),
    binUrl: 'downloads/salah-dublin.bin',
    previewUrl: '',
    demo: true
  },
  {
    id: 'clicker-20',
    title: 'Clicker 20',
    type: 'app',
    description:
      'Standalone 20-upgrade clicker with a glowing energy orb, Score / CPC / CPS readouts, exponential pricing and prestige rebirth at 1,000,000.',
    version: '1.0.0',
    authorName: 'BandForge Labs',
    downloads: 0,
    verified: true,
    createdAt: stamp('2026-11-24T12:05:00Z'),
    binUrl: 'downloads/clicker20.bin',
    previewUrl: '',
    demo: true
  },
  {
    id: 'xiaomi-band-8-little-dinosaur',
    title: 'Xiaomi Band 8 Little Dinosaur',
    type: 'watchface',
    description:
      'Creator bundle imported from the phone Download folder (original Chinese filename renamed to English). 274,911 bytes, magic 0x1234A55A. Not a 638121-byte BDFOS bundle, so it carries no Verified badge.',
    version: '1.1.0',
    authorName: 'Community creator',
    downloads: 0,
    verified: false,
    createdAt: stamp('2026-12-06T09:33:25Z'),
    binUrl: 'downloads/xiaomi-band-8-little-dinosaur.bin',
    previewUrl: '',
    demo: true
  },
  {
    id: 'jump-jump',
    title: 'Jump Jump',
    type: 'app',
    description:
      'Creator bundle imported from the phone Download folder (original Chinese filename renamed to English). 732,113 bytes, magic 0x1234A55A. Not a 638121-byte BDFOS bundle, so it carries no Verified badge.',
    version: '1.0',
    authorName: 'Community creator',
    downloads: 0,
    verified: false,
    createdAt: stamp('2026-12-06T09:30:44Z'),
    binUrl: 'downloads/jump-jump-v1.0.bin',
    previewUrl: '',
    demo: true
  },
  {
    id: 'mb8-bird',
    title: 'MB8 Bird',
    type: 'watchface',
    description:
      'Creator bundle imported from the phone Download folder. 699,731 bytes, magic 0x1234A55A. Not a 638121-byte BDFOS bundle, so it carries no Verified badge.',
    version: '1.0.0',
    authorName: 'Community creator',
    downloads: 0,
    verified: false,
    createdAt: stamp('2026-12-06T10:43:28Z'),
    binUrl: 'downloads/mb8-bird-1.0.0.bin',
    previewUrl: '',
    demo: true
  },
  {
    id: 'mb8-100f',
    title: 'MB8 100F',
    type: 'watchface',
    description:
      'Creator bundle imported from the phone Download folder. 310,710 bytes, magic 0x1234A55A. Not a 638121-byte BDFOS bundle, so it carries no Verified badge.',
    version: '1.0.0',
    authorName: 'Community creator',
    downloads: 0,
    verified: false,
    createdAt: stamp('2026-12-06T10:41:13Z'),
    binUrl: 'downloads/mb8-100f-1.0.0.bin',
    previewUrl: '',
    demo: true
  }
]);

export function demoCatalog(reason = '') {
  return DEMO_ITEMS.map((item) => ({ ...item, demoReason: reason }));
}
