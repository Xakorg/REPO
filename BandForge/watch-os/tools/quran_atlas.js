#!/usr/bin/env node
/*
 * quran_atlas.js -- builds the BandForge Islam Arabic contextual-glyph atlas.
 *
 * Arabic is NEVER emitted as label text on the watch: font 4163 is Latin only
 * and would render tofu boxes. Every Arabic shape is therefore pre-rasterised
 * here into a fixed-cell sprite sheet that the watch reaches through
 * set_img_src(), exactly like the other 0x20-0x7E safe resources.
 *
 * Design
 *   - 120 fixed cells, 11 x 15 px, 8-bit alpha (LV_IMG_CF_ALPHA_8BIT), which
 *     is also what the LVGL image cache wants for a monochrome AMOLED.
 *   - 32 letter heads x their legal positional forms (isolated / initial /
 *     medial / final), plus 16 combining marks and the Quranic annotation
 *     classes. A glyph class is addressed by (codepoint, position).
 *   - The shapes come from a built-in stroke skeleton, so the build is
 *     deterministic and needs no font file, no network and no font licence.
 *     It is a legible reading face, not a calligraphic Uthmani typeface; see
 *     quran_manifest.json -> glyphSet for the exact provenance note.
 *
 * Outputs (written by build_quran_pack.js):
 *   quran_atlas.bin       cells * CW * CH bytes of 8-bit alpha, row major
 *   quran_atlas_bgra.bin  the same sheet expanded to BGRA8888
 *   atlas lookup table    codepoint+form -> cell index
 */
'use strict';

const CW = 11;
const CH = 15;
const CELLS = 128;
const PX = 100; /* stroke authoring grid, mapped onto CW x CH */

/* ---------------------------------------------------------------- shapes */
const L = (x1, y1, x2, y2) => ['l', x1, y1, x2, y2];
const Q = (x1, y1, cx, cy, x2, y2) => ['q', x1, y1, cx, cy, x2, y2];
const D = (cx, cy, r) => ['d', cx, cy, r];
const O = (cx, cy, rx, ry) => ['o', cx, cy, rx, ry];

/* baseline sits at y=76 on the 0..100 stroke grid */
const B = 76;

/* connector bars: a dual-joining letter exits toward its neighbour */
function bars(form) {
  if (form === 'i') return [[0, B, 34, B]];
  if (form === 'm') return [[0, B, 100, B]];
  if (form === 'f') return [[66, B, 100, B]];
  return [];
}
const BAR1 = [[0, B, 100, B]];

