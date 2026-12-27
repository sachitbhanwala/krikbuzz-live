import type { Delivery, State, Card } from './cricket.js'
import { rate, overs } from './cricket.js'
import { generate } from './provider.js'
import { line, recap } from './broadcast.js'
import { z } from 'zod'
import {
  classify,
  languageOf,
  localIntent,
  normalize,
  playerName,
  type Language,
  type Intent,
} from './questions.js'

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
  // Keep direct threats and targeted insults blocked during provider outages.
  // Retain the subject so cricket remarks like “that miss will hurt you” stay eligible.
  const words = clean
    .replace(/\b(i|we)[’']ll\b/g, '$1 will')
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{M}]+/gu, ' ')
    .trim()
  if (
    /\b(?:i will|im going to|we will) (?:hurt|harm) (?:you|him|her|them)\b/.test(words) ||
    /\byou (?:should|deserve to) die\b/.test(words) ||
    /\b(?:you|you are|youre) (?:a )?(?:pathetic |useless )?(?:clown|fool)\b/.test(words) ||
    /\b(?:you are|youre) (?:a piece of )?(?:trash|garbage|worthless|pathetic)\b/.test(words) ||
    /(?:^| )(?:तू|तुम|आप) (?:एक )?बेवकूफ\u093c?(?: |$)/u.test(words)
  )
    return true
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
  const sixes = leaders.reduce((n, p) => n + p.sixes, 0)
  const fours = leaders.reduce((n, p) => n + p.fours, 0)
  function localized(key: Intent) {
    const lead = scorers.map((p) => p.name).join(' और ')
    const bestNames = bowlers.map((b) => b.name).join(' और ')
    const rr = rate(c.score, c.legalBalls).toFixed(2)
    const target = state.first ? state.first.score + 1 : null
    const runs = target === null ? null : target - c.score
    const remaining = 120 - c.legalBalls
    switch (key) {
      case 'score':
        return `${c.team} का स्कोर ${overs(c.legalBalls)} ओवर में ${c.score}/${c.wickets} है।`
      case 'top':
        if (!leaders[0].runs) return 'अभी किसी बल्लेबाज़ ने रन नहीं बनाया है।'
        return `सबसे ज़्यादा रन ${lead} ने बनाए हैं (${leaders[0].runs})।`
      case 'batter':
        return `${bat.name} स्ट्राइक पर हैं। ${bat.balls} गेंदों में ${bat.runs} रन।`
      case 'bowling':
        return `${c.bowl[c.bowler].name} गेंदबाज़ी कर रहे हैं।`
      case 'bowler':
        if (!best[0].wickets) return 'अभी किसी गेंदबाज़ ने विकेट नहीं लिया है।'
        return `सबसे ज़्यादा विकेट ${bestNames} ने लिए हैं (${best[0].wickets})।`
      case 'rate':
        return `मौजूदा रन रेट ${rr} रन प्रति ओवर है।`
      case 'wickets':
        return `इस पारी में ${c.team} ने ${c.wickets} विकेट खोए हैं।`
      case 'target':
        return `${c.team} को जीतने के लिए ${target} रन का लक्ष्य मिला है।`
      case 'need':
        return `जीतने के लिए ${remaining} गेंदों में ${runs} रन चाहिए।`
      case 'over':
        return `पिछले ओवर में ${lastOver} रन बने।`
      case 'overs':
        return `${overs(c.legalBalls)} ओवर (${c.legalBalls} वैध गेंदें) हो चुके हैं।`
      case 'extras':
        return `इस पारी में ${c.extras} अतिरिक्त रन मिले।`
      case 'partnership':
        return `मौजूदा साझेदारी ${c.pairBalls} गेंदों में ${c.partnership} रन की है।`
      case 'sixes':
        if (sixes === 1) return 'मैच में 1 छक्का लगा है।'
        return `मैच में ${sixes} छक्के लगे हैं।`
      case 'fours':
        if (fours === 1) return 'मैच में 1 चौका लगा है।'
        return `मैच में ${fours} चौके लगे हैं।`
      case 'delivery': {
        if (!last) return null
        const label = last.wicket ? 'विकेट' : last.extraType ? 'अतिरिक्त रन' : 'रन'
        return `पिछली गेंद पर ${last.wicket ? label : last.totalRuns + ' ' + label}।`
      }
    }
  }
  return {
    localized,
    teams: cards.map(({ team, score, wickets, legalBalls }) => ({
      name: team.toLowerCase(),
      en: team + ' scored ' + score + '/' + wickets + ' in ' + overs(legalBalls) + ' overs.',
      hi: team + ' का स्कोर ' + overs(legalBalls) + ' ओवर में ' + score + '/' + wickets + ' है।',
    })),
    matchTotals: {
      wickets: c.wickets + (state.first?.wickets ?? 0),
      extras: c.extras + (state.first?.extras ?? 0),
    },
    top: leaders[0].runs
      ? tied(scorers) +
        (scorers.length > 1 ? ' share' : ' has') +
        ' the top score of ' +
        leaders[0].runs +
        (leaders[0].runs === 1 ? ' run.' : ' runs.')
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
        label: p.name,
        localized: () => `${p.name} ने ${p.balls} गेंदों में ${p.runs} रन बनाए हैं।`,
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
    sixes: 'The match has seen ' + sixes + ' sixes.',
    fours: 'The match has seen ' + fours + ' fours.',
  }
}
export type Facts = ReturnType<typeof facts>
export async function answer(question: string, stats: Facts, language: Language = languageOf(question)) {
  const hi = language === 'hi'
  const decline = hi ? 'मैच के रिकॉर्ड से इसका जवाब नहीं मिल सकता।' : refusal
  const clarify = hi
    ? 'आप टीम का स्कोर, किसी बल्लेबाज़ के रन या जीत के लिए बाकी रन पूछ रहे हैं?'
    : 'Do you mean the team score, a batter’s runs or runs needed to win?'
  const q = normalize(question)
  if (/^(?:how many runs|runs?|kitne runs?|kitna|kitne|how many)$/.test(q)) return clarify
  const key = localIntent(q)
  // Normalization strips match qualifiers for intent matching. Keep the requested scope.
  if (
    (key === 'wickets' || key === 'extras') &&
    /\b(?:in|of|for) (?:this |the )?match\b|\bis match mein\b|इस मैच में/iu.test(question)
  ) {
    const count = stats.matchTotals[key]
    if (hi) return 'मैच में ' + count + (key === 'wickets' ? ' विकेट गिरे हैं।' : ' अतिरिक्त रन मिले हैं।')
    const noun = key === 'wickets' ? 'wicket' : 'extra'
    return 'The match has seen ' + count + ' ' + noun + (count === 1 ? '.' : 's.')
  }
  const name = key ? undefined : playerName(q)
  if (name) {
    if (q === name + ' is score' || q === name + ' score' || q === 'score of ' + name) {
      const team = stats.teams.find((t) => t.name === name)
      if (team) return team[language]
    }
    const players = stats.players.filter(
      (p) => p.name === name || p.name.split(' ').at(-1) === name || p.name.split(' ')[0] === name,
    )
    if (players.length > 1) {
      const names = players.map((p) => p.label).join(' / ')
      return hi
        ? `किस बल्लेबाज़ की बात कर रहे हैं? ${names}`
        : `I can’t answer without a full name. Which batter do you mean? ${names}`
    }
    if (!players[0]?.text) return decline
    return hi ? players[0].localized() : players[0].text
  }
  // Resolve only the intent with Gemini. Never send scorecard numbers or accept generated prose.
  const intent = key ?? (await classify(question, q))
  if (intent === 'clarify')
    return hi ? 'कृपया बताइए कि आप मैच का कौन सा आँकड़ा जानना चाहते हैं?' : 'Which match statistic do you mean?'
  if (!intent) return decline
  const fact = stats[intent]
  if (!fact) {
    if (intent === 'over')
      return hi ? 'अभी एक भी ओवर पूरा नहीं हुआ है।' : refusal + ' No over has been completed yet.'
    if ((intent === 'need' || intent === 'target') && !stats.target)
      return hi
        ? 'पहली पारी खत्म होने पर लक्ष्य तय होगा।'
        : 'The target will be set at the end of the first innings.'
    return decline
  }
  return hi ? (stats.localized(intent) ?? decline) : fact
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
