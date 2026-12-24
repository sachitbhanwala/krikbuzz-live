import { useState } from 'react'
import { MapPin, Radio, ChevronDown, ChartNoAxesColumn } from 'lucide-react'
import { overs, rate, type Card } from '../../backend/src/cricket'
import { useFixture, type Ball, type Centre } from '../lib/live'
import { Bat } from './ui'

export function Chip({ b }: { b?: Ball }) {
  if (!b) return <span className="chip vacant" aria-label="Yet to bowl" />
  const value = b.wicket ? 'W' : b.extraType || b.runs
  return (
    <span className={'chip ' + (b.extraType ? 'extra' : 'v' + value)} title={b.commentary}>
      {value === 0 ? '•' : value}
    </span>
  )
}
function Team({
  name,
  flag,
  card,
  active,
}: {
  name: string
  flag: string
  card?: Card
  active: boolean
}) {
  return (
    <div className={'team ' + (active ? 'activeTeam' : '')}>
      <img src={flag} width="72" height="52" alt="" />
      <div>
        <div className="teamname">
          {name}
          {active && <Bat size={18} />}
        </div>
        {card ? (
          <div className="teamScore">
            {card.score}
            <span>/</span>
            {card.wickets} <small>({overs(card.legalBalls)})</small>
          </div>
        ) : (
          <div className="waiting">Yet to bat</div>
        )}
      </div>
    </div>
  )
}
export function Hero({
  centre,
  status,
  showMatches,
}: {
  centre: Centre
  status: string
  showMatches: () => void
}) {
  const {
    sides: [home, away],
    venue,
  } = useFixture()
  const {
    match: { state: s },
    balls,
  } = centre
  const c = s.current,
    last = balls.at(-1)
  const over = balls.filter((b) => b.innings === s.innings && b.over === last?.over)
  const target = s.first ? s.first.score + 1 : 0
  const left = 120 - c.legalBalls
  const outcome =
    s.result ||
    (c.finished
      ? 'Innings break • ' + away.name + ' need ' + (c.score + 1) + ' to win'
      : target
        ? away.name + ' need ' + (target - c.score) + ' runs from ' + left + ' balls'
        : home.name + ' are batting first')
  return (
    <section id="scoreboard" tabIndex={-1} className="hero" aria-label="Live scoreboard">
      <div className="heroTop row justify-between">
        <div className="row">
          <span className={'live ' + (status === 'Live' ? '' : 'paused')}>
            <i />
            {status}
          </span>
          <span className="format">T20 International</span>
          <span className="metaDetail">•</span>
          <span className="metaDetail">Demo match</span>
        </div>
        <span className="row venue">
          <MapPin size={14} />
          {venue}
        </span>
        <button className="shortVenue" aria-haspopup="dialog" onClick={showMatches}>
          All matches <ChevronDown size={13} />
        </button>
      </div>
      <div className="teamLine">
        <Team {...home} card={s.first ?? c} active={s.innings === 1 && !c.finished} />
        <div className="versus">VS</div>
        <Team {...away} card={s.first ? c : undefined} active={s.innings === 2 && !c.finished} />
      </div>
      <div className="matchStatus">
        <span className="sr-only" aria-live="polite">
          {c.team} {c.score} for {c.wickets}, {overs(c.legalBalls)} overs.{' '}
        </span>
        {outcome}
      </div>
      <div className="heroFoot">
        <div className="metrics">
          <span>
            CRR <b>{rate(c.score, c.legalBalls).toFixed(2)}</b>
          </span>
          {target && !c.finished ? (
            <span>
              RRR <b>{rate(target - c.score, left).toFixed(2)}</b>
            </span>
          ) : null}
          <span>
            Partnership{' '}
            <b>
              {c.partnership} ({c.pairBalls})
            </b>
          </span>
          {target ? (
            <span>
              Target <b>{target}</b>
            </span>
          ) : (
            <span>
              Extras <b>{c.extras}</b>
            </span>
          )}
        </div>
        <div className="row over">
          <span>This over</span>
          <div className="row">
            {over.map((b) => (
              <Chip key={b.seq} b={b} />
            ))}
            {Array.from({ length: 6 - over.filter((b) => b.legal).length }, (_, i) => (
              <Chip key={'pending' + i} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
const ratio = (runs: number, balls: number) => (balls ? ((runs / balls) * 100).toFixed(1) : '–')
export function ScoreTable({ card: c, full = false }: { card: Card; full?: boolean }) {
  const active = [c.striker, c.partner]
  const bat =
    full || c.finished
      ? c.bat.filter((v, i) => v.balls || active.includes(i) || v.out)
      : active.map((i) => c.bat[i])
  const bowl =
    full || c.finished
      ? c.bowl.filter((v, i) => v.balls || v.runs || i === c.bowler)
      : [c.bowl[c.bowler]]
  return (
    <section className="card tables">
      <table>
        <thead>
          <tr>
            <th>Batting</th>
            {['R', 'B', '4s', '6s', 'SR'].map((v) => (
              <th key={v}>{v}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bat.map((p) => (
            <tr key={p.name}>
              <td>
                <span className="row">
                  {p.name}
                  {!c.finished && p === c.bat[c.striker] && (
                    <span aria-label="On strike" className="accent">
                      <Bat size={16} />
                    </span>
                  )}
                </span>
                {full && <small>{p.out ? 'b ' + p.out : 'not out'}</small>}
              </td>
              <td>{p.runs}</td>
              <td>{p.balls}</td>
              <td>{p.fours}</td>
              <td>{p.sixes}</td>
              <td>{ratio(p.runs, p.balls)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {full && (
        <div className="row justify-between totals">
          <span>
            Extras <b>{c.extras}</b>
          </span>
          <span>
            Total{' '}
            <b>
              {c.score}/{c.wickets} ({overs(c.legalBalls)})
            </b>
          </span>
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th>Bowling</th>
            {['O', 'M', 'R', 'W', 'Econ'].map((v) => (
              <th key={v}>{v}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {bowl.map((p) => (
            <tr key={p.name}>
              <td>{p.name}</td>
              <td>{overs(p.balls)}</td>
              <td>{p.maidens}</td>
              <td>{p.runs}</td>
              <td>{p.wickets}</td>
              <td>{rate(p.runs, p.balls).toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
export function Commentary({ balls, all, onAll }: { balls: Ball[]; all?: boolean; onAll: () => void }) {
  const { sides } = useFixture()
  const [filter, setFilter] = useState('All balls')
  const [paused, pause] = useState<Ball[] | null>(null)
  const list = (paused ?? balls)
    .filter((b) => (filter === 'Wickets' ? b.wicket : filter === 'Boundaries' ? b.runs >= 4 : true))
    .slice(all ? 0 : -8)
    .reverse()
  return (
    <section className="card feed">
      <div className="panelTitle">
        <h2>
          <Radio />
          Ball-by-ball
        </h2>
        <div className="row">
          <button className="link" aria-pressed={!!paused} onClick={() => pause(paused ? null : balls)}>
            {paused ? 'Resume' : 'Pause'}
          </button>
          <label className="filter">
            <select
              aria-label="Filter commentary"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              {['All balls', 'Boundaries', 'Wickets'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
            <ChevronDown size={14} />
          </label>
        </div>
      </div>
      {!list.length && (
        <p className="empty">
          No {filter === 'All balls' ? 'deliveries' : filter.toLowerCase()} yet in this match.
        </p>
      )}
      {list.map((b) => (
        <article className="delivery" key={b.seq}>
          <div className="deliveryId">
            <b>
              {b.over - 1}.{b.ball}
            </b>
            <small>#{b.seq}</small>
          </div>
          <Chip b={b} />
          <div>
            <p>{b.commentary}</p>
            <small>
              {sides[b.innings - 1].code} {b.score}/{b.wickets} {b.ai ? ' · AI commentary' : ''}
            </small>
          </div>
        </article>
      ))}
      {!all && (
        <button className="more" onClick={onAll}>
          View all commentary
        </button>
      )}
    </section>
  )
}
export function Stats({ centre }: { centre: Centre }) {
  const { state: s } = centre.match
  return (
    <section className="card stats">
      <h2>
        <ChartNoAxesColumn />
        Runs by over
      </h2>
      {[s.first, s.current]
        .filter((v): v is Card => !!v)
        .map((c) => {
          const rows = Array.from({ length: 20 }, (_, i) =>
            centre.balls.filter(
              (b) => b.innings === (c === s.first ? 1 : s.innings) && b.over === i + 1,
            ),
          )
          const values = rows.map((list) => list.reduce((n, b) => n + b.totalRuns, 0))
          const max = Math.max(15, ...values)
          return (
            <div key={c.team}>
              <h3>
                {c.team}{' '}
                <b>
                  {c.score}/{c.wickets}
                </b>
              </h3>
              <div className="chart">
                {values.map((v, i) => (
                  <div key={i} className="bar" aria-label={'Over ' + (i + 1) + ', ' + v + ' runs'}>
                    {rows[i].length > 0 && (
                      <>
                        <span>{v}</span>
                        <i
                          style={{ height: Math.max(2, (125 * v) / max) }}
                          className={rows[i].some((b) => b.wicket) ? 'fall' : ''}
                        />
                      </>
                    )}
                    <small>{i + 1}</small>
                  </div>
                ))}
              </div>
              <div className="metrics">
                <span>
                  Fours <b>{c.bat.reduce((n, p) => n + p.fours, 0)}</b>
                </span>
                <span>
                  Sixes <b>{c.bat.reduce((n, p) => n + p.sixes, 0)}</b>
                </span>
                <span>
                  Extras <b>{c.extras}</b>
                </span>
              </div>
            </div>
          )
        })}
      <small>Pink bars mark overs with a wicket.</small>
    </section>
  )
}