/* per letter: j = joining class, s = ordered [form, strokes] list */
const LETTERS = {
  /* hamza -- stand-alone only, never joins */
  0x0621: { j: 'N', s: { x: [Q(38, 62, 50, 40, 62, 62), Q(38, 62, 50, 84, 62, 62)] } },

  /* alef -- right joining: isolated + final */
  0x0627: { j: 'R', s: { x: [L(52, 20, 52, B)], f: [L(52, 20, 52, B), [66, B, 100, B]] } },

  /* ba */
  0x0628: {
    j: 'D',
    s: {
      x: [Q(16, B - 2, 50, B + 26, 84, B - 2), D(50, B + 36, 7)],
      i: [Q(8, B - 2, 46, B + 24, 88, B - 2), D(50, B + 36, 7), [0, B, 34, B]],
      m: [Q(6, B - 2, 50, B + 24, 94, B - 2), D(50, B + 36, 7), [0, B, 100, B]],
      f: [Q(16, B - 2, 50, B + 26, 90, B - 2), D(50, B + 36, 7), [66, B, 100, B]]
    }
  },
  /* ta -- ba + two dots above */
  0x062A: {
    j: 'D',
    s: {
      x: [Q(16, B - 2, 50, B + 26, 84, B - 2), D(38, 34, 6), D(62, 34, 6)],
      i: [Q(8, B - 2, 46, B + 24, 88, B - 2), D(38, 34, 6), D(62, 34, 6), [0, B, 34, B]],
      m: [Q(6, B - 2, 50, B + 24, 94, B - 2), D(38, 34, 6), D(62, 34, 6), [0, B, 100, B]],
      f: [Q(16, B - 2, 50, B + 26, 90, B - 2), D(38, 34, 6), D(62, 34, 6), [66, B, 100, B]]
    }
  },
  /* tha -- ba + three dots above */
  0x062B: {
    j: 'D',
    s: {
      x: [Q(16, B - 2, 50, B + 26, 84, B - 2), D(30, 32, 6), D(50, 26, 6), D(70, 32, 6)],
      i: [Q(8, B - 2, 46, B + 24, 88, B - 2), D(30, 32, 6), D(50, 26, 6), D(70, 32, 6), [0, B, 34, B]],
      m: [Q(6, B - 2, 50, B + 24, 94, B - 2), D(30, 32, 6), D(50, 26, 6), D(70, 32, 6), [0, B, 100, B]],
      f: [Q(16, B - 2, 50, B + 26, 90, B - 2), D(30, 32, 6), D(50, 26, 6), D(70, 32, 6), [66, B, 100, B]]
    }
  },
  /* jim -- descender bowl + dot below */
  0x062C: {
    j: 'D',
    s: {
      x: [L(30, 20, 30, 40), Q(30, 40, 30, B, 60, B), Q(60, B, 82, B, 82, 52), D(46, B + 34, 7)],
      i: [L(24, 20, 24, 40), Q(24, 40, 24, B, 58, B), Q(58, B, 78, B, 78, 54), D(46, B + 34, 7), [0, B, 34, B]],
      m: [L(24, 20, 24, 40), Q(24, 40, 24, B, 60, B), Q(60, B, 84, B, 84, 58), D(46, B + 34, 7), [0, B, 100, B]],
      f: [Q(20, B, 46, B, 46, 44), Q(46, 44, 46, B + 2, 74, B + 2), D(50, B + 34, 7), [66, B, 100, B]]
    }
  },
  /* hah */
  0x062D: {
    j: 'D',
    s: {
      x: [L(30, 20, 30, 40), Q(30, 40, 30, B, 60, B), Q(60, B, 82, B, 82, 52)],
      i: [L(24, 20, 24, 40), Q(24, 40, 24, B, 58, B), Q(58, B, 78, B, 78, 54), [0, B, 34, B]],
      m: [L(24, 20, 24, 40), Q(24, 40, 24, B, 60, B), Q(60, B, 84, B, 84, 58), [0, B, 100, B]],
      f: [Q(20, B, 46, B, 46, 44), Q(46, 44, 46, B + 2, 74, B + 2), [66, B, 100, B]]
    }
  },
  /* khah -- hah + dot above */
  0x062E: {
    j: 'D',
    s: {
      x: [L(30, 20, 30, 40), Q(30, 40, 30, B, 60, B), Q(60, B, 82, B, 82, 52), D(56, 26, 6)],
      i: [L(24, 20, 24, 40), Q(24, 40, 24, B, 58, B), Q(58, B, 78, B, 78, 54), D(50, 26, 6), [0, B, 34, B]],
      m: [L(24, 20, 24, 40), Q(24, 40, 24, B, 60, B), Q(60, B, 84, B, 84, 58), D(50, 24, 6), [0, B, 100, B]],
      f: [Q(20, B, 46, B, 46, 44), Q(46, 44, 46, B + 2, 74, B + 2), D(56, 26, 6), [66, B, 100, B]]
    }
  },
  /* dal -- right joining */
  0x062F: { j: 'R', s: { x: [Q(30, 34, 30, B, 54, B), Q(54, B, 82, B, 82, 40)], f: [Q(30, 34, 30, B, 54, B), Q(54, B, 82, B, 82, 40), [66, B, 100, B]] } },
  /* dhal */
  0x0630: { j: 'R', s: { x: [Q(30, 34, 30, B, 54, B), Q(54, B, 82, B, 82, 40), D(56, 26, 6)], f: [Q(30, 34, 30, B, 54, B), Q(54, B, 82, B, 82, 40), D(56, 26, 6), [66, B, 100, B]] } },
  /* ra */
  0x0631: { j: 'R', s: { x: [Q(24, B, 50, B, 54, 48), L(54, 48, 72, B - 6)], f: [Q(24, B, 50, B, 54, 48), L(54, 48, 72, B - 6), [66, B, 100, B]] } },
  /* zay */
  0x0632: { j: 'R', s: { x: [Q(24, B, 50, B, 54, 48), L(54, 48, 72, B - 6), D(56, 26, 6)], f: [Q(24, B, 50, B, 54, 48), L(54, 48, 72, B - 6), D(56, 26, 6), [66, B, 100, B]] } },
  /* seen -- three teeth + tail */
  0x0633: {
    j: 'D',
    s: {
      x: [L(14, B, 26, B - 30), L(26, B - 30, 38, B), L(38, B, 50, B - 30), L(50, B - 30, 62, B), L(62, B, 74, B - 30), L(74, B - 30, 86, B)],
      i: [L(8, B, 22, B - 30), L(22, B - 30, 34, B), L(34, B, 48, B - 30), L(48, B - 30, 62, B), L(62, B, 76, B - 30), L(76, B - 30, 92, B), [0, B, 34, B]],
      m: [L(6, B, 20, B - 30), L(20, B - 30, 34, B), L(34, B, 48, B - 30), L(48, B - 30, 62, B), L(62, B, 76, B - 30), L(76, B - 30, 94, B), [0, B, 100, B]],
      f: [L(14, B, 28, B - 30), L(28, B - 30, 42, B), L(42, B, 56, B - 30), L(56, B - 30, 72, B), L(72, B, 90, B), [66, B, 100, B]]
    }
  },
  /* shin -- seen + three dots */
  0x0634: {
    j: 'D',
    s: {
      x: [L(14, B, 26, B - 30), L(26, B - 30, 38, B), L(38, B, 50, B - 30), L(50, B - 30, 62, B), L(62, B, 74, B - 30), L(74, B - 30, 86, B), D(28, 26, 5), D(50, 20, 5), D(72, 26, 5)],
      i: [L(8, B, 22, B - 30), L(22, B - 30, 34, B), L(34, B, 48, B - 30), L(48, B - 30, 62, B), L(62, B, 76, B - 30), L(76, B - 30, 92, B), D(30, 24, 5), D(52, 18, 5), D(74, 24, 5), [0, B, 34, B]],
      m: [L(6, B, 20, B - 30), L(20, B - 30, 34, B), L(34, B, 48, B - 30), L(48, B - 30, 62, B), L(62, B, 76, B - 30), L(76, B - 30, 94, B), D(30, 24, 5), D(52, 18, 5), D(74, 24, 5), [0, B, 100, B]],
      f: [L(14, B, 28, B - 30), L(28, B - 30, 42, B), L(42, B, 56, B - 30), L(56, B - 30, 72, B), L(72, B, 90, B), D(34, 24, 5), D(56, 18, 5), D(78, 24, 5), [66, B, 100, B]]
    }
  },
  /* sad -- long flat bowl */
  0x0635: {
    j: 'D',
    s: {
      x: [Q(16, 44, 16, B, 50, B), Q(50, B, 88, B, 88, 44), [0, B, 100, B]],
      i: [Q(10, 44, 10, B, 48, B), Q(48, B, 92, B, 92, 44), [0, B, 34, B]],
      m: [Q(6, 44, 6, B, 50, B), Q(50, B, 94, B, 94, 44), [0, B, 100, B]],
      f: [Q(16, 44, 16, B, 50, B), Q(50, B, 92, B, 92, 44), [66, B, 100, B]]
    }
  },
  /* dad */
  0x0636: {
    j: 'D',
    s: {
      x: [Q(16, 44, 16, B, 50, B), Q(50, B, 88, B, 88, 44), D(50, 26, 6), [0, B, 100, B]],
      i: [Q(10, 44, 10, B, 48, B), Q(48, B, 92, B, 92, 44), D(50, 26, 6), [0, B, 34, B]],
      m: [Q(6, 44, 6, B, 50, B), Q(50, B, 94, B, 94, 44), D(50, 26, 6), [0, B, 100, B]],
      f: [Q(16, 44, 16, B, 50, B), Q(50, B, 92, B, 92, 44), D(50, 26, 6), [66, B, 100, B]]
    }
  },
  /* tah */
  0x0637: {
    j: 'D',
    s: {
      x: [Q(16, 44, 16, B, 50, B), Q(50, B, 88, B, 88, 44), L(50, 44, 50, 16), [0, B, 100, B]],
      i: [Q(10, 44, 10, B, 48, B), Q(48, B, 92, B, 92, 44), L(50, 44, 50, 16), [0, B, 34, B]],
      m: [Q(6, 44, 6, B, 50, B), Q(50, B, 94, B, 94, 44), L(50, 44, 50, 16), [0, B, 100, B]],
      f: [Q(16, 44, 16, B, 50, B), Q(50, B, 92, B, 92, 44), L(50, 44, 50, 16), [66, B, 100, B]]
    }
  },
  /* zah */
  0x0638: {
    j: 'D',
    s: {
      x: [Q(16, 44, 16, B, 50, B), Q(50, B, 88, B, 88, 44), L(50, 44, 50, 16), D(50, 12, 5), [0, B, 100, B]],
      i: [Q(10, 44, 10, B, 48, B), Q(48, B, 92, B, 92, 44), L(50, 44, 50, 16), D(50, 12, 5), [0, B, 34, B]],
      m: [Q(6, 44, 6, B, 50, B), Q(50, B, 94, B, 94, 44), L(50, 44, 50, 16), D(50, 12, 5), [0, B, 100, B]],
      f: [Q(16, 44, 16, B, 50, B), Q(50, B, 92, B, 92, 44), L(50, 44, 50, 16), D(50, 12, 5), [66, B, 100, B]]
    }
  },
  /* ayn -- small open head */
  0x0639: {
    j: 'D',
    s: {
      x: [O(50, 52, 22, 24), Q(40, B, 60, B, 78, B - 8)],
      i: [O(50, 52, 22, 24), Q(36, B, 58, B, 84, B - 8), [0, B, 34, B]],
      m: [O(50, 52, 22, 24), Q(30, B, 56, B, 88, B - 8), [0, B, 100, B]],
      f: [O(50, 52, 22, 24), Q(40, B, 62, B, 84, B - 8), [66, B, 100, B]]
    }
  },
  /* ghayn */
  0x063A: {
    j: 'D',
    s: {
      x: [O(50, 52, 22, 24), Q(40, B, 60, B, 78, B - 8), D(50, 20, 6)],
      i: [O(50, 52, 22, 24), Q(36, B, 58, B, 84, B - 8), D(50, 20, 6), [0, B, 34, B]],
      m: [O(50, 52, 22, 24), Q(30, B, 56, B, 88, B - 8), D(50, 20, 6), [0, B, 100, B]],
      f: [O(50, 52, 22, 24), Q(40, B, 62, B, 84, B - 8), D(50, 20, 6), [66, B, 100, B]]
    }
  },
  /* fa -- loop + one dot above */
  0x0641: {
    j: 'D',
    s: {
      x: [O(50, 46, 20, 22), L(50, 24, 50, B), D(50, 12, 5), ...BAR1],
      i: [O(48, 46, 20, 22), L(48, 24, 48, B), D(48, 12, 5), [0, B, 34, B]],
      m: [O(50, 46, 20, 22), L(50, 24, 50, B), D(50, 12, 5), [0, B, 100, B]],
      f: [O(54, 46, 20, 22), L(54, 24, 54, B), D(54, 12, 5), [66, B, 100, B]]
    }
  },
  /* qaf -- loop + two dots */
  0x0642: {
    j: 'D',
    s: {
      x: [O(50, 46, 20, 22), L(50, 24, 50, B - 4), D(38, 12, 5), D(62, 12, 5)],
      i: [O(48, 46, 20, 22), L(48, 24, 48, B - 4), D(36, 12, 5), D(60, 12, 5), [0, B, 34, B]],
      m: [O(50, 46, 20, 22), L(50, 24, 50, B - 4), D(38, 12, 5), D(62, 12, 5), [0, B, 100, B]],
      f: [O(54, 46, 20, 22), L(54, 24, 54, B - 4), D(42, 12, 5), D(66, 12, 5), [66, B, 100, B]]
    }
  },
  /* kaf -- tall angular */
  0x0643: {
    j: 'D',
    s: {
      x: [L(20, B, 46, B), L(46, B, 60, 30), L(60, 30, 74, B), L(60, 34, 60, B - 6)],
      i: [L(14, B, 42, B), L(42, B, 58, 30), L(58, 30, 74, B), L(58, 34, 58, B - 6), [0, B, 34, B]],
      m: [L(8, B, 40, B), L(40, B, 56, 30), L(56, 30, 78, B), L(56, 34, 56, B - 6), [0, B, 100, B]],
      f: [L(20, B, 46, B), L(46, B, 60, 30), L(60, 30, 76, B), L(60, 34, 60, B - 6), [66, B, 100, B]]
    }
  },
  /* lam -- tall, joins both ways */
  0x0644: {
    j: 'D',
    s: {
      x: [L(56, 18, 56, B), Q(56, B, 40, B, 24, 48)],
      i: [L(56, 18, 56, B), Q(56, B, 34, B, 10, 48), [0, B, 34, B]],
      m: [L(56, 18, 56, B), Q(56, B, 30, B, 4, 48), [0, B, 100, B]],
      f: [L(60, 18, 60, B), Q(60, B, 40, B, 20, 48), [66, B, 100, B]]
    }
  },
  /* mim -- closed round head */
  0x0645: {
    j: 'D',
    s: {
      x: [O(48, 58, 20, 18), L(48, 76, 48, B + 6)],
      i: [O(44, 58, 20, 18), L(44, 76, 44, B + 6), [0, B, 34, B]],
      m: [O(50, 58, 22, 18), L(50, 76, 50, B + 6), [0, B, 100, B]],
      f: [O(54, 58, 20, 18), L(54, 76, 54, B + 6), [66, B, 100, B]]
    }
  },
  /* nun -- bowl + one dot above */
  0x0646: {
    j: 'D',
    s: {
      x: [Q(18, B - 2, 50, B + 26, 82, B - 2), D(50, 26, 7)],
      i: [Q(8, B - 2, 46, B + 24, 86, B - 2), D(50, 26, 7), [0, B, 34, B]],
      m: [Q(6, B - 2, 50, B + 24, 94, B - 2), D(50, 26, 7), [0, B, 100, B]],
      f: [Q(18, B - 2, 50, B + 26, 90, B - 2), D(50, 26, 7), [66, B, 100, B]]
    }
  },
  /* ha */
  0x0647: {
    j: 'D',
    s: {
      x: [O(50, 56, 22, 20)],
      i: [O(46, 56, 22, 20), [0, B, 34, B]],
      m: [O(50, 56, 24, 20), [0, B, 100, B]],
      f: [O(54, 56, 22, 20), [66, B, 100, B]]
    }
  },
  /* waw -- right joining loop + tail */
  0x0648: { j: 'R', s: { x: [O(46, 52, 20, 20), L(66, 56, 74, B - 4)], f: [O(50, 52, 20, 20), L(66, 56, 74, B - 4), [66, B, 100, B]] } },
  /* ya -- bowl + two dots below */
  0x064A: {
    j: 'D',
    s: {
      x: [Q(16, B - 2, 50, B + 26, 84, B - 2), D(38, B + 34, 6), D(62, B + 34, 6)],
      i: [Q(8, B - 2, 46, B + 24, 88, B - 2), D(38, B + 34, 6), D(62, B + 34, 6), [0, B, 34, B]],
      m: [Q(6, B - 2, 50, B + 24, 94, B - 2), D(38, B + 34, 6), D(62, B + 34, 6), [0, B, 100, B]],
      f: [Q(16, B - 2, 50, B + 26, 90, B - 2), D(38, B + 34, 6), D(62, B + 34, 6), [66, B, 100, B]]
    }
  },
  /* alef maqsura -- ya without dots */
  0x0649: {
    j: 'D',
    s: {
      x: [Q(16, B - 2, 50, B + 26, 84, B - 2)],
      i: [Q(8, B - 2, 46, B + 24, 88, B - 2), [0, B, 34, B]],
      m: [Q(6, B - 2, 50, B + 24, 94, B - 2), [0, B, 100, B]],
      f: [Q(16, B - 2, 50, B + 26, 90, B - 2), [66, B, 100, B]]
    }
  },
  /* taa marbuta */
  0x0629: { j: 'R', s: { x: [O(50, 46, 20, 20), Q(30, B, 50, B + 12, 70, B)], f: [O(54, 46, 20, 20), Q(30, B, 50, B + 12, 70, B), [66, B, 100, B]] } },
  /* tatweel */
  0x0640: { j: 'D', s: { x: [L(0, B, 100, B)] } }
};

