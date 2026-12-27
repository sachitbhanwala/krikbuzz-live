import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fixtures,
  initial,
  deliver,
  windowFor,
  points,
  overs,
  rate,
  type Outcome,
} from '../src/cricket.js'
const play = (...sequence: Outcome[]) =>
  sequence.reduce((state, o) => deliver(state, o).state, initial())
test('every fixture targets the original 2.25-second interval', () => {
  for (const fixture of fixtures) assert.equal(fixture.interval, 2250, fixture.name)
})
test('only India vs Australia is active and the squads survive round rollover', () => {
  assert.deepEqual(
    fixtures.map((f) => f.id),
    ['demo'],
  )
  assert.deepEqual(
    fixtures[0].sides.map((s) => s.name),
    ['India', 'Australia'],
  )
  for (const f of fixtures) {
    let state = initial(1, f)
    for (const side of f.sides) {
      assert.equal(new Set(side.players).size, 11)
      assert.equal(new Set(side.rotation.map((i) => side.players[i])).size, 5)
    }
    for (let i = 0; i < 10; i++) state = deliver(state, 'W').state
    const chase = deliver(state, 1).state
    assert.equal(chase.current.team, f.sides[1].name)
    assert.equal(chase.result, f.sides[1].name + ' win by 10 wickets')
    const next = deliver(chase, 4)
    assert.equal(next.state.fixtureId, f.id)
    assert.equal(next.delivery.batter, f.sides[0].players[0])
    assert.equal(next.delivery.bowler, f.sides[1].players[f.sides[1].rotation[0]])
  }
})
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
