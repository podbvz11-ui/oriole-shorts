import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildTimeline, keepPieces, mergeRanges} from '../engine/edit.mjs'
import {buildAss, sfxEvents, emphasize} from '../engine/subs.mjs'
import {normalizePlan} from '../engine/ai.mjs'

const clip = (edit, extra = {}) => ({start: 100, end: 130, title: '제목', layout: 'crop', segments: [], edit: {on: true, opts: {}, ...edit}, ...extra})

test('컷: 겹치는 구간은 합치고, 너무 짧게 남는 조각은 버린다', () => {
  assert.deepEqual(mergeRanges([{start: 5, end: 7}, {start: 6, end: 9}, {start: -1, end: 1}], 0, 10), [[0, 1], [5, 9]])
  assert.deepEqual(keepPieces(0, 10, [{start: 2, end: 3}, {start: 3.1, end: 4}]), [[0, 2], [4, 10]]) // 0.1초 조각은 버림
  assert.deepEqual(keepPieces(0, 10, [{start: 0, end: 10}]), [[0, 10]]) // 전부 자르면 원본 유지
})

test('타임라인: 컷을 빼고, 줌 경계로 샷을 나누고, 출력 시간을 계산한다', () => {
  const tl = buildTimeline(clip({cuts: [{start: 105, end: 108}], zooms: [{start: 110, end: 112, scale: 1.4, x: 0.5, y: 0.4}]}))
  assert.equal(tl.duration, 27)
  assert.deepEqual(tl.shots.map(s => [s.start, s.end, s.zoom?.scale ?? 1]), [[100, 105, 1], [108, 110, 1], [110, 112, 1.4], [112, 130, 1]])
  assert.equal(tl.mapMain(104), 4)
  assert.equal(tl.mapMain(106), null) // 잘린 곳
  assert.equal(tl.mapMain(109), 6)
  // 잘린 곳에 걸친 자막은 경계에 붙는다
  assert.deepEqual(tl.spans(104, 109), [[4, 6]])
  assert.deepEqual(tl.spans(105.5, 107), []) // 전부 잘린 자막은 안 나온다
})

test('티저: 맨 앞에 붙고, 본편은 그만큼 뒤로 밀린다', () => {
  const tl = buildTimeline(clip({teaser: {start: 125, end: 127}}))
  assert.equal(tl.teaserDur, 2)
  assert.equal(tl.duration, 32)
  assert.deepEqual([tl.shots[0].start, tl.shots[0].end, tl.shots[0].kind], [125, 127, 'teaser'])
  assert.equal(tl.mapMain(100), 2)
  assert.deepEqual(tl.spans(126, 128), [[1, 2], [28, 30]]) // 티저 + 본편 두 번 나온다
  // 티저 끝에는 '휙'이 자동으로
  assert.deepEqual(sfxEvents(clip({teaser: {start: 125, end: 127}})).map(s => s.kind), ['whoosh'])
})

test('편집을 끄면 컷·줌·티저 없이 원래 구간 그대로', () => {
  const tl = buildTimeline(clip({on: false, cuts: [{start: 105, end: 108}], teaser: {start: 125, end: 127}}))
  assert.equal(tl.duration, 30)
  assert.equal(tl.shots.length, 1)
  const tl2 = buildTimeline(clip({opts: {cuts: false}, cuts: [{start: 105, end: 108}]}))
  assert.equal(tl2.duration, 30)
})

test('효과음은 출력 시간으로 바뀌고, 잘린 곳의 효과음은 빠진다', () => {
  const c = clip({cuts: [{start: 105, end: 108}], sfx: [{t: 101, kind: 'pop'}, {t: 106, kind: 'ding'}, {t: 110, kind: 'impact'}]})
  assert.deepEqual(sfxEvents(c).map(s => [s.t, s.kind]), [[1, 'pop'], [7, 'impact']])
  assert.deepEqual(sfxEvents(clip({opts: {sfx: false}, sfx: [{t: 101, kind: 'pop'}]})), [])
})