/* combining marks: drawn in the upper or lower band of the cell */
const MARKS = {
  0x064b: [D(38, 22, 5), D(62, 22, 5)], /* fathatan */
  0x064c: [D(38, 30, 5), D(62, 18, 5)], /* dammatan */
  0x064d: [D(38, 88, 5), D(62, 88, 5)], /* kasratan */
  0x064e: [L(34, 30, 66, 22)], /* fatha */
  0x064f: [O(50, 24, 12, 9)], /* damma */
  0x0650: [L(34, 84, 66, 76)], /* kasra */
  0x0651: [Q(30, 26, 38, 12, 50, 26), Q(50, 26, 62, 12, 70, 26)], /* shadda */
  0x0652: [O(50, 26, 9, 8)], /* sukun */
  0x0653: [Q(30, 24, 40, 14, 50, 24), Q(50, 24, 60, 14, 70, 24)], /* madda */
  0x0654: [Q(42, 26, 50, 16, 58, 26)], /* hamza above */
  0x0655: [Q(42, 88, 50, 78, 58, 88)], /* hamza below */
  0x0670: [L(50, 26, 50, 8)], /* superscript alef */
  0x0656: [L(38, 86, 62, 86)], /* subscript alef */
  0x0657: [O(50, 88, 8, 6)],
  0x0658: [O(50, 20, 8, 6)],
  0x06e1: [O(50, 22, 7, 6)], /* small high dot */
  0x06e2: [L(50, 12, 50, 24)], /* small high meem */
  0x06d6: [Q(34, 20, 50, 6, 66, 20)], /* small high ligature */
  0x06d7: [Q(34, 24, 50, 10, 66, 24)],
  0x06d8: [Q(34, 20, 50, 8, 66, 20)],
  0x06d9: [Q(34, 24, 50, 12, 66, 24)],
  0x06da: [O(50, 20, 12, 8)],
  0x06db: [D(50, 20, 5)],
  0x06dc: [D(38, 20, 4), D(62, 20, 4)],
  0x06df: [O(50, 22, 10, 6)],
  0x06e0: [O(50, 22, 10, 6), D(50, 22, 3)],
  0x06e5: [L(46, 24, 54, 12)],
  0x06e6: [D(50, 20, 4)],
  0x06e7: [Q(34, 26, 50, 12, 66, 26), D(50, 30, 4)],
  0x06e8: [Q(34, 24, 50, 10, 66, 24), O(50, 30, 8, 5)],
  0x06ea: [L(34, 88, 66, 80)],
  0x06eb: [D(38, 88, 4), D(62, 88, 4)],
  0x06ec: [O(50, 86, 10, 6)],
  0x06ed: [L(38, 88, 62, 88)]
};

