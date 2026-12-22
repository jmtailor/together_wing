/**
 * VexFlow로 악보를 그린다. 줄바꿈은 MuseScore 원본(LayoutBreak)을 따른다.
 * 한 줄(시스템)마다 SVG 하나를 만들고, 화면 폭에 맞춰 늘이고 줄인다.
 */
import {
  Accidental, Barline, Beam, Dot, Formatter, ModifierPosition,
  Renderer, Stave, StaveConnector, StaveNote, StaveText, StaveTie, StemmableNote, Tuplet, Voice, VoltaType,
} from 'vexflow/bravura';
import { drumNote } from '../core/drums';
import type { DrumNote, MeasureInfo, NoteEvent, RestEvent, Score } from '../core/types';

/** 한 줄의 가상 폭. 실제 화면에서는 SVG viewBox로 비율을 맞춘다 */
const SYSTEM_WIDTH = 1000;
const LEFT_MARGIN = 14;
const STAFF_HEIGHT = 40; // 오선 5줄 높이 (VexFlow 기본 간격 10)
const ABOVE_SPACE = 96; // 오선 위 여백 (리허설 마크, 괄호, 글자)
const STAFF_GAP = 70; // 보표 사이 기본 여백
const LYRIC_LINE = 18; // 가사 한 줄 높이
const LYRIC_TOP = 30; // 맨 아래 줄에서 첫 가사 글자 바닥까지 (기본값, 낮은 음이 있으면 더 내림)
const CHORD_FONT = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const LYRIC_FONT = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';

const KEY_NAMES: Record<number, string> = {
  [-7]: 'Cb', [-6]: 'Gb', [-5]: 'Db', [-4]: 'Ab', [-3]: 'Eb', [-2]: 'Bb', [-1]: 'F',
  0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#',
};

const DURATIONS: Record<string, string> = {
  long: '1/4', breve: '1/2', whole: 'w', half: 'h', quarter: 'q', eighth: '8',
  '16th': '16', '32nd': '32', '64th': '64', '128th': '128',
};

const CLEFS: Record<string, { clef: string; annotation?: string; restKey: string }> = {
  G: { clef: 'treble', restKey: 'b/4' },
  G8vb: { clef: 'treble', annotation: '8vb', restKey: 'b/4' },
  G8va: { clef: 'treble', annotation: '8va', restKey: 'b/4' },
  F: { clef: 'bass', restKey: 'd/3' },
  F8vb: { clef: 'bass', annotation: '8vb', restKey: 'd/3' },
  C3: { clef: 'alto', restKey: 'c/4' },
  C4: { clef: 'tenor', restKey: 'a/3' },
  PERC: { clef: 'percussion', restKey: 'b/4' },
};

/** TPC(조성 음이름)와 MIDI 음높이로 VexFlow 음 이름 만들기 (예: "bb/4") */
export function spellNote(pitch: number, tpc?: number): string {
  if (tpc === undefined) {
    const names = ['c', 'c#', 'd', 'eb', 'e', 'f', 'f#', 'g', 'ab', 'a', 'bb', 'b'];
    return `${names[pitch % 12]}/${Math.floor(pitch / 12) - 1}`;
  }
  const letter = 'fcgdaeb'[(((tpc + 1) % 7) + 7) % 7];
  const alter = Math.floor((tpc + 1) / 7) - 2;
  const acc = alter > 0 ? '#'.repeat(alter) : 'b'.repeat(-alter);
  const octave = Math.floor((pitch - alter) / 12) - 1;
  return `${letter}${acc}/${octave}`;
}

/** 타악기 음표머리 → SMuFL 기호 [검은 음표, 2분음표, 온음표]. normal 은 VexFlow 기본값을 쓴다 */
const DRUM_HEADS: Record<string, [string, string, string]> = {
  cross: ['\uE0A9', '\uE0A8', '\uE0A7'],
  xcircle: ['\uE0B3', '\uE0B2', '\uE0B1'],
  diamond: ['\uE0DB', '\uE0D9', '\uE0D8'],
  slashed1: ['\uE0CF', '\uE0D1', '\uE0D3'],
  slashed2: ['\uE0D0', '\uE0D2', '\uE0D4'],
  'triangle-up': ['\uE0BE', '\uE0BD', '\uE0BB'],
  'triangle-down': ['\uE0C7', '\uE0C6', '\uE0C4'],
  plus: ['\uE0AF', '\uE0AE', '\uE0AD'],
  noteheadHeavyX: ['\uE0F8', '\uE0F8', '\uE0F8'],
  noteheadHeavyXHat: ['\uE0F9', '\uE0F9', '\uE0F9'],
};

