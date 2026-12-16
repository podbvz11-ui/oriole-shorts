// 자막끼리 겹치지 않게 자리 잡기
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {placeItems, textBox} from '../engine/subs.mjs'

const rect = it => {
  const h = it.an % 3
  const x0 = h === 1 ? it.x : h === 2 ? it.x - it.w / 2 : it.x - it.w
  const y0 = it.an <= 3 ? it.y - it.h : it.an <= 6 ? it.y - it.h / 2 : it.y
  return {x0, y0, x1: x0 + it.w, y1: y0 + it.h}
}
const overlap = (p, q) => {
  if (!(p.a < q.b - 0.02 && q.a < p.b - 0.02)) return false
  const r = rect(p), s = rect(q)
  return r.x0 < s.x1 && s.x0 < r.x1 && r.y0 < s.y1 && s.y0 < r.y1
}
const noOverlap = items => { for (const p of items) for (const q of items) if (p !== q) assert.ok(!overlap(p, q), `${p.name} / ${q.name}`) }

test('같은 시간·같은 자리의 자막은 비켜서 놓이고, 제목은 움직이지 않는다', () => {
  const items = [
    {name: 'title', a: 0, b: 30, an: 8, x: 540, y: 120, ...textBox('제목이 두 줄\n짜리 제목', 96, 12), prio: 0, fixed: true},
    {name: 'sub', a: 1, b: 3, an: 2, x: 540, y: 1540, ...textBox('말 자막입니다', 86, 11), prio: 1},
    {name: 'cap1', a: 1, b: 3, an: 5, x: 540, y: 1500, ...textBox('ㅋㅋㅋㅋ', 128, 15), prio: 4},
    {name: 'cap2', a: 2, b: 4, an: 5, x: 540, y: 1500, ...textBox('(정적)', 74, 18), prio: 4},
    {name: 'cap3', a: 0, b: 2, an: 5, x: 540, y: 200, ...textBox('위쪽 자막', 128, 15), prio: 4},
    {name: 'hook', a: 0, b: 2.4, an: 5, x: 540, y: 820, ...textBox('훅 문구', 110, 15), prio: 2},
    {name: 'cap4', a: 1, b: 2, an: 5, x: 540, y: 820, ...textBox('가운데', 128, 15), prio: 4},
  ]
  const out = placeItems(items, {top: 8, bottom: 1898})
  noOverlap(out)
  assert.equal(out.find(x => x.name === 'title').y, 120)
  assert.equal(out.find(x => x.name === 'sub').y, 1540) // 말 자막은 그 자리 그대로
  assert.equal(out.find(x => x.name === 'hook').y, 820)
  for (const it of out) { const r = rect(it); assert.ok(r.y0 >= 8 && r.y1 <= 1898, it.name) }
})

test('겹치지 않는 시간이면 같은 자리를 그대로 쓴다', () => {
  const out = placeItems([
    {name: 'a', a: 0, b: 2, an: 5, x: 540, y: 600, ...textBox('하나', 128), prio: 4},
    {name: 'b', a: 2, b: 4, an: 5, x: 540, y: 600, ...textBox('둘', 128), prio: 4},
  ], {top: 0, bottom: 1920})
  assert.deepEqual(out.map(x => x.y), [600, 600])
})

test('시청자 채팅은 여러 개가 함께 나오면 아래로 쌓인다', () => {
  const chat = n => ({name: 'chat' + n, a: n * 0.5, b: 4, an: 7, x: 56, y: 380, w: 700, h: 170, prio: 3, down: true})
  const out = placeItems([chat(0), chat(1), chat(2)], {top: 0, bottom: 1920})
  noOverlap(out)
  assert.ok(out[0].y === 380 && out[1].y > out[0].y && out[2].y > out[1].y)
})