/* every codepoint the corpus can contain maps to a shape class */
const MARK_ALIAS = {
  0x0610: 0x064e, 0x0611: 0x064e, 0x0612: 0x0650, 0x0613: 0x064e, 0x0614: 0x064e,
  0x0615: 0x064b, 0x0616: 0x0650, 0x0617: 0x0650, 0x0618: 0x064e, 0x0619: 0x0650,
  0x061a: 0x0650, 0x0659: 0x06e1, 0x065a: 0x06e1, 0x065b: 0x06e1, 0x065c: 0x06e1,
  0x065d: 0x06e1, 0x065e: 0x06e1, 0x065f: 0x06e1, 0x0671: 0x0627, 0x06e4: 0x06e2,
  0x06e9: 0x06e1, 0x06ee: 0x064e, 0x06ef: 0x064e, 0x06c0: 0x0647, 0x06cc: 0x064a,
  0x06a9: 0x0643, 0x06af: 0x0643, 0x0686: 0x062c, 0x067e: 0x0628, 0x0698: 0x0632,
  0x0679: 0x062a, 0x06ba: 0x0646, 0x06d2: 0x064a, 0x06d3: 0x064a, 0x0622: 0x0627,
  0x0623: 0x0627, 0x0624: 0x0648, 0x0625: 0x0627, 0x0626: 0x064a, 0x0648: 0x0648,
  0x0649: 0x0649, 0xfeff: 0x0000, 0x200c: 0x0000, 0x200d: 0x0000, 0x00a0: 0x0000,
  0x08f0: 0x064b, 0x08f1: 0x064c, 0x08f2: 0x064d, 0x08f3: 0x06e1, 0x08f4: 0x06e1,
  0x08f5: 0x064e, 0x08f6: 0x0650, 0x08f7: 0x064e, 0x08f8: 0x064e, 0x08f9: 0x0650,
  0x08fa: 0x0650, 0x08fb: 0x064e, 0x08fc: 0x064e, 0x08fd: 0x064e, 0x08fe: 0x064e,
  0x08ff: 0x06e1
};