/** 오선 위치(맨 위 줄 0, 아래로 +1)를 타악기 음자리표의 VexFlow 음 이름으로. 0 → f/5 */
export function drumLineKey(line: number): string {
  const idx = 5 * 7 + 3 - line;
  return `${'cdefgab'[idx % 7]}/${Math.floor(idx / 7)}`;
}

/** 보표가 드럼이면 그 음의 위치·머리·기둥, 아니면 undefined */
function drumOf(score: Score, n: NoteEvent): DrumNote | undefined {
  const kit = score.parts.find((p) => p.staves.includes(n.staff))?.drumset;
  if (!kit) return undefined;
  const base = drumNote(kit, n.pitch);
  return n.head && DRUM_HEADS[n.head] ? { ...base, head: n.head } : base;
}

const noteKey = (score: Score, n: NoteEvent) => {
  const drum = drumOf(score, n);
  return drum ? drumLineKey(drum.line) : spellNote(n.pitch, n.tpc);
};

/** 화음 안 음표를 VexFlow가 요구하는 순서(아래 → 위)로 */
function sortChord(score: Score, notes: NoteEvent[]): NoteEvent[] {
  return [...notes].sort((a, b) => {
    const da = drumOf(score, a);
    const db = drumOf(score, b);
    return da && db ? db.line - da.line : a.pitch - b.pitch;
  });
}

export interface MeasureBox {
  system: number;
  /** 가상 좌표 (SYSTEM_WIDTH 기준) */
  x: number;
  width: number;
  noteStartX: number;
  noteEndX: number;
  /** 마디 안 박자(tick) → 가로 위치. 재생 커서가 음표를 따라가게 할 때 쓴다 */
  ticks: { tick: number; x: number }[];
  /** 위 칸 꼭대기·아래 칸 바닥 (가상 좌표) */
  top: number;
  bottom: number;
}

export interface RenderedScore {
  systems: SVGSVGElement[];
  measureBoxes: MeasureBox[];
  systemWidth: number;
}

/** 마디가 겹치지 않고 그려지는 데 필요한 최소 폭(가상 좌표) 추정 */
function minMeasureWidth(score: Score, mi: number): number {
  let maxEvents = 1;
  let lyricChars = 0;
  let chordWidth = 0;
  score.staffClefs.forEach((_, st) => {
    for (const list of eventsFor(score, mi, st).values()) maxEvents = Math.max(maxEvents, list.length);
  });
  for (const n of score.notes) if (n.measure === mi) for (const l of n.lyrics) lyricChars = Math.max(lyricChars, l.text.length);
  // 두 성부 드럼은 성부마다 치는 자리가 달라 서로 다른 박 위치 수만큼 자리가 필요하다
  if (score.parts.some((p) => p.drumset)) {
    const ticks = new Set<number>();
    for (const n of score.notes) if (n.measure === mi) ticks.add(n.tick);
    for (const r of score.rests) if (r.measure === mi) ticks.add(r.tick);
    maxEvents = Math.max(maxEvents, ticks.size);
    // 옆 마디 드럼이 빽빽해 좁아져도 코드 글자끼리 겹치지 않게
    const m = score.measures[mi];
    const chords = score.chords.filter((c) => c.measure === mi).sort((a, b) => a.tick - b.tick);
    chords.slice(1).forEach((c, i) => {
      const share = (c.tick - chords[i].tick) / m.length;
      if (share > 0) chordWidth = Math.max(chordWidth, ((chords[i].text.length * 9 + 12) / share) * 1.2);
    });
  }
  const perEvent = 26 + (lyricChars > 1 ? 6 : 0);
  return 36 + Math.max(maxEvents * perEvent, chordWidth);
}

/**
 * MuseScore처럼 줄을 나눈다: 직접 넣은 줄바꿈(LayoutBreak)은 반드시 지키고,
 * 그 사이가 한 줄에 다 들어가지 않으면 MuseScore가 하듯 자동으로 더 나눈다.
 */
