import { describe, expect, it } from 'vitest';
import { leadingSilence } from '../src/audio/player';
import { drumNote } from '../src/core/drums';
import { loopForMeasures } from '../src/core/loop';
import { parseMscx } from '../src/core/parseMscx';
import { buildTimeline } from '../src/core/timeline';
import { drumLineKey } from '../src/render/renderScore';
import { sectionRange } from '../src/ui/loop';
import { playedSections } from '../src/ui/songform';

const chord = (dur: string, ...notes: string[]) => `<Chord><durationType>${dur}</durationType>${notes.join('')}</Chord>`;
const note = (pitch: number, extra = '') => `<Note>${extra}<pitch>${pitch}</pitch><tpc>14</tpc></Note>`;
const q = (pitch: number) => chord('quarter', note(pitch)).repeat(4);
const mark = (t: string) => `<RehearsalMark><text>${t}</text></RehearsalMark>`;

/** 1 |: 2 3 :| 4 — A(1) B(2) C(4), 멜로디와 드럼 두 보표 */
const xml = `<?xml version="1.0"?><museScore version="4.70"><Score><Division>480</Division>
<Part id="1"><Staff><StaffType group="pitched"/></Staff><trackName>Melody</trackName><Instrument><instrumentId>voice</instrumentId></Instrument></Part>
<Part id="2"><Staff><StaffType group="percussion"/><defaultClef>PERC</defaultClef></Staff><trackName>Drums</trackName>
<Instrument><instrumentId>drum.group.set</instrumentId><useDrumset>1</useDrumset>
<Drum pitch="36"><head>normal</head><line>7</line><stem>2</stem></Drum>
<Drum pitch="42"><head>cross</head><line>-1</line><stem>1</stem></Drum>
<Drum pitch="52"><head>normal</head><noteheads><quarter>noteheadHeavyXHat</quarter></noteheads><line>-3</line><stem>1</stem></Drum>
</Instrument></Part>
<Staff id="1">
<Measure><voice><TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>${mark('A')}${q(60)}</voice></Measure>
<Measure><startRepeat/><voice>${mark('B')}${q(62)}</voice></Measure>
<Measure><endRepeat>2</endRepeat><voice>${q(64)}</voice></Measure>
<Measure><voice>${mark('C')}${q(65)}</voice></Measure>
</Staff>
<Staff id="2">${`<Measure><voice>${chord('quarter', note(42, '<head>cross</head>'), note(36)).repeat(3)}<Rest><visible>0</visible><durationType>quarter</durationType></Rest></voice></Measure>`.repeat(4)}</Staff>
</Score></museScore>`;
const score = parseMscx(xml);
const tl = buildTimeline(score);

describe('드럼 보표', () => {
  it('음자리표 표시가 없어도 드럼은 타악기, 멜로디는 높은음자리표', () => {
    expect(score.staffClefs).toEqual(['G', 'PERC']);
    expect(score.parts.map((p) => !!p.drumset)).toEqual([false, true]);
  });
  it('파일의 드럼 악기표를 쓰고, 없는 음은 기본표로 채운다', () => {
    const kit = score.parts[1].drumset;
    expect(drumNote(kit, 36)).toEqual({ line: 7, head: 'normal', stem: 'down' });
    expect(drumNote(kit, 52).head).toBe('noteheadHeavyXHat');
    expect(drumNote(kit, 48)).toEqual({ line: 1, head: 'normal', stem: 'up' });
  });
  it('오선 위치를 음 이름으로 (맨 위 줄 = f/5)', () => {
    expect([-1, 0, 3, 7, 9].map(drumLineKey)).toEqual(['g/5', 'f/5', 'c/5', 'f/4', 'd/4']);
  });
  it('음표머리 지정과 숨긴 쉼표를 읽는다', () => {
    expect(score.notes.find((n) => n.pitch === 42)?.head).toBe('cross');
    expect(score.rests[0].hidden).toBe(true);
  });
  it('mp3 앞 무음 길이를 잰다', () => {
    const d = new Float32Array(1000);
    d.fill(0.5, 441);
    expect(leadingSilence(d, 44100)).toBeCloseTo(0.009, 4);
  });
});

describe('구간 반복', () => {
  // 연주 순서(마디 번호-1): 0 | 1 2 | 1 2 | 3
  const orders = (a: number, b: number, now = 0) => {
    const r = loopForMeasures(tl, a, b, now);
    return r && [r.from, r.to];
  };
  it('여러 번 나오는 마디는 지금 위치에서 가장 먼저 나오는 회차', () => {
    expect(orders(1, 2)).toEqual([1, 2]);
    expect(orders(1, 2, tl.measures[3].time)).toEqual([3, 4]);
    expect(orders(1, 2, tl.totalTime)).toEqual([1, 2]);
  });
  it('거꾸로 골라도 같고, 가장 짧게 이어지는 곳을 고른다', () => {
    expect(orders(2, 1)).toEqual([1, 2]);
    expect(orders(2, 3)).toEqual([4, 5]);
    expect(orders(0, 3)).toEqual([0, 5]);
  });
  it('한 마디만 골라도 된다', () => {
    const r = loopForMeasures(tl, 3, 3)!;
    expect(r.end - r.start).toBeCloseTo(2);
  });
  it('송폼 구간은 다음 구간 직전까지', () => {
    const sec = playedSections(score, tl);
    expect(sec.map((s) => s.label)).toEqual(['A', 'B', 'B', 'C']);
    expect(sectionRange(tl, sec, tl.measures[4].time + 0.1)).toMatchObject({ from: 3, to: 4, label: 'B' });
    expect(sectionRange(tl, sec, tl.totalTime)).toMatchObject({ from: 5, to: 5, label: 'C' });
  });
});
