/**
 * 드럼 악기표(Drumset): 음마다 오선 위치·음표머리·기둥 방향.
 * MuseScore 파일의 <Drum> 정보를 먼저 쓰고, 빠진 음만 아래 기본표로 채운다.
 */
import type { DrumNote } from './types';
import { childNum, childText, kid, kids, type XEl } from './xml';

/** line: 맨 위 줄 = 0, 반 칸 내려갈 때마다 +1 (MuseScore와 같음) */
const d = (line: number, head = 'normal', stem: 'up' | 'down' = 'up'): DrumNote => ({ line, head, stem });

const DEFAULT_KIT: Record<number, DrumNote> = {
  35: d(8, 'normal', 'down'), 36: d(7, 'normal', 'down'), 37: d(3, 'cross'), 38: d(3), 39: d(3, 'cross'), 40: d(3),
  41: d(5), 43: d(5), 45: d(4), 47: d(2), 48: d(1), 50: d(1),
  42: d(-1, 'cross'), 44: d(9, 'cross', 'down'), 46: d(-1, 'xcircle'),
  49: d(-2, 'cross'), 57: d(-3, 'cross'), 52: d(-3, 'noteheadHeavyXHat'), 55: d(-4, 'cross'),
  51: d(0, 'cross'), 59: d(0, 'cross'), 53: d(0, 'diamond'), 54: d(1, 'cross'), 56: d(1, 'triangle-down'),
};

/** <Instrument> 안의 <Drum pitch="..."> 목록을 읽는다 */
export function readDrumset(instrument: XEl): Map<number, DrumNote> {
  const kit = new Map<number, DrumNote>();
  for (const el of kids(instrument, 'Drum')) {
    const pitch = Number(el.getAttribute('pitch'));
    if (!Number.isInteger(pitch)) continue;
    const custom = kid(el, 'noteheads');
    kit.set(pitch, {
      line: childNum(el, 'line') ?? drumNote(undefined, pitch).line,
      head: (custom && childText(custom, 'quarter')) || childText(el, 'head') || 'normal',
      stem: childNum(el, 'stem') === 2 ? 'down' : 'up',
    });
  }
  return kit;
}

export function drumNote(kit: Map<number, DrumNote> | undefined, pitch: number): DrumNote {
  return kit?.get(pitch) ?? DEFAULT_KIT[pitch] ?? d(3);
}