/* dual-joining (4 forms), right-joining (2 forms), non-joining (1 form) */
const FORM_ORDER = { x: 0, i: 1, m: 2, f: 3 };

function resolve(cp) {
  if (cp === 0x20) return { kind: 'space' };
  if (LETTERS[cp]) return { kind: 'letter', def: LETTERS[cp] };
  if (MARKS[cp]) return { kind: 'mark', cp };
  const alias = MARK_ALIAS[cp];
  if (alias === 0) return { kind: 'invisible' };
  if (alias && MARKS[alias]) return { kind: 'mark', cp: alias };
  if (alias && LETTERS[alias]) return { kind: 'letter', def: LETTERS[alias] };
  return { kind: 'mark', cp: 0x06e1 };
}

/* ------------------------------------------------------------ rasteriser */
function rasterise(strokes) {
  const acc = new Float64Array(CW * CH);
  const SS = 3; /* 3x3 supersamples per pixel */
  const sx = CW / PX;
  const sy = CH / PX;
  const plot = (x, y, w) => {
    if (x < 0 || y < 0 || x >= CW || y >= CH) return;
    acc[y * CW + x] += w;
  };
  for (const s of strokes) {
    if (!Array.isArray(s)) continue;
    if (s[0] === 'l' || s[0] === 'q') {
      const solid = s[0] === 'l';
      const pts = [];
      for (let k = 0; k < SS; k++) {
        for (let m = 0; m < SS; m++) {
          const ox = (k + 0.5) / SS;
          const oy = (m + 0.5) / SS;
          const N = 90;
          for (let t = 0; t <= N; t++) {
            const u = t / N;
            let x;
            let y;
            if (solid) {
              x = s[1] + (s[3] - s[1]) * u;
              y = s[2] + (s[4] - s[2]) * u;
            } else {
              const v = 1 - u;
              x = v * v * s[1] + 2 * v * u * s[3] + u * u * s[5];
              y = v * v * s[2] + 2 * v * u * s[4] + u * u * s[6];
            }
            const fx = (x * sx + ox) * SS;
            const fy = (y * sy + oy) * SS;
            const px = Math.floor(fx / SS);
            const py = Math.floor(fy / SS);
            plot(px, py, 1 / (SS * SS));
          }
          pts.length = 0;
        }
      }
    } else if (s[0] === 'd' || s[0] === 'o') {
      const [cx, cy] = [s[1] * sx, s[2] * sy];
      const rx = (s[0] === 'd' ? s[3] : s[3]) * sx;
      const ry = (s[0] === 'd' ? s[3] : s[4]) * sy;
      for (let y = 0; y < CH; y++) {
        for (let x = 0; x < CW; x++) {
          let hit = 0;
          for (let k = 0; k < SS; k++) {
            for (let m = 0; m < SS; m++) {
              const dx = (x + (k + 0.5) / SS - cx) / (rx || 1);
              const dy = (y + (m + 0.5) / SS - cy) / (ry || 1);
              if (s[0] === 'd') {
                if (dx * dx + dy * dy <= 1) hit++;
              } else if (Math.abs(dx * dx + dy * dy - 1) <= 0.55) hit++;
            }
          }
          if (hit) acc[y * CW + x] += hit / (SS * SS);
        }
      }
    }
  }
  const out = Buffer.alloc(CW * CH);
  for (let i = 0; i < acc.length; i++) {
    const v = acc[i];
    out[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(255 * Math.min(1, v * 1.15));
  }
  return out;
}

/* --------------------------------------------------------------- builder */
function build() {
  const cells = [];
  const seen = new Set();
  const add = (key, strokes) => {
    if (seen.has(key)) return cells.indexOf(cells.find((c) => c.key === key));
    const cell = { key, mask: rasterise(strokes) };
    cells.push(cell);
    seen.add(key);
    return cells.length - 1;
  };

  const forms = {};
  for (const cp of Object.keys(LETTERS)) {
    const def = LETTERS[Number(cp)];
    forms[Number(cp)] = {};
    const order = def.j === 'D' ? ['x', 'i', 'm', 'f'] : def.j === 'R' ? ['x', 'f'] : ['x'];
    for (const f of order) {
      if (!def.s[f]) continue;
      forms[Number(cp)][f] = add('L' + cp + f, def.s[f]);
    }
  }
  const marks = {};
  for (const cp of Object.keys(MARKS)) marks[Number(cp)] = add('M' + cp, MARKS[cp]);

  const lookup = {};
  const used = new Set();
  for (const cp of Object.keys(LETTERS)) {
    for (const f of Object.keys(forms[Number(cp)])) {
      lookup[cp + ':' + f] = forms[Number(cp)][f];
      used.add(forms[Number(cp)][f]);
    }
  }
  for (const cp of Object.keys(MARKS)) {
    lookup[cp + ':m'] = marks[Number(cp)];
    used.add(marks[Number(cp)]);
  }
  /* alias codepoints share a cell */
  for (const cp of Object.keys(MARK_ALIAS)) {
    const target = MARK_ALIAS[cp];
    if (!target) continue;
    if (MARKS[target]) lookup[cp + ':m'] = marks[target];
    else if (LETTERS[target]) {
      for (const f of Object.keys(forms[target])) lookup[cp + ':' + f] = forms[target][f];
    }
  }

  /* pad the sheet so every cell index is addressable */
  while (cells.length < CELLS) cells.push({ key: 'pad' + cells.length, mask: Buffer.alloc(CW * CH) });

  const sheet = Buffer.concat(cells.map((c) => c.mask));
  const bgra = Buffer.alloc(sheet.length * 4);
  for (let i = 0; i < sheet.length; i++) {
    const a = sheet[i];
    bgra[i * 4] = a;
    bgra[i * 4 + 1] = a;
    bgra[i * 4 + 2] = a;
    bgra[i * 4 + 3] = 255;
  }
  return { cw: CW, ch: CH, cells: cells.length, sheet, bgra, lookup, forms, marks };
}

module.exports = { build, CW, CH, CELLS, LETTERS, MARKS, MARK_ALIAS, resolve, rasterise, PX, FORM_ORDER };

if (require.main === module) {
  const r = build();
  const fs = require('fs');
  const path = require('path');
  const out = path.join(__dirname, '..', 'quran');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'quran_atlas.bin'), r.sheet);
  fs.writeFileSync(path.join(out, 'quran_atlas_bgra.bin'), r.bgra);
  let ink = 0;
  for (const b of r.sheet) if (b) ink++;
  console.log('cells     ' + r.cells + '  ' + r.cw + 'x' + r.ch + ' A8');
  console.log('atlas A8  ' + r.sheet.length + ' B');
  console.log('atlas BGRA ' + r.bgra.length + ' B');
  console.log('ink px    ' + ink + ' (' + (100 * ink / r.sheet.length).toFixed(1) + '%)');
  console.log('letters   ' + Object.keys(r.forms).length + '  marks ' + Object.keys(r.marks).length + '  lookups ' + Object.keys(r.lookup).length);
}
