export const teams = ['India', 'Australia']
const squads = [
  [
    'Rohit Sharma',
    'Shubman Gill',
    'Virat Kohli',
    'Suryakumar Yadav',
    'Rishabh Pant',
    'Hardik Pandya',
    'Ravindra Jadeja',
    'Axar Patel',
    'Kuldeep Yadav',
    'Jasprit Bumrah',
    'Arshdeep Singh',
  ],
  [
    'Travis Head',
    'David Warner',
    'Mitchell Marsh',
    'Glenn Maxwell',
    'Steve Smith',
    'Josh Inglis',
    'Marcus Stoinis',
    'Pat Cummins',
    'Mitchell Starc',
    'Adam Zampa',
    'Josh Hazlewood',
  ],
]
const rotations = [
  [9, 10, 5, 8, 6],
  [8, 10, 7, 9, 6],
]
export type Outcome = 0 | 1 | 2 | 3 | 4 | 6 | 'W' | 'Wd' | 'Nb' | 'B' | 'Lb'
export const buckets = ['0-5', '6-10', '11+'] as const
export function points(bucket: string, total: number) {
  const correct = total <= 5 ? 0 : total <= 10 ? 1 : 2
  return [10, 3, 0][Math.abs(buckets.indexOf(bucket as (typeof buckets)[number]) - correct)]
}
export function pick(freeHit = false, random = Math.random): Outcome {
  const n = random() * 100
  if (n < 2) return 'Wd'
  if (n < 3) return 'Nb'
  if (n < 4) return 'B'
  if (n < 6) return 'Lb'
  if (n < 11 && !freeHit) return 'W'
  if (n < 37) return 0
  if (n < 72) return 1
  if (n < 81) return 2
  if (n < 82) return 3
  return n < 94 ? 4 : 6
}
export function overs(balls: number) {
  return Math.floor(balls / 6) + '.' + (balls % 6)
}
export function rate(runs: number, balls: number) {
  return balls ? Number(((runs * 6) / balls).toFixed(2)) : 0
}

function newCard(team: number) {
  const fielding = 1 - team
  return {
    team: teams[team],
    fielding: teams[fielding],
    score: 0,
    wickets: 0,
    legalBalls: 0,
    extras: 0,
    partnership: 0,
    pairBalls: 0,
    striker: 0,
    partner: 1,
    bowler: 0,
    overRuns: 0,
    overCost: 0,
    started: false,
    freeHit: false,
    finished: false,
    bat: squads[team].map((name) => ({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: '' })),
    bowl: rotations[fielding].map((i) => ({
      name: squads[fielding][i],
      runs: 0,
      balls: 0,
      wickets: 0,
      maidens: 0,
    })),
  }
}
export type Card = ReturnType<typeof newCard>
export function initial(round = 1) {
  return { round, innings: 1, current: newCard(0), first: null as Card | null, result: '' }
}
export type State = ReturnType<typeof initial>
function advance(state: State) {
  if (!state.current.finished) return state
  if (state.first) return initial(state.round + 1)
  return { ...state, innings: 2, first: state.current, current: newCard(1) }
}
// First delivery (even a wide) closes that over. During over 20 open the next innings.
export function windowFor(state: State) {
  const { current: c, innings, round } = advance(state)
  const over = Math.floor(c.legalBalls / 6) + 1 + Number(c.started)
  if (over <= 20) return { round, innings, over }
  return { round: round + Number(innings === 2), innings: innings === 1 ? 2 : 1, over: 1 }
}
export function deliver(previous: State, forced?: Outcome) {
  const state = structuredClone(advance(previous)),
    c = state.current
  const kind = forced ?? pick(c.freeHit)
  const over = Math.floor(c.legalBalls / 6) + 1,
    ball = (c.legalBalls % 6) + 1
  const bat = c.bat[c.striker],
    bowl = c.bowl[c.bowler]
  const wicket = kind === 'W',
    legal = kind !== 'Wd' && kind !== 'Nb'
  if (c.freeHit && wicket) throw Error('Cannot be bowled on a free hit')
  const runs = typeof kind === 'number' ? kind : 0
  const extraType = typeof kind === 'string' && kind !== 'W' ? kind : null
  const extras = extraType ? 1 : 0,
    totalRuns = runs + extras
  const cost = runs + Number(!legal)
  c.started = true
  c.freeHit = kind === 'Nb' || (!legal && c.freeHit)
  c.extras += extras
  c.score += totalRuns
  c.overRuns += totalRuns
  c.overCost += cost
  c.legalBalls += Number(legal)
  c.partnership += totalRuns
  c.pairBalls += Number(legal)
  bat.runs += runs
  bat.balls += Number(kind !== 'Wd')
  bat.fours += Number(runs === 4)
  bat.sixes += Number(runs === 6)
  bowl.balls += Number(legal)
  bowl.runs += cost
  const swap = () => {
    ;[c.striker, c.partner] = [c.partner, c.striker]
  }
  if (wicket) {
    bat.out = bowl.name
    c.wickets++
    bowl.wickets++
    c.partnership = c.pairBalls = 0
    if (c.wickets < 10) c.striker = c.wickets + 1
  } else if ((runs + Number(kind === 'Lb' || kind === 'B')) % 2 === 1) swap()
  const complete = legal && ball === 6
  const overTotal = c.overRuns
  c.finished = Boolean(
    c.wickets === 10 || c.legalBalls === 120 || (state.first && c.score > state.first.score),
  )
  if (complete) {
    if (!c.overCost) bowl.maidens++
    c.overRuns = c.overCost = 0
    c.started = false
    if (!c.finished) {
      swap()
      c.bowler = over % 5
    }
  }
  if (c.finished && state.first) {
    const diff = state.first.score - c.score
    state.result =
      diff === 0
        ? 'Match tied'
        : diff > 0
          ? 'India win by ' + diff + ' run' + (diff === 1 ? '' : 's')
          : 'Australia win by ' + (10 - c.wickets) + ' wicket' + (c.wickets === 9 ? '' : 's')
  }
  const delivery = {
    round: state.round,
    innings: state.innings,
    over,
    ball,
    batter: bat.name,
    bowler: bowl.name,
    runs,
    extras,
    extraType,
    totalRuns,
    wicket,
    legal,
    score: c.score,
    wickets: c.wickets,
    legalBalls: c.legalBalls,
    runRate: rate(c.score, c.legalBalls),
  }
  return { state, delivery, overTotal, settle: complete || c.finished }
}
export type Delivery = Omit<ReturnType<typeof deliver>['delivery'], 'runs' | 'extraType'> & {
  runs: number
  extraType: string | null
}
