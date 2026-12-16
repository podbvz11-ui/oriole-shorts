// 꾸미기 기능: 색상 코드, 소리 자막, 진행 바·엔딩, 화면 효과, 꾸미기 공간, 자막 위치, 상황 자막
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hexColor, effectEvents} from '../engine/edit.mjs'
import {buildAss, assColor, bandArea, subPoint, srcToOut} from '../engine/subs.mjs'
import {normalizePlan, normalizeSegments} from '../engine/ai.mjs'

const clip = (edit, extra = {}) => ({start: 100, end: 130, title: '제목', layout: 'crop', crop_x: 0.5, segments: [], edit: {on: true, opts: {}, ...edit}, ...extra})
const dialogues = ass => ass.split('\r\n').filter(l => l.startsWith('Dialogue'))

test('색상 코드: 이름·#RGB·#RRGGBB를 받고 ASS 색(BGR)으로 바꾼다', () => {
  assert.equal(hexColor('#ff8800'), '#FF8800')
  assert.equal(hexColor('f80'), '#FF8800')
  assert.equal(hexColor('yellow'), '#FFE100')
  assert.equal(hexColor('보라'), null)
  assert.equal(assColor('#112233'), '&H332211&')
})

test('자막 글자색·테두리색을 고르면 자막 스타일에 들어간다', () => {
  const ass = buildAss(clip({}, {sub_color: '#00FF88', sub_outline: '#220044'}))
  assert.match(ass, /Style: Sub,Malgun Gothic,86,&H0088FF00,&H000000FF,&H00440022,/)
})

