// 자막 상자: 종류마다 넣기·빼기·투명도·색
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildAss, boxSetting} from '../engine/subs.mjs'

const clip = (boxes, extra = {}) => ({start: 100, end: 130, title: '제목', layout: 'crop', segments: [{start: 101, end: 103, text: '안녕'}], boxes,
  edit: {on: true, opts: {}, range: [100, 130], outro: '끝', captions: [{start: 102, end: 104, text: '메모', style: 'note'}, {start: 105, end: 106, text: '속', style: 'thought'}], chats: [{start: 102, end: 104, text: '채팅'}]}, ...extra})
const style = (ass, name) => ass.split('\r\n').find(l => l.startsWith(`Style: ${name},`)).slice(7).split(',')
const BS = 15, OUT = 16, OC = 5

test('설정이 없으면 원래 모양 그대로', () => {
  const a = buildAss(clip(null))
  assert.equal(style(a, 'Note')[BS], '3')
  assert.equal(style(a, 'Note')[OC], '&H00FFFFFF')
  assert.equal(style(a, 'Sub')[BS], '1')
})

test('투명도: 0%는 꽉 찬 상자, 50%는 반투명, 100%면 상자 대신 상자 색 테두리', () => {
  assert.equal(style(buildAss(clip({chat: {alpha: 0}})), 'ChatBox')[OC], '&H00FFFFFF')
  assert.equal(style(buildAss(clip({chat: {alpha: 50}})), 'ChatBox')[OC], '&H80FFFFFF')
  const s = style(buildAss(clip({chat: {alpha: 100}})), 'ChatBox')
  assert.equal(s[BS], '1')
  assert.equal(s[OC], '&H00FFFFFF')
  assert.ok(Number(s[OUT]) >= 4)
})

test('상자 넣기: 상자가 없던 자막(말 자막·제목)에도 넣고 색을 고를 수 있다', () => {
  const a = buildAss(clip({sub: {mode: 'box', alpha: 30, color: '#112233'}, title: {mode: 'box'}}))
  assert.equal(style(a, 'Sub')[BS], '3')
  assert.equal(style(a, 'Sub')[OC], '&H4D332211')
  assert.equal(style(a, 'Title')[BS], '3')
  assert.equal(style(a, 'Title')[OC].slice(2, 4), '66') // 새 상자 기본 40%
})

test('상자 빼기: 효과·상황 자막 모두에서 상자가 사라지고 테두리가 된다', () => {
  const a = buildAss(clip({caption: {mode: 'none'}}))
  for (const n of ['Note', 'Label', 'Small']) assert.equal(style(a, n)[BS], '1')
})

test('글자를 나타나게 하는 \\alpha 태그가 상자 투명도를 덮어쓰지 않는다', () => {
  const a = buildAss(clip({caption: {mode: 'box', alpha: 50}, hook: {mode: 'box', alpha: 20}}))
  const th = a.split('\r\n').find(l => l.includes(',Thought,'))
  assert.match(th, /\\1a&H00&\\3a&H80&/)
  assert.doesNotMatch(th, /\\alpha&H00&/)
  const outro = a.split('\r\n').find(l => l.includes(',Hook,') && l.includes('끝'))
  assert.match(outro, /\\3a&H33&/)
})

test('꾸미기 공간 글자: 상자 넣기면 상자 모양, 빼기면 테두리 모양', () => {
  const band = {on: true, text: '채널', text_style: 'outline'}
  const boxed = buildAss(clip({band: {mode: 'box', alpha: 60, color: '#FF0000'}}, {band}))
  assert.match(boxed, /,BandBox,.*\\3c&H0000FF&/)
  assert.equal(style(boxed, 'BandBox')[OC].slice(2, 4), '99')
  const none = buildAss(clip({band: {mode: 'none'}}, {band: {...band, text_style: 'box'}}))
  assert.match(none, /Dialogue: 6,[^\n]*,Band,/)
  assert.deepEqual(boxSetting({}, 'sub'), {mode: 'auto', alpha: null, color: null})
})
