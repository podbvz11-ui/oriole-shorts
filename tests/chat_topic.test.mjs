// 시청자 채팅 말풍선, 주제로 찾기
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildAss} from '../engine/subs.mjs'
import {normalizePlan, topicPrompt, reviewPrompt} from '../engine/ai.mjs'
import {pickCandidates} from '../engine/highlights.mjs'

const clip = (edit, extra = {}) => ({start: 100, end: 130, title: '제목', layout: 'crop', crop_x: 0.5, segments: [], edit: {on: true, opts: {}, ...edit}, ...extra})
const chatLines = ass => ass.split('\r\n').filter(l => l.startsWith('Dialogue') && l.includes('ChatBox'))

test('채팅: 실제 채팅 기록에 있는 글만 남기고 지어낸 채팅은 버린다', () => {
  const chat = [{t: 99, m: '형 그거 춤 춰줘요 ㅋㅋ', kind: 'chat'}, {t: 101, m: '안녕하세요', kind: 'chat'}]
  const r = normalizePlan({chats: [{start: 1, end: 3, text: '형 그거 춤 춰줘요'}, {start: 4, end: 6, text: '지어낸 채팅이에요'}, {start: 7, end: 20, text: '안녕하세요'}]}, {start: 100, seconds: 20, chat})
  assert.equal(r.chats.length, 2)
  assert.deepEqual(r.chats[0], {start: 101, end: 103, text: '형 그거 춤 춰줘요'})
  assert.ok(r.chats[1].end - r.chats[1].start <= 5) // 최대 5초
  assert.equal(normalizePlan({chats: [{start: 1, end: 3, text: '아무거나'}]}, {start: 100, seconds: 20, chat: []}).chats.length, 0)
})

test('채팅 말풍선: 왼쪽에서 들어오고, 겹치면 아래 칸으로 쌓이며, 끄면 안 나온다', () => {
  const c = clip({chats: [{start: 102, end: 105, text: '형 춤 춰줘요'}, {start: 103, end: 106, text: 'ㅋㅋㅋ'}, {start: 110, end: 112, text: '다음 채팅'}]})
  const lines = chatLines(buildAss(c))
  assert.equal(lines.length, 3)
  assert.match(lines[0], /\\move\(-640,(\d+),56,\1/)
  assert.match(lines[0], /시청자 채팅\\N.*형 춤 춰줘요/)
  const y = l => Number(l.match(/\\move\(-640,(\d+)/)[1])
  assert.ok(y(lines[1]) > y(lines[0])) // 겹친 두 번째는 아래 칸
  assert.equal(y(lines[2]), y(lines[0])) // 첫 칸이 비면 다시 첫 칸
  assert.equal(chatLines(buildAss(clip({chats: c.edit.chats, opts: {chats: false}}))).length, 0)
})

test('채팅 말풍선: 캠+게임 화면이면 게임 영역 위쪽에 놓인다', () => {
  const c = clip({chats: [{start: 102, end: 105, text: '채팅'}]}, {layout: 'split', cam: {x: 0, y: 0, w: 0.2, h: 0.2}, game: {x: 0, y: 0, w: 1, h: 1}, split_ratio: 0.4})
  const y = Number(chatLines(buildAss(c))[0].match(/\\move\(-640,(\d+)/)[1])
  assert.ok(y > 1920 * 0.4 && y < 1920 * 0.55)
})

test('주제로 찾기: 주제 구간 밖의 순간은 후보로 고르지 않는다', () => {
  const n = 400 // 5초 단위 × 400 = 2000초
  const sig = {bin: 5, chat: new Array(n).fill(0), react: new Array(n).fill(0), gifts: new Array(n).fill(0), vol: new Array(n).fill(-90)}
  sig.chat[20] = 50 // 100초: 주제 밖의 큰 반응
  sig.chat[300] = 30 // 1500초: 주제 안
  const all = pickCandidates(sig, 2000, {count: 2, bounds: [{start: 0, end: 2000}]})
  assert.ok(all.some(c => c.peak < 200))
  const only = pickCandidates(sig, 2000, {count: 5, bounds: [{start: 1400, end: 1700}], only: true})
  assert.ok(only.length >= 1)
  assert.ok(only.every(c => c.start >= 1400 && c.end <= 1700))
})

test('주제로 찾기: AI에게 장면 번호·시각·채팅과 주제를 넘긴다', () => {
  const t = topicPrompt({topic: '공포게임 하는 장면에서만', items: [{id: 1, t: 65, chat: ['무섭다']}, {id: 2, t: 3725, chat: []}]})
  assert.match(t, /공포게임 하는 장면에서만/)
  assert.match(t, /1 \/ 1:05 \/ 무섭다/)
  assert.match(t, /2 \/ 1:02:05 \/ -/)
  const r = reviewPrompt({start: 0, end: 60, frames: [], chat: [], vod: {title: 't'}, topic: '공포게임'})
  assert.match(r, /사용자가 원하는 주제: "공포게임"/)
  assert.doesNotMatch(reviewPrompt({start: 0, end: 60, frames: [], chat: [], vod: {title: 't'}}), /원하는 주제/)
})
