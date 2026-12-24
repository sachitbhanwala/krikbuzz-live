import { readFileSync } from 'node:fs'
import type { Delivery } from './cricket.js'

// Local conditional next-word network. Training is offline, see tools/train.py.
function read(name: string) {
  return JSON.parse(readFileSync(new URL('../data/' + name, import.meta.url), 'utf8'))
}
const model: { words: string[]; outcomes: string[]; inputs: number[][]; outputs: number[][] } =
  read('language.json')
const calls: { openings: string[]; endings: Record<string, string[]>; suffixes: string[] } =
  read('calls.json')
export const endings = calls.endings
export const openings = calls.openings.map((s) => s + ' ')
export function outcome(b: Delivery) {
  return b.wicket ? 'W' : (b.extraType ?? String(b.runs))
}
const ids = new Map(model.words.map((word, i) => [word, i]))
const end = ids.get('<end>')!
const start = ids.get('<start>')!

// Only allow continuations entailed by the current delivery. Neither model
// can supply a player name or a number, even on a malformed remote response.
const paths = model.outcomes.map((key) =>
  openings.flatMap((intro, i) =>
    endings[key].flatMap((finish, j) =>
      calls.suffixes.map((tail, k) => ({
        pair: i * 3 + j,
        closing: k === 3,
        words: [...(intro + finish + ' ' + tail).trim().split(' '), '<end>'].map((word) => {
          const id = ids.get(word)
          if (id === undefined) throw Error('Retrain commentary vocabulary: ' + word)
          return id
        }),
      })),
    ),
  ),
)
// Evaluate the network once at startup for each possible context. During
// scoring, decoding needs only bounded table lookups and weighted sampling.
const size = model.words.length
const probabilities = paths.map((options, key) => {
  const transitions = new Map<number, Set<number>>()
  for (const { words } of options) {
    let prev = start
    for (const word of words) {
      if (!transitions.has(prev)) transitions.set(prev, new Set())
      transitions.get(prev)!.add(word)
      prev = word
    }
  }
  return [false, true].map((closing) => {
    const weights = new Map<number, Map<number, number>>()
    for (const [prev, words] of transitions) {
      if (words.size < 2) continue
      const hidden = model.inputs[prev].map((x, i) =>
        Math.tanh(x + model.inputs[size + key][i] + (closing ? model.inputs.at(-1)![i] : 0)),
      )
      weights.set(
        prev,
        new Map(
          [...words].map((id) => [
            id,
            Math.exp(model.outputs[id].reduce((sum, v, i) => sum + v * hidden[i], 0)),
          ]),
        ),
      )
    }
    return weights
  })
})
export function compose(b: Delivery, pairs?: readonly number[]) {
  const key = model.outcomes.indexOf(outcome(b))
  const closing = b.legal && b.ball === 6
  const weightsByWord = probabilities[key][Number(closing)]
  let candidates = paths[key].filter(
    (p) => (closing || !p.closing) && (!pairs || pairs.includes(p.pair)),
  )
  if (!candidates.length) throw Error('No legal commentary for ' + outcome(b))
  // Deterministic sampling keeps the same delivery reproducible across workers.
  let seed = 17
  for (const c of [b.batter, b.bowler, b.round, b.innings, b.over, b.ball, b.score, b.wickets, key].join(
    '|',
  ))
    seed = Math.imul(seed ^ c.charCodeAt(0), 16777619)
  let prev = start
  const tokens: string[] = []
  for (let step = 0; prev !== end; step++) {
    const allowed = [...new Set(candidates.map((p) => p.words[step]))]
    let next = allowed[0]
    if (allowed.length > 1) {
      const scores = weightsByWord.get(prev)!
      const weights = allowed.map((id) => scores.get(id)!)
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      let draw = (seed / 4294967296) * weights.reduce((a, b) => a + b)
      next = allowed[weights.findIndex((w) => (draw -= w) < 0)]
      candidates = candidates.filter((p) => p.words[step] === next)
    }
    if (next !== end) tokens.push(model.words[next])
    prev = next
  }
  return tokens
    .join(' ')
    .replace('{bowler}', b.bowler)
    .replace('{batter}', b.batter)
    .replace('{score}', b.score + '/' + b.wickets)
    .replace('{over}', String(b.over))
}
