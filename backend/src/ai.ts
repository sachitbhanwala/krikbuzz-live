import type { Delivery, State, Card } from './cricket.js'
import { rate, overs } from './cricket.js'
import { generate } from './provider.js'
import { line, recap } from './broadcast.js'
import { z } from 'zod'

export async function abusive(text: string) {
  const normalized = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
  // Treat an exclamation mark inside a word as a possible i, but preserve
  // punctuation at the end so it doesn't erase the word boundary.
  const clean = normalized.replace(
    /[@4301$]|!(?=[a-z01])/g,
    (c) => ({ '@': 'a', 4: 'a', 3: 'e', 0: 'o', 1: 'i', $: 's', '!': 'i' })[c] ?? c,
  )
  const bad =
    /\b(f+u+c+k+\w*|sh[i1]t\w*|bitch\w*|assholes?|bastards?|idiots?|morons?|losers?|stupid|dumbass|scum|retard\w*|cunt\w*|dickhead\w*|nigg(?:er|a)s?|chutiya\w*|madarchod\w*|bhenchod\w*|gandu\w*|kys|kill (?:you|yourself|him|her|them)|go die|i hate you|you (?:suck|are trash|are useless))\b/i
  if (
    bad.test(text) ||
    bad.test(normalized) ||
    bad.test(clean) ||
    /f[\W_]*u[\W_]*c[\W_]*k|m[o0]therf[u*]ck/i.test(clean)
  )
    return true
  const output = z
    .object({ abusive: z.boolean() })
    .safeParse(
      await generate(
        'Classify fan chat for targeted abuse, hate, threats, harassment and profanity in any language including Hinglish. Return {"abusive":true} to block, false for normal sports discussion.',
        { message: text },
        1500,
      ),
    )
  return output.success && output.data.abusive
}

const refusal = 'I can’t answer that from the recorded match data.'
const top = (c: Card) =>
  c.bat.filter((p, i) => p.balls || i === c.striker || i === c.partner).sort((a, b) => b.runs - a.runs)