test('소리 자막은 크게 흔들리고, (비명)처럼 설명만 한 자막은 버린다', () => {
  const ass = buildAss(clip({}, {segments: [{start: 101, end: 102, text: '으아아아악', sound: true}]}))
  assert.match(ass, /Sub,,0,0,0,,\{\\an2\\pos\(540,\d+\)\}\{\\fs108\}\{\\fscx55.*\\frz-5.*으아아아악/)
  const segs = normalizeSegments([{start: 0, end: 1, text: '(비명)', sound: true}, {start: 1, end: 2, text: '끄아악', sound: true}, {start: 2, end: 3, text: '안녕', sound: false}], 5)
  assert.deepEqual(segs.map(s => [s.text, !!s.sound]), [['끄아악', true], ['안녕', false]])
  assert.deepEqual(normalizeSegments([{start: 0, end: 1, text: '끄아악', sound: true}], 5, {sounds: 'off'}), [])
})

test('진행 바·엔딩 문구가 들어가고, 끄면 빠진다', () => {
  const ass = buildAss(clip({outro: '다음 편에서'}))
  assert.match(ass, /Dialogue: 7,0:00:00\.00,0:00:30\.00,Bar,.*\\clip\(0,0,0,1920\)\\t\(0,30000,\\clip\(0,0,1080,1920\)\)/)
  assert.match(ass, /Dialogue: 3,0:00:27\.80,0:00:30\.00,Hook,.*다음 편에서/)
  const off = buildAss(clip({outro: '다음 편에서', opts: {outro: false, progress: false}}))
  assert.doesNotMatch(off, /Bar,,|다음 편에서/)
})

test('화면 효과: 출력 시간으로 바뀌고, 캠·게임 대상은 캠+게임 화면에서만 남는다', () => {
  const e = {cuts: [{start: 105, end: 108}], effects: [{start: 110, end: 111, kind: 'shake', target: 'cam'}, {start: 106, end: 107, kind: 'flash', target: 'all'}, {start: 101, end: 102, kind: 'zzz'}]}
  assert.deepEqual(effectEvents(clip(e)), [{start: 7, end: 8, kind: 'shake', target: 'all'}]) // crop이면 전체, 잘린 곳·모르는 효과는 빠짐
  assert.deepEqual(effectEvents(clip(e, {layout: 'split', cam: {x: 0.7, y: 0.6, w: 0.3, h: 0.4}})), [{start: 7, end: 8, kind: 'shake', target: 'cam'}])
  assert.deepEqual(effectEvents(clip({...e, opts: {effects: false}})), [])
})

test('꾸미기 공간: 높이·영상 영역을 계산하고 글자·말 자막 위치를 옮긴다', () => {
  const band = {on: true, pos: 'top', size: 0.15, text: '꾀꼬리 TV', text_style: 'box', text_anim: 'marquee', text_color: '#ffcc00'}
  assert.deepEqual(bandArea(clip({}, {band})), {bh: 288, vy0: 288, vh: 1632, pos: 'top'})
  const ass = buildAss(clip({}, {band}))
  assert.match(ass, /BandBox,,0,0,0,,\{\\an4\\move\(1080,144,-\d+,144\).*\\1c&H00CCFF&.*꾀꼬리 TV/)
  assert.match(ass, /Style: Title,.*,8,50,50,390,1/) // 제목이 공간 아래로 내려간다 (288 + 120*0.85)
  const bottom = buildAss(clip({}, {band: {...band, pos: 'bottom', text_anim: 'none'}}))
  assert.match(bottom, /BandBox,,0,0,0,,\{\\an5\\pos\(540,1776\)/)
  assert.deepEqual(bandArea(clip({}, {band: {...band, on: false}})), {bh: 0, vy0: 0, vh: 1920})
})

test('말 자막 위치: 캠·게임 영역의 위·가운데·아래나 끌어 놓은 위치로', () => {
  const split = {layout: 'split', split_ratio: 0.4, cam: {x: 0.7, y: 0.6, w: 0.3, h: 0.4}}
  assert.deepEqual(subPoint(clip({}, {...split, sub_pos: {panel: 'game', x: 0.5, y: 0.5}})), [540, 768 + 576])
  assert.deepEqual(subPoint(clip({}, {...split, sub_pos: {panel: 'cam', x: 0.3, y: 0.8}})), [324, 614])
  assert.equal(subPoint(clip({})), null)
  const ass = buildAss(clip({}, {...split, show_title: false, sub_pos: {panel: 'cam', x: 0.5, y: 0.2}, segments: [{start: 101, end: 102, text: '안녕'}]}))
  assert.match(ass, /Sub,,0,0,0,,\{\\an5\\pos\(540,154\)\}/)
  // 제목이 있으면 제목과 겹치지 않게 아래로 비켜난다
  const y = Number(buildAss(clip({}, {...split, sub_pos: {panel: 'cam', x: 0.5, y: 0.2}, segments: [{start: 101, end: 102, text: '안녕'}]})).match(/Sub,,0,0,0,,\{\\an5\\pos\(540,(\d+)\)/)[1])
  assert.ok(y > 154)
})

test('상황 자막: 대상 위치(x,y)를 출력 화면 좌표로 바꿔 그 위에 붙인다', () => {
  // 가운데 자르기(crop_x 0.5): 원본 가운데 x=0.5 → 출력 540
  const [ox, oy] = srcToOut(clip({}), 0.5, 0.3)
  assert.equal(Math.round(ox), 540)
  assert.equal(Math.round(oy), 576)
  const ass = buildAss(clip({captions: [{start: 101, end: 103, text: '(죽은 거 아님)', style: 'note', pos: 'top', x: 0.5, y: 0.3}]}))
  assert.match(ass, /Dialogue: 2,0:00:01\.00,0:00:03\.00,Note,,0,0,0,,\{\\an2\\pos\(540,564\)\}.*\(죽은 거 아님\)/)
  // 캠+게임 화면: 캠 영역에 고른 효과 자막은 캠 패널 안 아래쪽
  const split = {layout: 'split', split_ratio: 0.4, cam: {x: 0.7, y: 0.6, w: 0.3, h: 0.4}}
  const a2 = buildAss(clip({captions: [{start: 101, end: 102, text: 'ㅋㅋ', style: 'impact', pos: 'bottom', area: 'cam'}]}, split))
  assert.match(a2, /Impact,,0,0,0,,\{\\an5\\pos\(540,614\)\}/)
})

test('AI 편집 계획: 화면 효과·엔딩 문구·상황 자막 위치를 보정한다', () => {
  const r = normalizePlan({
    hook: '', outro: '  이게 사랑이지  ', teaser_use: false, teaser: {start: 0, end: 0}, cuts: [], zooms: [], emphasis: [], sfx: [],
    captions: [{start: 1, end: 2, text: '(로딩 중…)', pos: 'top', style: 'note', x: 0.62, y: 0.31}, {start: 3, end: 4, text: '???', pos: 'top', style: 'big', x: -1, y: -1}],
    effects: [{start: 2, end: 9, kind: 'gray', target: 'cam'}, {start: 3, end: 3.1, kind: 'flash', target: 'all'}, {start: 4, end: 5, kind: 'laser', target: 'all'}],
  }, {start: 100, seconds: 20, segments: [], layout: 'crop'})
  assert.equal(r.outro, '이게 사랑이지')
  assert.deepEqual(r.effects, [{start: 102, end: 106, kind: 'gray', target: 'all'}]) // 4초까지, 짧은 것·모르는 것 버림, crop이면 all
  assert.deepEqual(r.captions.map(c => [c.style, c.x, c.y]), [['note', 0.62, 0.31], ['big', undefined, undefined]])
})
