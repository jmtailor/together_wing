import { describe, expect, it } from 'vitest';
import { barPhases, beatTicks, measureBeats } from '../src/core/beats';
import { parseMscx } from '../src/core/parseMscx';

const rest = '<Rest><durationType>measure</durationType></Rest>';
const m = (inner = '', attr = '', outer = '') => `<Measure ${attr}>${outer}<voice>${inner}${rest}</voice></Measure>`;
const sig = (n: number, d: number) => `<TimeSig><sigN>${n}</sigN><sigD>${d}</sigD></TimeSig>`;
const parse = (bpm: number, measures: string) =>
  parseMscx(`<museScore version="4.70"><Score><Division>480</Division><Part><Staff/><Instrument/></Part><Staff id="1">${measures.replace('<voice>', `<voice><Tempo><tempo>${bpm / 60}</tempo></Tempo>`)}</Staff></Score></museScore>`);
const beats = (s: ReturnType<typeof parse>) => {
  const ph = barPhases(s);
  return s.measures.map((_, i) => measureBeats(s, i, ph[i]).map((b) => (b.accent ? '>' : '') + b.offset));
};

describe('메트로놈 박', () => {
  it('3박+1박으로 나뉜 마디는 합쳐서 4번, 뒤쪽 첫 박은 강박이 아니다', () => {
    const s = parse(107, m(sig(4, 4)) + m('', 'len="3/4"') + m('', 'len="1/4"') + m());
    expect(beats(s)).toEqual([['>0', '480', '960', '1440'], ['>0', '480', '960'], ['0'], ['>0', '480', '960', '1440']]);
  });
  it('6/8은 점4분음표마다, 나뉜 3/8은 한 번씩', () => {
    const s = parse(107, m(sig(6, 8)) + m('', 'len="3/8"') + m('', 'len="3/8"'));
    expect(beats(s)).toEqual([['>0', '720'], ['>0'], ['0']]);
  });
  it('느린 6/8은 8분음표마다, 3/8은 겹박자가 아니다', () => {
    expect(beatTicks(parse(80, m(sig(6, 8))), 0)).toBe(240);
    expect(beatTicks(parse(90, m(sig(6, 8))), 0)).toBe(720);
    expect(beatTicks(parse(120, m(sig(3, 8))), 0)).toBe(240);
  });
  it('곡 첫머리 못갖춘마디는 강박 없이 시작한다', () => {
    expect(beats(parse(100, m(sig(4, 4), 'len="1/4"') + m()))).toEqual([['0'], ['>0', '480', '960', '1440']]);
  });
});

describe('조표', () => {
  it("'조표 없음'으로 바뀌면 앞 조표를 지운다", () => {
    const key = (x: string) => `<KeySig>${x}</KeySig>`;
    const s = parse(100, m(key('<concertKey>3</concertKey>') + sig(4, 4)) + m() + m(key('<custom>1</custom><mode>none</mode>')) + m(key('<concertKey>-2</concertKey>')));
    expect(s.measures.map((x) => x.keySig)).toEqual([3, 3, 0, -2]);
  });
});