export function facts(state: State, last: Delivery | undefined, lastOver: number | null) {
  const c = state.current,
    bat = c.bat[c.striker]
  const cards = state.first ? [state.first, c] : [c]
  const leaders = cards.flatMap(top).sort((a, b) => b.runs - a.runs)
  const best = cards.flatMap((v) => v.bowl).sort((a, b) => b.wickets - a.wickets)
  const scorers = leaders.filter((v) => v.runs === leaders[0].runs)
  const bowlers = best.filter((v) => v.wickets === best[0].wickets)
  const tied = (players: { name: string }[]) => players.map((p) => p.name).join(' and ')
  return {
    top: leaders[0].runs
      ? tied(scorers) +
        (scorers.length > 1 ? ' share' : ' has') +
        ' the top score of ' +
        leaders[0].runs +
        ' runs.'
      : 'No batter has scored yet.',
    extras: c.team + ' have ' + c.extras + ' extras this innings.',
    bowling: !c.finished ? c.bowl[c.bowler].name + ' is bowling for ' + c.fielding + '.' : null,
    overs: c.team + ' have faced ' + overs(c.legalBalls) + ' overs (' + c.legalBalls + ' legal balls).',
    // Match surnames against the entire batting lineup, including players
    // yet to bat. Only players who have come to the crease have an answer.
    players: cards
      .flatMap((card) => card.bat)
      .map((p) => ({
        name: p.name.toLowerCase(),
        text: leaders.includes(p)
          ? p.name +
            ' has scored ' +
            p.runs +
            (p.runs === 1 ? ' run' : ' runs') +
            ' from ' +
            p.balls +
            (p.balls === 1 ? ' ball.' : ' balls.')
          : null,
      })),
    batter: c.finished ? null : bat.name + ' is on ' + bat.runs + ' from ' + bat.balls + ' balls.',
    bowler: best[0].wickets
      ? tied(bowlers) +
        (bowlers.length > 1 ? ' share' : ' has') +
        ' the most wickets with ' +
        best[0].wickets +
        '.'
      : 'No bowler has taken a wicket yet.',
    rate: c.legalBalls
      ? c.team + ' are scoring at ' + rate(c.score, c.legalBalls).toFixed(2) + ' runs per over.'
      : null,
    wickets:
      c.team + ' have lost ' + c.wickets + ' wicket' + (c.wickets === 1 ? '' : 's') + ' this innings.',
    over: lastOver === null ? null : 'The last completed over went for ' + lastOver + ' runs.',
    delivery: last ? line(last) : null,
    score: c.team + ' are ' + c.score + '/' + c.wickets + ' after ' + overs(c.legalBalls) + ' overs.',
    target: state.first ? c.team + '’s target is ' + (state.first.score + 1) + '.' : null,
    need:
      state.first && !c.finished
        ? c.team +
          ' need ' +
          (state.first.score + 1 - c.score) +
          ' runs from ' +
          (120 - c.legalBalls) +
          ' balls.'
        : null,
    partnership: !c.finished
      ? 'The current pair have added ' + c.partnership + ' from ' + c.pairBalls + ' legal balls.'
      : null,
    sixes: 'The match has seen ' + leaders.reduce((n, p) => n + p.sixes, 0) + ' sixes.',
    fours: 'The match has seen ' + leaders.reduce((n, p) => n + p.fours, 0) + ' fours.',
  }
}
export type Facts = ReturnType<typeof facts>
const rules: [Exclude<keyof Facts, 'players'>, RegExp][] = [
  ['extras', /^(?:how many )?extras(?: so far)?$/],
  [
    'overs',
    /^(?:how many )?(?:legal )?(?:balls|overs)(?: (?:have been )?(?:bowled|completed|played))?$/,
  ],
  ['bowling', /^(?:who is (?:currently )?bowling|current bowler|who is the (?:current )?bowler)$/],
  [
    'top',
    /^(?:who (?:is |s )?(?:the )?(?:top|leading|highest|best) (?:run )?(?:scorer|getter|batter)|who (?:has )?(?:scored|made|got|has) (?:the )?(?:most|highest) (?:runs|score)|(?:top|highest|leading) (?:run )?scorer)(?: so far)?$/,
  ],
  [
    'batter',
    /^(?:how many runs (?:has |did )(?:the )?(?:current )?(?:batter|batsman|striker) (?:score|scored|made)|who is (?:on strike|batting)|(?:current )?(?:striker|batter)(?: s)?(?: runs| score)?)$/,
  ],
  [
    'bowler',
    /^(?:(?:which bowler|who) (?:has |has taken |took |got )(?:the )?most wickets|(?:top|leading) wicket taker|best bowler)$/,
  ],
  ['rate', /^(?:current )?(?:run rate|crr)$/],
  ['wickets', /^(?:how many )?wickets(?: (?:have )?(?:fallen|lost|down))?(?: so far)?$/],
  [
    'over',
    /^(?:what happened in the last over|(?:how many )?(?:runs )?(?:(?:were )?scored )?(?:in |off |from )?(?:the )?(?:previous|last) (?:completed )?over(?: runs)?)$/,
  ],
  ['delivery', /^(?:what happened (?:on |in )?)?(?:the )?(?:last|previous) (?:ball|delivery)$/],
  ['score', /^(?:(?:current|live|match|team) )?score(?: right now)?$/],
  ['target', /^(?:chase )?target$/],
  ['need', /^(?:how many )?runs (?:are )?(?:needed|required|to win)(?: to win)?$/],
  ['partnership', /^(?:current )?partnership$/],
  ['sixes', /^(?:how many )?(?:sixes|6s)(?: so far)?$/],
  ['fours', /^(?:how many )?(?:fours|4s)(?: so far)?$/],
]
export async function answer(question: string, stats: Facts) {
  const q = question
    .toLowerCase()
    .replace(/['’]s\b/g, ' is')
    .replace(/[?.,!]+$/, '')
    .replace(/[-\s]+/g, ' ')
    .trim()
    .replace(/^(?:please )?(?:tell me |show me )?(?:what is |whats )?(?:the )?/, '')
    .replace(/ (?:in |of |for )(?:this |the )?match( so far)?$/, '')
  const key = rules.find(([, pattern]) => pattern.test(q))?.[0]
  const named = q.match(
    /^(?:how many runs (?:has|did) |how much (?:has|did) )([a-z ]+?) (?:score|scored|make|made)$/,
  )
  const players = named
    ? stats.players.filter((p) => p.name === named[1] || p.name.split(' ').at(-1) === named[1])
    : []
  const fact = key ? stats[key] : players.length === 1 ? players[0].text : null
  if (!fact) return refusal
  const variants = [
    fact,
    'From the scorecard — ' + fact,
    'So far, ' + fact[0].toLowerCase() + fact.slice(1),
  ]
  if (!/^(The |No )/.test(fact)) variants.pop()
  const result = z
    .object({ answer: z.string() })
    .safeParse(
      await generate(
        'Answer this supported match question. Select the clearest exact supported sentence. Return {"answer":string} verbatim from choices.',
        { question, choices: variants },
      ),
    )
  return result.success && variants.includes(result.data.answer) ? result.data.answer : fact
}
export async function highlights(c: Card) {
  const leader = top(c)[0],
    bowler = [...c.bowl].sort((a, b) => b.wickets - a.wickets)[0]
  const options = [
    c.team + ' closed on ' + c.score + '/' + c.wickets + ' in ' + overs(c.legalBalls) + ' overs.',
    leader.name + ' scored ' + leader.runs + ' from ' + leader.balls + ' balls.',
    bowler.name + ' took ' + bowler.wickets + ' for ' + bowler.runs + '.',
    c.extras + ' runs came from extras.',
    top(c).reduce((n, p) => n + p.sixes, 0) + ' sixes in the innings.',
  ]
  return recap(c, options)
}
