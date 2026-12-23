import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import type { Card, Delivery } from './cricket.js'
import { broadcastTimeout, day, enabled, quota, requestModel } from './provider.js'
import { report } from './config.js'

// Each outcome has its own vocabulary. The model can pair openings with
// compatible endings, but never supplies a name, score or raw display text.
const endings = {
  '0': ['No run.', 'Dot ball. Nothing added.', 'Keeps the score unchanged.'],
  '1': ['A single to rotate the strike.', 'They take one.', 'One run off the bat.'],
  '2': ['They come back for two.', 'Two runs off the bat.', 'A couple added to the total.'],
  '3': ['Back for a third run.', 'They run three.', 'Three runs off the bat.'],
  '4': ['Four! Away to the boundary.', 'That finds the rope for four!', 'Four runs off the bat.'],
  '6': ['Six! Over the rope.', 'That clears the boundary for six!', 'Six runs off the bat.'],
  W: [
    'Bowled! The stumps are down.',
    'Wicket! Clean bowled.',
    'Through the defence and into the stumps!',
  ],
  Wd: [
    'Wide. One extra and another delivery to come.',
    'Wide ball, one added to the total.',
    'Called wide. One extra.',
  ],
  Nb: ['No-ball. One extra.', 'No-ball, one added to the score.', 'A no-ball brings a free hit.'],
  B: ['They take a bye.', 'One bye, the batters cross.', 'A single bye added to the total.'],
  Lb: ['A leg bye adds one.', 'They cross for a leg bye.', 'One leg bye to the total.'],
}
const openings = ['{bowler} to {batter} — ', '{batter} faces {bowler}. ', '{bowler} bowls to {batter}. ']
const outcomes = Object.keys(endings)
function outcome(b: Delivery) {
  return (b.wicket ? 'W' : (b.extraType ?? String(b.runs))) as keyof typeof endings
}
export function line(b: Delivery) {
  const phrases = endings[outcome(b)]
  return b.bowler + ' to ' + b.batter + ' — ' + phrases[(b.over + b.ball) % phrases.length]
}
// Let the model compose the call from facts in this delivery. Never render
// arbitrary model text or a statistic that did not come from the scorer.
let nextAttempt = 0
export async function deliveryCall(ball: Delivery) {
  if (!enabled || Date.now() < nextAttempt) return null
  const claim = await quota.claim(false, true)
  if (!claim.allowed) {
    nextAttempt = Math.max(Date.now() + 60000, claim.retryAt)
    return null
  }
  const endingsForBall = endings[outcome(ball)]
  const starts = openings.map((s) => s.replace('{bowler}', ball.bowler).replace('{batter}', ball.batter))
  const suffixes = ['', ` Score: ${ball.score}/${ball.wickets}.`]
  const result = await requestModel(
    'Write one cricket radio line for this delivery only. Concatenate exactly one supplied start, one ending and one optional suffix verbatim. Return {"commentary":"the line"}.',
    { ball, starts, endings: endingsForBall, suffixes },
    4000,
  )
  const output = z.object({ commentary: z.string() }).safeParse(result)
  if (!output.success) return null
  const text = output.data.commentary
  return starts.some((start) =>
    endingsForBall.some((end) => suffixes.some((suffix) => text === start + end + suffix)),
  )
    ? text
    : null
}
const choices = (n: number, max: number) =>
  z
    .array(z.number().int().min(0).max(max))
    .length(n)
    .refine((ids) => new Set(ids).size === n)
const schema = z
  .object({
    calls: z
      .record(z.string(), choices(3, 8))
      .refine(
        (calls) =>
          Object.keys(calls).length === outcomes.length &&
          outcomes.every((key) => Object.hasOwn(calls, key)),
      ),
    batting: choices(2, 3),
    bowling: choices(2, 3),
  })
  .strict()
type Book = z.infer<typeof schema>

const task =
  'Compose three varied cricket radio calls for EACH of the eleven outcomes. Return a JSON object with keys calls, batting, bowling. For calls use every key from endings exactly once. Each value is an array of three distinct integer IDs from 0 through 8. ID = 3 * opening index + ending index, zero-based within that outcome. Example for one key: "Wd":[1,3,8]. For batting and bowling choose two distinct recap indices (0 through 3) to accompany the final score for a batting-led or bowling-led innings respectively.'
const vocabulary = { openings, endings, recap: ['top scorer', 'leading bowler', 'extras', 'sixes'] }

export class Broadcast {
  private book?: Book
  private nextCheck = 0
  private pending?: Promise<void>

  // Shared across fixtures. PostgreSQL elects one refresher across replicas.
  async ready() {
    if (!enabled) return
    if (this.pending) return this.pending
    if (Date.now() < this.nextCheck) return
    this.pending = this.refresh()
      .catch(report)
      .finally(() => {
        this.pending = undefined
      })
    return this.pending
  }

  private async refresh() {
    this.nextCheck = Date.now() + 60000
    const claim = await quota.claim(true)
    let cached: Pick<typeof claim, 'book' | 'bookAt'> = claim
    if (!claim.allowed && !claim.book && claim.refreshing) {
      // Another replica is making the first call. Catch its result for our
      // pending deliveries without holding a lock or delaying the score.
      for (const delay of [250, 1000, 2000, 5000]) {
        await wait(delay)
        cached = await quota.read()
        if (cached.book) break
      }
    }
    const saved = schema.safeParse(cached.book)
    if (saved.success) {
      this.book = saved.data
      if (cached.bookAt && cached.bookAt.getTime() + day > Date.now()) {
        this.nextCheck = cached.bookAt.getTime() + day
        return
      }
    }
    if (!claim.allowed) {
      this.nextCheck = claim.retryAt
      return
    }
    const result = schema.safeParse(await requestModel(task, vocabulary, broadcastTimeout, true))
    if (!result.success) return
    await quota.save(result.data)
    this.book = result.data
    this.nextCheck = Date.now() + day
  }

  render(b: Delivery): string | null {
    if (!this.book) return null
    const key = outcome(b)
    const variants = this.book.calls[key]
    const id = variants[(b.round + b.innings + b.over + b.ball) % variants.length]
    const opening = openings[Math.floor(id / 3)]
      .replace('{bowler}', b.bowler)
      .replace('{batter}', b.batter)
    return opening + endings[key][id % 3]
  }

  recap(c: Card, options: string[]) {
    if (!this.book) return options.slice(0, 3)
    const picks = c.wickets >= 6 ? this.book.bowling : this.book.batting
    return [options[0], ...picks.map((i) => options[i + 1])]
  }
}
export const broadcast = new Broadcast()
export const recap = (c: Card, options: string[]) => broadcast.recap(c, options)