export function layoutSystems(score: Score, width = SYSTEM_WIDTH): number[][] {
  const groups: number[][] = [];
  let cur: number[] = [];
  for (const m of score.measures) {
    cur.push(m.index);
    if (m.lineBreak || m.sectionBreak) {
      groups.push(cur);
      cur = [];
    }
  }
  if (cur.length) groups.push(cur);

  const usable = width - LEFT_MARGIN - 6;
  const systems: number[][] = [];
  for (const g of groups) {
    const widths = g.map((mi) => minMeasureWidth(score, mi));
    const head = 70 + Math.abs(score.measures[g[0]].keySig) * 9;
    // 줄마다 음자리표·조표 자리(head)를 뺀 폭에 마디를 채운다
    const total = widths.reduce((a, b) => a + b, 0);
    const lines = Math.max(1, Math.ceil(total / (usable - head)));
    // 줄 수를 정한 뒤, 남은 폭을 남은 줄 수로 나눠 가며 고르게 채운다
    let line: number[] = [];
    let acc = 0;
    let remaining = total;
    let linesLeft = lines;
    g.forEach((mi, k) => {
      const target = remaining / linesLeft;
      const over = acc + widths[k] - target;
      if (line.length > 0 && linesLeft > 1 && over > widths[k] / 2) {
        systems.push(line);
        remaining -= acc;
        linesLeft--;
        line = [];
        acc = 0;
      }
      line.push(mi);
      acc += widths[k];
    });
    if (line.length) systems.push(line);
  }
  return systems;
}

interface StaffEvent {
  tick: number;
  rest?: RestEvent;
  notes?: NoteEvent[];
}

function eventsFor(score: Score, measure: number, staff: number): Map<number, StaffEvent[]> {
  const byVoice = new Map<number, StaffEvent[]>();
  const push = (voice: number, e: StaffEvent) => {
    const list = byVoice.get(voice) ?? [];
    list.push(e);
    byVoice.set(voice, list);
  };
  const chords = new Map<number, NoteEvent[]>();
  for (const n of score.notes) {
    if (n.measure !== measure || n.staff !== staff) continue;
    const c = chords.get(n.chordId) ?? [];
    c.push(n);
    chords.set(n.chordId, c);
  }
  for (const c of chords.values()) push(c[0].voice, { tick: c[0].tick, notes: c });
  for (const r of score.rests) if (r.measure === measure && r.staff === staff) push(r.voice, { tick: r.tick, rest: r });
  for (const list of byVoice.values()) list.sort((a, b) => a.tick - b.tick);
  return byVoice;
}

function keyChanged(score: Score, i: number) {
  return i > 0 && score.measures[i].keySig !== score.measures[i - 1].keySig;
}
function timeChanged(score: Score, i: number) {
  if (i === 0) return true;
  const a = score.measures[i].timeSig;
  const b = score.measures[i - 1].timeSig;
  return a.n !== b.n || a.d !== b.d;
}

/** 마디 안 음표 수로 폭 비중을 정한다 */
function measureWeight(score: Score, m: MeasureInfo): number {
  let max = 1;
  score.staffClefs.forEach((_, st) => {
    let count = 0;
    for (const list of eventsFor(score, m.index, st).values()) count = Math.max(count, list.length);
    max = Math.max(max, count);
  });
  return 1.6 + Math.sqrt(max) * 1.2;
}

interface TieStart {
  note: StaveNote;
  index: number;
}

