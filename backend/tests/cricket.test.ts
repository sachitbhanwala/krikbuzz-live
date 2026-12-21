import test from 'node:test'
import assert from 'node:assert/strict'
import { initial, deliver, windowFor, points, overs, rate, type Outcome } from '../src/cricket.js'
const play = (...sequence: Outcome[]) =>
  sequence.reduce((state, o) => deliver(state, o).state, initial())
test('extras, strike, free hits and rate', () => {
  const s = play('Wd', 'Nb', 'Wd')
  assert.equal(s.current.legalBalls, 0)
  assert.equal(s.current.freeHit, true)
  assert.equal(windowFor(s).over, 2)
  assert.throws(() => deliver(s, 'W'))
  const c = play('Wd', 'Nb', 'B', 'Lb', 1).current
  assert.equal(c.score, 5)
  assert.equal(c.legalBalls, 3)
  assert.equal(c.bat[0].balls, 3)
  assert.equal(c.striker, 1)
  assert.equal(c.bowl[0].runs, 3)
  assert.equal(rate(c.score, c.legalBalls), 10)
  assert.equal(overs(c.legalBalls), '0.3')
})
test('sixth legal ball rotates strike and counts maidens excluding byes', () => {
  const s = play(0, 0, 0, 'Lb', 0, 0)
  assert.equal(s.current.striker, 0)
  assert.equal(s.current.bowl[0].maidens, 1)
  assert.equal(s.current.bowler, 1)
  assert.equal(windowFor(s).over, 2)
  assert.equal(deliver(s, 'Wd').delivery.ball, 1)
  assert.equal(windowFor(deliver(s, 'Wd').state).over, 3)
})
test('all out, chase and round rollover', () => {
  const first = play(...Array(10).fill('W'))
  assert.equal(first.current.wickets, 10)
  assert.equal(windowFor(first).innings, 2)
  const chase = deliver(first, 'Wd')
  assert.equal(chase.state.current.finished, true)
  assert.equal(chase.state.result, 'Australia win by 10 wickets')
  assert.equal(deliver(chase.state, 2).delivery.round, 2)
})
test('full T20, final over window and tied game', () => {
  const s = play(...Array(115).fill(0))
  assert.deepEqual(windowFor(s), { round: 1, innings: 2, over: 1 })
  const tie = play(...Array(240).fill(0))
  assert.equal(tie.result, 'Match tied')
  assert.equal(
    tie.current.bowl.every((b) => b.maidens === 4),
    true,
  )
})
test('bucket thresholds, adjacent and wrong', () => {
  assert.deepEqual(
    [0, 5, 6, 10, 11, 24].map((n) => points('0-5', n)),
    [10, 10, 3, 3, 0, 0],
  )
  assert.deepEqual(
    [5, 6, 10, 11].map((n) => points('11+', n)),
    [0, 3, 3, 10],
  )
})