test('강조 단어에 색 태그를 넣고, 없는 단어는 무시한다', () => {
  assert.equal(emphasize('아 이겼다 진짜', ['이겼다'], 'green'), '아 {\\1c&H6BFF7C&}이겼다{\\1c&HFFFFFF&} 진짜')
  assert.equal(emphasize('아 이겼다', ['없는말']), '아 이겼다')
  assert.equal(emphasize('{위험} 글자', ['위험']), '｛{\\1c&H00E1FF&}위험{\\1c&HFFFFFF&}｝ 글자')
})

test('ASS: 훅·효과 자막·강조 자막이 출력 시간에 맞게 들어간다', () => {
  const c = clip({hook: '누가 피할까?', cuts: [{start: 105, end: 108}], captions: [{start: 110, end: 111.5, text: '(정적)', pos: 'top', style: 'small'}]},
    {segments: [{start: 109, end: 110, text: '눈 피하더라고', em: ['피하더라고'], color: 'yellow'}]})
  const ass = buildAss(c)
  assert.match(ass, /Dialogue: 3,0:00:00\.00,0:00:02\.40,Hook,.*누가 피할까\?/)
  assert.match(ass, /Dialogue: 2,0:00:07\.00,0:00:08\.50,Small,.*\(정적\)/)
  assert.match(ass, /Dialogue: 0,0:00:06\.00,0:00:07\.00,Sub,,0,0,0,,\{\\an2\\pos\(540,\d+\)\}\{\\fscx86.*눈 \{\\1c&H00E1FF&\}피하더라고/)
  // 편집 옵션을 끄면 빠진다
  const off = buildAss(clip({opts: {hook: false, captions: false, emphasis: false}, hook: '훅', captions: [{start: 101, end: 102, text: 'ㅋㅋ', pos: 'top', style: 'impact'}]},
    {segments: [{start: 101, end: 102, text: '말 자막', em: ['자막']}]}))
  assert.doesNotMatch(off, /Hook,,|Impact,,|Sub,,0,0,0,,.*\\1c/)
  assert.match(off, /Sub,,0,0,0,,\{\\an2\\pos\(540,\d+\)\}말 자막/)
})

test('AI 편집 계획 보정: 시간 변환, 범위·배율 제한, 없는 강조 단어 제거, 컷 총량 제한', () => {
  const segments = [{start: 100, end: 102, text: '아 이겼다'}, {start: 103, end: 104, text: '진짜로'}]
  const r = normalizePlan({
    hook: ' 끝까지 봐 ', teaser_use: true, teaser: {start: 20, end: 30},
    cuts: [{start: 1, end: 1.1}, {start: 2, end: 12}, {start: 14, end: 16}],
    zooms: [{start: 3, end: 20, scale: 3, x: 2, y: -1}],
    emphasis: [{index: 0, word: '이겼다', color: 'green'}, {index: 1, word: '없음', color: 'red'}, {index: 9, word: 'x', color: 'red'}],
    captions: [{start: 5, end: 9, text: '레전드 장면이다 진짜로 진짜', pos: 'left', style: 'weird'}],
    sfx: [{t: 5, kind: 'pop'}, {t: 6, kind: 'laser'}],
  }, {start: 100, seconds: 20, segments})
  assert.equal(r.hook, '끝까지 봐')
  assert.equal(r.teaser, null) // 클립 끝을 넘어 길이가 0이 되는 티저는 버린다
  assert.deepEqual(r.cuts, [{start: 114, end: 116}]) // 0.1초 컷 버림, 10초 컷은 총량(45%) 초과로 버림
  assert.deepEqual(r.zooms, [{start: 103, end: 109, scale: 1.8, x: 1, y: 0}])
  assert.deepEqual(r.emphasis, [{index: 0, word: '이겼다', color: 'green'}])
  assert.deepEqual(r.captions, [{start: 105, end: 109, text: '레전드 장면이다 진짜로 진짜', pos: 'top', style: 'impact'}]) // 16자까지
  assert.deepEqual(r.sfx, [{t: 105, kind: 'pop'}])
})