export function renderScore(container: HTMLElement, score: Score): RenderedScore {
  container.innerHTML = '';
  const systems = layoutSystems(score);
  const staffCount = score.staffClefs.length;
  const measureBoxes: MeasureBox[] = [];
  const svgs: SVGSVGElement[] = [];

  const isDrumStaff = score.staffClefs.map((_, st) => score.parts.some((p) => p.drumset && p.staves.includes(st)));
  // 보표별로 가사 절 수 (가사 공간 확보용)
  const verseCount = score.staffClefs.map((_, st) => {
    let max = 0;
    for (const n of score.notes) if (n.staff === st) for (const l of n.lyrics) max = Math.max(max, l.verse + 1);
    return max;
  });
  // 보표마다 가장 낮은 음이 오선 아래로 얼마나 내려가는지 보고 가사 줄 위치를 정한다
  const lyricTop = score.staffClefs.map((clefName, st) => {
    const bottomLine: Record<string, number> = { treble: 30, bass: 18, alto: 24, tenor: 22, percussion: 30 };
    const base = bottomLine[(CLEFS[clefName] ?? CLEFS.G).clef] ?? 30;
    let lowest = base;
    for (const n of score.notes) {
      if (n.staff !== st) continue;
      const [name, oct] = noteKey(score, n).split('/');
      const idx = Number(oct) * 7 + 'cdefgab'.indexOf(name[0]);
      lowest = Math.min(lowest, idx);
    }
    return LYRIC_TOP + Math.max(0, (base - lowest) * 5 - 6);
  });
  const staffTop: number[] = [];
  let y = ABOVE_SPACE;
  for (let st = 0; st < staffCount; st++) {
    staffTop.push(y);
    y += STAFF_HEIGHT + STAFF_GAP + (verseCount[st] ? lyricTop[st] - 10 + verseCount[st] * LYRIC_LINE : 0);
  }
  // 맨 아래가 드럼이면 킥 기둥과 꼬리가 내려갈 자리를 더 둔다
  const systemHeight = y - STAFF_GAP + (isDrumStaff[staffCount - 1] ? 48 : 20);

  // 줄을 넘어가는 붙임줄: (보표:성부:음높이) → 시작 음표
  let pendingTies = new Map<string, TieStart>();
  const voltaByMeasure = new Map<number, { type: number; label: string }>();
  for (const v of score.voltas) {
    for (let m = v.startMeasure; m <= v.endMeasure; m++) {
      const single = v.startMeasure === v.endMeasure;
      const type = single ? VoltaType.BEGIN_END : m === v.startMeasure ? VoltaType.BEGIN : m === v.endMeasure ? (v.closed ? VoltaType.END : VoltaType.MID) : VoltaType.MID;
      const finalType = single && !v.closed ? VoltaType.BEGIN : type;
      voltaByMeasure.set(m, { type: finalType, label: m === v.startMeasure ? v.text || `${v.endings.join(', ')}.` : '' });
    }
  }

  systems.forEach((sysMeasures, si) => {
    const div = document.createElement('div');
    div.className = 'system';
    container.appendChild(div);
    const renderer = new Renderer(div, Renderer.Backends.SVG);
    renderer.resize(SYSTEM_WIDTH, systemHeight);
    const ctx = renderer.getContext();

    const usable = SYSTEM_WIDTH - LEFT_MARGIN - 6;
    const firstExtra = 70 + Math.abs(score.measures[sysMeasures[0]].keySig) * 9 + (timeChanged(score, sysMeasures[0]) ? 26 : 0);
    const weights = sysMeasures.map((mi) => {
      const m = score.measures[mi];
      return measureWeight(score, m) + (keyChanged(score, mi) ? 1 : 0) + (mi !== sysMeasures[0] && timeChanged(score, mi) ? 0.8 : 0);
    });
    const totalW = weights.reduce((a, b) => a + b, 0);
    const flexible = usable - firstExtra;
    let widths = weights.map((w) => (w / totalW) * flexible);
    // 음표가 많은 마디가 좁아져 세로줄을 넘으면, 필요한 폭을 먼저 주고 남는 폭을 나눈다
    const needs = sysMeasures.map((mi) => minMeasureWidth(score, mi));
    if (widths.some((w, k) => w < needs[k])) {
      const sum = needs.reduce((a, b) => a + b, 0);
      const spare = Math.max(0, flexible - sum);
      const scale = Math.min(1, flexible / sum);
      widths = needs.map((n, k) => n * scale + (weights[k] / totalW) * spare);
    }
    let x = LEFT_MARGIN;
    const newTies = new Map<string, TieStart>();

    sysMeasures.forEach((mi, k) => {
      const m = score.measures[mi];
      const width = widths[k] + (k === 0 ? firstExtra : 0);
      const staves: Stave[] = [];
      const rehearsalQueue: { stave: Stave; text: string }[] = [];
      for (let st = 0; st < staffCount; st++) {
        const stave = new Stave(x, staffTop[st] - 40, width);
        const clef = CLEFS[score.staffClefs[st]] ?? CLEFS.G;
        if (k === 0) {
          stave.addClef(clef.clef, 'default', clef.annotation);
          // 조표가 없어지는 줄머리에는 제자리표로 바뀐 것을 알린다
          const cancel = keyChanged(score, mi) && m.keySig === 0 ? KEY_NAMES[score.measures[mi - 1].keySig] : undefined;
          if (!isDrumStaff[st]) stave.addKeySignature(KEY_NAMES[m.keySig] ?? 'C', cancel);
        } else if (keyChanged(score, mi) && !isDrumStaff[st]) {
          stave.addKeySignature(KEY_NAMES[m.keySig] ?? 'C', KEY_NAMES[score.measures[mi - 1].keySig]);
        }
        if (timeChanged(score, mi)) stave.addTimeSignature(`${m.timeSig.n}/${m.timeSig.d}`);
        if (m.startRepeat) stave.setBegBarType(Barline.type.REPEAT_BEGIN);
        if (m.endRepeat) stave.setEndBarType(Barline.type.REPEAT_END);
        else if (m.endBarLine === 'double') stave.setEndBarType(Barline.type.DOUBLE);
        else if (m.endBarLine === 'end' || mi === score.measures.length - 1) stave.setEndBarType(Barline.type.END);

        if (st === 0) {
          if (k === 0) stave.setMeasure(m.number);
          const volta = voltaByMeasure.get(mi);
          if (volta) stave.setVoltaType(volta.type, volta.label, -8);
          const rehearsal = score.marks.filter((t) => t.measure === mi && t.kind === 'rehearsal').map((t) => t.text);
          if (rehearsal.length) rehearsalQueue.push({ stave, text: rehearsal.join(' ') });
          const texts = [
            ...m.jumps.map((j) => j.text),
            ...score.marks.filter((t) => t.measure === mi && t.kind === 'staffText').map((t) => t.text),
            ...m.markers.map((mk) => mk.text || mk.label),
          ];
          if (texts.length) {
            stave.addModifier(new StaveText(texts.join('\u00a0\u00a0'), ModifierPosition.ABOVE, { shiftY: volta ? -38 : -22 }));
          }
          const tempo = score.tempos.find((t) => t.tick >= m.tick && t.tick < m.tick + m.length);
          if (tempo && (mi === 0 || tempo.tick > 0)) stave.setTempo({ duration: 'q', bpm: Math.round(tempo.bpm) }, -24);
        }
        staves.push(stave);
      }
      // 여러 보표의 음표 시작 위치를 맞춘다
      const noteStart = Math.max(...staves.map((s) => s.getNoteStartX()));
      staves.forEach((s) => s.setNoteStartX(noteStart));
      staves.forEach((s) => s.setContext(ctx).draw());
      // 리허설 마크(Intro, Verse ...): 네모 칸 안의 굵은 글자
      for (const r of rehearsalQueue) {
        ctx.save();
        ctx.setFont('Academico, "Noto Sans KR", serif', 16, 'bold');
        const w = ctx.measureText(r.text).width;
        const bx = r.stave.getX() + (r.stave === staves[0] && k === 0 ? 2 : 4);
        const by = r.stave.getYForLine(0) - 70;
        ctx.setLineWidth(1.2);
        ctx.rect(bx, by, w + 10, 22);
        ctx.stroke();
        ctx.fillText(r.text, bx + 5, by + 17);
        ctx.restore();
      }

      // 음표 만들기
      const allVoices: Voice[] = [];
      const staffVoices: Voice[][] = [];
      const beams: Beam[] = [];
      const tuplets: Tuplet[] = [];
      const ties: StaveTie[] = [];
      const drumHeads: { note: StaveNote; size: 0 | 1 | 2; heads: ([string, string, string] | undefined)[] }[] = [];
      const lyricQueue: { note: StaveNote; staff: number; verse: number; text: string }[] = [];
      const placed: { staff: number; tick: number; note: StaveNote }[] = [];
      for (let st = 0; st < staffCount; st++) {
        const clef = CLEFS[score.staffClefs[st]] ?? CLEFS.G;
        const voices: Voice[] = [];
        const byVoice = eventsFor(score, mi, st);
        const multiVoice = byVoice.size > 1;
        const drums = isDrumStaff[st];
        for (const [voiceIdx, events] of [...byVoice.entries()].sort((a, b) => a[0] - b[0])) {
          const tickables: StaveNote[] = [];
          const tupletGroups = new Map<number, StaveNote[]>();
          const tupletInfo = new Map<number, { actual: number; normal: number }>();
          for (const e of events) {
            const nt = e.rest ?? e.notes![0];
            const isMeasureRest = !!e.rest && e.rest.durationType === 'measure';
            const dur = isMeasureRest ? 'w' : DURATIONS[nt.durationType] ?? 'q';
            const sorted = e.notes ? sortChord(score, e.notes) : [];
            // 두 성부 드럼은 쉼표를 위아래로 갈라 서로 겹치지 않게
            const restKey = drums && multiVoice ? (voiceIdx % 2 === 0 ? 'f/5' : 'e/4') : clef.restKey;
            const keys = e.notes ? sorted.map((n) => noteKey(score, n)) : [restKey];
            const drumStem = drums && e.notes ? drumOf(score, sorted[0])!.stem : undefined;
            const stem = e.notes?.[0].stemDirection ?? drumStem;
            const note = new StaveNote({
              keys,
              duration: dur + (e.rest ? 'r' : ''),
              clef: clef.clef,
              dots: isMeasureRest ? 0 : nt.dots,
              alignCenter: isMeasureRest,
              autoStem: !multiVoice && !stem,
            });
            if (multiVoice) note.setStemDirection(voiceIdx % 2 === 0 ? 1 : -1);
            else if (stem) note.setStemDirection(stem === 'up' ? 1 : -1);
            if (e.rest?.hidden) note.renderOptions.draw = false;
            if (!isMeasureRest && nt.dots) Dot.buildAndAttach([note], { all: true });
            if (e.notes) {
              for (const l of e.notes.flatMap((n) => n.lyrics)) {
                if (l.text) lyricQueue.push({ note, staff: st, verse: l.verse, text: l.text });
              }
              sorted.forEach((n, idx) => {
                const key = `${st}:${voiceIdx}:${n.pitch}`;
                if (n.tieFromPrev) {
                  const start = newTies.get(key) ?? pendingTies.get(key);
                  if (start && newTies.has(key)) {
                    ties.push(new StaveTie({ firstNote: start.note, lastNote: note, firstIndexes: [start.index], lastIndexes: [idx] }));
                  } else {
                    // 앞 줄에서 넘어온 붙임줄: 줄 머리에서 시작
                    ties.push(new StaveTie({ firstNote: null, lastNote: note, firstIndexes: [idx], lastIndexes: [idx] }));
                  }
                  newTies.delete(key);
                  pendingTies.delete(key);
                }
                if (n.tieToNext) newTies.set(key, { note, index: idx });
              });
            }
            if (drums && e.notes) {
              const size = nt.durationType === 'whole' ? 2 : nt.durationType === 'half' ? 1 : 0;
              drumHeads.push({ note, size, heads: sorted.map((n) => DRUM_HEADS[drumOf(score, n)!.head]) });
            }
            if (nt.tuplet) {
              const g = tupletGroups.get(nt.tuplet.id) ?? [];
              g.push(note);
              tupletGroups.set(nt.tuplet.id, g);
              tupletInfo.set(nt.tuplet.id, nt.tuplet);
            }
            tickables.push(note);
            placed.push({ staff: st, tick: e.tick, note });
          }
          for (const [id, notes] of tupletGroups) {
            const t = tupletInfo.get(id)!;
            tuplets.push(new Tuplet(notes, { numNotes: t.actual, notesOccupied: t.normal }));
          }
          const voice = new Voice({ numBeats: m.timeSig.n, beatValue: m.timeSig.d }).setMode(Voice.Mode.SOFT);
          voice.addTickables(tickables);
          voices.push(voice);
          const beamable = tickables.filter((n) => !n.isRest()) as StemmableNote[];
          beams.push(...Beam.generateBeams(beamable, {
            groups: Beam.getDefaultBeamGroups(`${m.timeSig.n}/${m.timeSig.d}`),
            maintainStemDirections: multiVoice || drums,
          }));
        }
        if (voices.length && !drums) Accidental.applyAccidentals(voices, KEY_NAMES[m.keySig] ?? 'C');
        staffVoices.push(voices);
        allVoices.push(...voices);
      }
      if (allVoices.length) {
        const formatter = new Formatter();
        staffVoices.forEach((vs) => vs.length && formatter.joinVoices(vs));
        const avail = staves[0].getNoteEndX() - staves[0].getNoteStartX() - 12;
        formatter.format(allVoices, Math.max(avail, 20));
        // 기둥 방향이 정해지면 음표머리가 새로 만들어지므로, 드럼 머리는 그리기 직전에 바꾼다
        for (const h of drumHeads) {
          h.heads.forEach((glyphs, i) => {
            if (glyphs) h.note.noteHeads[i].setText(glyphs[h.size]);
          });
        }
        staffVoices.forEach((vs, st) => vs.forEach((v) => v.draw(ctx, staves[st])));
      }
      beams.forEach((b) => b.setContext(ctx).draw());
      tuplets.forEach((t) => t.setContext(ctx).draw());
      ties.forEach((t) => t.setContext(ctx).draw());

      // 코드 기호: 그 박자의 음표 위에, 음표가 없으면 마디 안 비율 위치에
      ctx.save();
      ctx.setFont(CHORD_FONT, 15, 'bold');
      for (const ch of score.chords) {
        if (ch.measure !== mi) continue;
        const st = ch.staff;
        const at = placed.find((p) => p.staff === st && p.tick === ch.tick && !p.note.isRest());
        const ratio = (ch.tick - m.tick) / m.length;
        const x = at
          ? at.note.getAbsoluteX() - 2
          : staves[st].getNoteStartX() + ratio * (staves[st].getNoteEndX() - staves[st].getNoteStartX()) + 4;
        const yTop = staves[st].getYForLine(0) - 24 - (voltaByMeasure.has(mi) && st === 0 ? 4 : 0);
        ctx.fillText(ch.text, x, yTop);
      }
      ctx.restore();

      // 가사: 보표 아래 일정한 줄에 음표 머리 가운데 맞춰 쓴다
      ctx.save();
      ctx.setFont(LYRIC_FONT, 14);
      for (const l of lyricQueue) {
        const baseY = staves[l.staff].getYForLine(4) + lyricTop[l.staff] + l.verse * LYRIC_LINE;
        const cx = l.note.getAbsoluteX() + l.note.getGlyphWidth() / 2;
        const w = ctx.measureText(l.text).width;
        ctx.fillText(l.text, cx - w / 2, baseY);
      }
      ctx.restore();

      if (k === 0 && staffCount > 1) {
        new StaveConnector(staves[0], staves[staffCount - 1]).setType('singleLeft').setContext(ctx).draw();
        new StaveConnector(staves[0], staves[staffCount - 1]).setType('bracket').setContext(ctx).draw();
      }
      const tickX = new Map<number, number>();
      for (const p of placed) {
        const x = p.note.getAbsoluteX();
        const prev = tickX.get(p.tick);
        if (prev === undefined || x < prev) tickX.set(p.tick, x);
      }
      measureBoxes[mi] = {
        ticks: [...tickX.entries()].map(([tick, x]) => ({ tick: tick - m.tick, x })).sort((a, b) => a.tick - b.tick),
        top: staves[0].getYForLine(0) - 10,
        bottom: staves[staffCount - 1].getYForLine(4) + 10,
        system: si,
        x,
        width,
        noteStartX: staves[0].getNoteStartX(),
        noteEndX: staves[0].getNoteEndX(),
      };
      x += width;
    });

    // 줄 끝까지 이어지지 못한 붙임줄은 줄 끝에서 닫는다
    for (const t of newTies.values()) {
      new StaveTie({ firstNote: t.note, lastNote: null, firstIndexes: [t.index], lastIndexes: [t.index] }).setContext(ctx).draw();
    }
    pendingTies = newTies;

    const svg = div.querySelector('svg')!;
    svg.setAttribute('viewBox', `0 0 ${SYSTEM_WIDTH} ${systemHeight}`);
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.style.width = '100%';
    svg.style.height = 'auto';
    svgs.push(svg);
  });

  return { systems: svgs, measureBoxes, systemWidth: SYSTEM_WIDTH };
}
