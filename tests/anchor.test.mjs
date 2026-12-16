// 대상(캐릭터 등)에 붙는 효과 자막: 쇼츠 화면에 안 보이는 대상이면 엉뚱한 자리에 붙지 않는다
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildAss, srcVisible, panelRect} from '../engine/subs.mjs'

const split = {start: 100, end: 130, title: '', show_title: false, layout: 'split', split_ratio: 0.4,
  cam: {x: 0.7, y: 0.6, w: 0.3, h: 0.4}, segments: []}
const withCap = (cap, extra = {}) => ({...split, ...extra, edit: {on: true, opts: {}, captions: [{start: 101, end: 103, text: '체력 1칸', style: 'label', ...cap}]}})
const capPos = ass => {
  const l = ass.split('\r\n').find(l => l.startsWith('Dialogue:') && l.includes('체력 1칸'))
  const m = /\\an(\d)\\pos\((\d+),(\d+)\)/.exec(l)
  return {an: +m[1], x: +m[2], y: +m[3]}
}

test('위아래 분할: 게임 화면 양옆은 잘려서 안 보인다', () => {
  // 게임 영역은 1080x1152 (가로가 좁다) → 원본 가운데 절반쯤만 보인다
  assert.equal(srcVisible(split, 0.08, 0.5), null)
  assert.equal(srcVisible(split, 0.95, 0.3), null)
  const v = srcVisible(split, 0.5, 0.5)
  assert.ok(v)
  const [gy0, gh] = panelRect(split, 'game')
  assert.equal(v.y0, gy0); assert.equal(v.h, gh)
  assert.ok(Math.abs(v.x - 540) < 2)
  // 캠 안의 점은 캠 화면으로
  const c = srcVisible(split, 0.85, 0.8)
  assert.ok(c); assert.equal(c.y0, panelRect(split, 'cam')[0])
})

test('안 보이는 캐릭터에 붙은 자막은 게임 화면 안의 기본 위치로', () => {
  const p = capPos(buildAss(withCap({x: 0.08, y: 0.5, pos: 'top'})))
  const [gy0, gh] = panelRect(split, 'game')
  assert.equal(p.an, 5)
  assert.equal(p.x, 540)
  assert.ok(p.y > gy0 && p.y < gy0 + gh, `게임 화면 안이어야: ${p.y}`)
})

test('보이는 캐릭터에 붙은 자막은 그 캐릭터 위, 게임 화면 밖(캠 쪽)으로 안 나간다', () => {
  const [gy0, gh] = panelRect(split, 'game')
  const p = capPos(buildAss(withCap({x: 0.5, y: 0.02})))
  assert.equal(p.an, 2)
  assert.ok(p.y > gy0 + 60 && p.y <= gy0 + gh, `글자가 게임 화면 안에 있어야: ${p.y}`)
  const q = capPos(buildAss(withCap({x: 0.55, y: 0.6})))
  assert.equal(q.an, 2)
  assert.ok(Math.abs(q.x - Math.round(srcVisible(split, 0.55, 0.6).x)) <= 1) // 대상 바로 위 (가운데보다 오른쪽)
  assert.ok(q.x > 600)
  assert.ok(q.y > gy0 && q.y < gy0 + gh)
})

test('세로로 자른 화면에서도 잘려 나간 대상에는 붙지 않는다', () => {
  const crop = {...split, layout: 'crop', crop_x: 0.5, cam: null}
  assert.equal(srcVisible(crop, 0.05, 0.5), null)
  assert.ok(srcVisible(crop, 0.5, 0.5))
  const p = capPos(buildAss(withCap({x: 0.05, y: 0.5}, {layout: 'crop', crop_x: 0.5, cam: null})))
  assert.equal(p.an, 5)
  // 꽉 채움(fit)은 원본이 다 보인다
  assert.ok(srcVisible({...crop, layout: 'fit'}, 0.02, 0.98))
})

test('캠 바로 위(스트리머 머리 위)에 붙인 자막은 게임 쪽이 아니라 캠 화면에', () => {
  const clip = {...split, cam: {x: 0.79, y: 0.58, w: 0.21, h: 0.42}, game: {x: 0, y: 0, w: 0.81, h: 1}}
  const [cy0, ch] = panelRect(clip, 'cam')
  const p = capPos(buildAss({...clip, edit: {on: true, opts: {}, captions: [{start: 101, end: 103, text: '체력 1칸', style: 'note', x: 0.89, y: 0.54, pos: 'top'}]}}))
  assert.ok(p.y > cy0 && p.y <= cy0 + ch, `캠 화면 안이어야: ${p.y}`)
})
