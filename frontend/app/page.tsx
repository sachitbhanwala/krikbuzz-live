'use client'
import { useEffect, useState, type KeyboardEvent } from 'react'
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import {
  Bell,
  BellRing,
  Target,
  Trophy,
  MessageCircle,
  Sparkles,
  UserRound,
  House,
  ChartNoAxesColumn,
  List,
  LayoutDashboard,
  ClipboardList,
  WifiOff,
  ChevronRight,
  Check,
} from 'lucide-react'
import { fixtures, fixtureFor, overs, type Fixture } from '../../backend/src/cricket'
import {
  ApiError,
  useFan,
  useMatch,
  errorText,
  FixtureContext,
  useFixture,
  type Ticker,
} from '../lib/live'
import { Avatar, Button, Logo, Modal } from '../components/ui'
import { Commentary, Hero, ScoreTable, Stats } from '../components/score'
import { Account, Ask, Chat, HistoryList, Predict, Ranks } from '../components/fans'

const tabs = ['Overview', 'Scorecard', 'Commentary', 'Stats'] as const
const nav = ['Home', 'Live matches', 'Predictions', 'Leaderboard', 'Community'] as const
type Tab = (typeof tabs)[number]
type Page = (typeof nav)[number]
type Overlay = 'Profile' | 'Ask the match' | 'Live matches' | 'Wicket alerts' | null
type Choose = (fixture: Fixture) => void
function MatchList({
  scores,
  choose,
  expanded = false,
}: {
  scores: Record<string, Ticker>
  choose: Choose
  expanded?: boolean
}) {
  const current = useFixture()
  useEffect(() => {
    if (!expanded)
      document
        .querySelector('.scoreStrip [aria-current]')
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current.id, expanded])
  return (
    <div role="group" aria-label="Select a match" className={expanded ? 'matchList' : 'scoreStrip'}>
      {fixtures.map((f) => {
        const selected = current.id === f.id
        const match = scores[f.id]
        return (
          <button
            key={f.id}
            className="fixture"
            aria-current={selected ? 'true' : undefined}
            aria-label={f.name}
            aria-description={
              match
                ? [match.first, match.second]
                    .map(
                      (card, i) =>
                        f.sides[i].name +
                        (card
                          ? ' ' +
                            card.score +
                            ' for ' +
                            card.wickets +
                            ' in ' +
                            overs(card.legalBalls) +
                            ' overs'
                          : ' yet to bat'),
                    )
                    .join(', ') +
                  '. ' +
                  f.venue
                : f.venue
            }
            onClick={() => choose(f)}
          >
            <span className="fixtureTeams">
              {f.sides.map((side, i) => {
                const card = i === 0 ? match?.first : match?.second
                return (
                  <span key={side.code} className="fixtureTeam">
                    <img src={side.flag} width={22} height={16} alt="" />
                    <b>{expanded ? side.name : side.code}</b>
                    <span className="miniScore">
                      {card ? (
                        <>
                          {card.score}/{card.wickets} <small>({overs(card.legalBalls)})</small>
                        </>
                      ) : match && expanded ? (
                        'Yet to bat'
                      ) : (
                        '—'
                      )}
                    </span>
                  </span>
                )
              })}
              {expanded && <small className="fixtureVenue">{f.venue}</small>}
            </span>
            {selected ? <Check size={16} /> : <ChevronRight size={16} />}
          </button>
        )
      })}
    </div>
  )
}
function CentrePage({ select }: { select: Choose }) {
  const fixture = useFixture()
  const { centre, status, retry, alerts, toggle, scores } = useMatch()
  const [page, setPage] = useState<Page>('Home')
  const [tab, setTab] = useState<Tab>('Overview')
  const [overlay, open] = useState<Overlay>(null)
  const [notice, toast] = useState('')
  const [updatingAlerts, setUpdatingAlerts] = useState(false)
  const fan = useFan(status === 'Live', page === 'Leaderboard' || page === 'Predictions')
  const props = { fan, login: () => open('Profile'), toast, online: status === 'Live' }
  const s = centre?.match.state
  // Let the first live connection finish before the worker downloads offline assets.
  useEffect(() => {
    if (status === 'Live' && 'serviceWorker' in navigator)
      void navigator.serviceWorker.register('/sw.js').catch(() => {})
  }, [status])
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => toast(''), 3400)
      return () => clearTimeout(timer)
    }
  }, [notice])
  function activateTab(next: Tab) {
    setTab(next)
    document.getElementById('view-' + next)?.focus()
  }
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    let next: number
    switch (event.key) {
      case 'ArrowRight':
        next = (index + 1) % tabs.length
        break
      case 'ArrowLeft':
        next = (index + tabs.length - 1) % tabs.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = tabs.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    activateTab(tabs[next])
  }
  function go(p: Page) {
    if (p === 'Live matches') return open(p)
    setPage(p)
    setTab('Overview')
    window.scrollTo({ top: 0 })
  }
  function choose(f: Fixture) {
    open(null)
    go('Home')
    if (f.id !== fixture.id) select(f)
  }
  const predict = centre && (
    <Predict {...props} key={JSON.stringify(centre.match.next)} next={centre.match.next} />
  )
  const recap = centre?.summary && (
    <section className="card recap">
      <h2>
        <Sparkles />
        Innings highlights
      </h2>
      <small>
        Match {centre.summary.round} · {fixture.sides[centre.summary.innings - 1].name}
      </small>
      <ol>
        {centre.summary.highlights.map((h) => (
          <li key={h}>{h}</li>
        ))}
      </ol>
    </section>
  )
  return (
    <>
      {centre && (
        <a
          href="#scoreboard"
          className="sr-only focus:not-sr-only skipScore"
          onClick={(event) => {
            event.preventDefault()
            document.getElementById('scoreboard')?.focus()
          }}
        >
          Skip to scoreboard
        </a>
      )}
      <header className="top">
        <div className="shell row justify-between">
          <button aria-label="Krikbuzz Live home" onClick={() => go('Home')}>
            <Logo />
          </button>
          <nav className="row desktop" aria-label="Main">
            {nav.map((p) => (
              <button key={p} aria-current={page === p ? 'page' : undefined} onClick={() => go(p)}>
                {p === 'Live matches' && <i className="dot" />}
                {p}
              </button>
            ))}
          </nav>
          <div className="row actions">
            <Button variant="icon" aria-label="Wicket alerts" onClick={() => open('Wicket alerts')}>
              {alerts ? <BellRing className="accent" size={19} /> : <Bell size={19} />}
            </Button>
            {fan.user ? (
              <button aria-label="Profile" onClick={props.login}>
                <Avatar name={fan.user.name} />
              </button>
            ) : (
              <Button variant="outline" className="sign" onClick={props.login}>
                <UserRound size={16} />
                Sign in
              </Button>
            )}
          </div>
        </div>
      </header>
      <main id="main" className="shell">
        <MatchList scores={scores} choose={choose} />
        {status !== 'Live' && status !== 'Connecting' && (
          <div className="warning row" role="status">
            <WifiOff size={16} />
            {centre ? 'Showing the last saved score.' : 'The live feed is unavailable.'}
            <button className="link" onClick={retry}>
              Reconnect
            </button>
          </div>
        )}
        {!centre || !s ? (
          <div aria-busy="true" className="skeleton">
            <span className="sr-only">Loading match</span>
            <div />
            <div />
          </div>
        ) : (
          <>
            <Hero centre={centre} status={status} showMatches={() => open('Live matches')} />
            <div className="subnav row justify-between">
              {page === 'Home' ? (
                <div role="tablist" className="row matchTabs" aria-label="Match views">
                  {tabs.map((t, i) => {
                    const Icon = [LayoutDashboard, ClipboardList, List, ChartNoAxesColumn][i]
                    return (
                      <button
                        key={t}
                        id={'view-' + t}
                        role="tab"
                        aria-controls={'panel-' + t}
                        aria-selected={tab === t}
                        tabIndex={tab === t ? 0 : -1}
                        onKeyDown={(event) => navigateTabs(event, i)}
                        onClick={() => setTab(t)}
                      >
                        <Icon size={17} />
                        {t}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <button className="link" onClick={() => go('Home')}>
                  ← Match overview
                </button>
              )}
              <Button variant="outline" className="askBtn" onClick={() => open('Ask the match')}>
                <Sparkles size={16} />
                Ask the match
              </Button>
            </div>
            <div className="columns">
              {page === 'Home' ? (
                tabs.map((view) => (
                  <div
                    key={view}
                    id={'panel-' + view}
                    role="tabpanel"
                    aria-labelledby={'view-' + view}
                    hidden={tab !== view}
                    tabIndex={0}
                    className={tab === view ? 'stack' : undefined}
                  >
                    {tab === view && (
                      <>
                        {tab === 'Overview' && <ScoreTable card={s.current} />}
                        {tab === 'Scorecard' && (
                          <>
                            {[s.first, s.current].map((c) =>
                              c ? (
                                <div key={c.team}>
                                  <h2 className="inning">
                                    {c.team}{' '}
                                    <small>
                                      {c.score}/{c.wickets}
                                    </small>
                                  </h2>
                                  <ScoreTable card={c} full />
                                </div>
                              ) : null,
                            )}
                            {recap}
                          </>
                        )}
                        {tab === 'Stats' && (
                          <>
                            <Stats centre={centre} />
                            {recap}
                          </>
                        )}
                        {tab === 'Overview' && <div className="narrowOnly">{predict}</div>}
                        {(tab === 'Commentary' || tab === 'Overview') && (
                          <Commentary
                            key={tab + String(s.round)}
                            balls={centre.balls}
                            all={tab === 'Commentary'}
                            onAll={() => activateTab('Commentary')}
                          />
                        )}
                      </>
                    )}
                  </div>
                ))
              ) : (
                <div className="stack">
                  {page === 'Predictions' && (
                    <>
                      {predict}
                      <HistoryList {...props} />
                    </>
                  )}
                  {page === 'Leaderboard' && <Ranks fan={fan} />}
                  {page === 'Community' && <Chat {...props} large />}
                </div>
              )}
              <aside className="stack">
                {page === 'Predictions' ? (
                  <Ranks fan={fan} />
                ) : (
                  <div className={page === 'Home' && tab === 'Overview' ? 'wideOnly' : ''}>
                    {predict}
                  </div>
                )}
                {page === 'Leaderboard' || page === 'Community' ? (
                  <HistoryList {...props} />
                ) : (
                  <Chat {...props} />
                )}
                {page === 'Home' && tab === 'Overview' && recap}
              </aside>
            </div>
            <footer>
              Simulated T20 · Match {s.round}{' '}
              <button onClick={() => open('Live matches')}>Live matches</button>
            </footer>
          </>
        )}
      </main>
      <nav className="bottom" aria-label="Mobile navigation">
        {(['Home', 'Predictions', 'Leaderboard', 'Community', 'Ask the match'] as const).map((v, i) => {
          const Icon = [House, Target, Trophy, MessageCircle, Sparkles][i]
          return (
            <button
              key={v}
              aria-current={page === v ? 'page' : undefined}
              onClick={() => (v === 'Ask the match' ? open(v) : go(v))}
            >
              <Icon size={20} />
              {['Home', 'Predict', 'Ranks', 'Chat', 'Ask'][i]}
            </button>
          )
        })}
      </nav>
      {overlay && (
        <Modal
          title={
            overlay === 'Ask the match' ? (
              <>
                <Sparkles />
                {overlay}
              </>
            ) : overlay === 'Profile' && !fan.user ? (
              'Join Krikbuzz Live'
            ) : (
              overlay
            )
          }
          close={() => open(null)}
        >
          {overlay === 'Profile' && (
            <Account
              user={fan.user}
              finish={(msg) => {
                toast(msg)
                open(null)
              }}
            />
          )}
          {overlay === 'Ask the match' && <Ask online={props.online} seq={centre?.match.seq} />}
          {overlay === 'Live matches' && <MatchList scores={scores} choose={choose} expanded />}
          {overlay === 'Wicket alerts' && (
            <div className="alerts">
              <p>
                Get a notification for each wicket in {fixture.name} while connected. Signed-in fans can
                also get background alerts when Web Push is available.
              </p>
              <Button
                disabled={updatingAlerts || !props.online}
                onClick={() => {
                  if (updatingAlerts) return
                  setUpdatingAlerts(true)
                  toggle()
                    .then((msg) => {
                      toast(msg)
                      open(null)
                    })
                    .catch((e) => toast(errorText(e)))
                    .finally(() => setUpdatingAlerts(false))
                }}
              >
                {alerts ? 'Turn off alerts' : 'Enable wicket alerts'}
              </Button>
            </div>
          )}
        </Modal>
      )}
      {notice && overlay !== 'Ask the match' && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </>
  )
}
export default function Page() {
  const [fixture, setFixture] = useState<Fixture | null>(null)
  useEffect(() => {
    const read = () =>
      setFixture(fixtureFor(new URLSearchParams(location.search).get('match')) ?? fixtures[0])
    read()
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])
  useEffect(() => {
    if (fixture) document.title = 'Krikbuzz Live • ' + fixture.name
  }, [fixture])
  function select(f: Fixture) {
    const url = new URL(location.href)
    if (f.id === 'demo') url.searchParams.delete('match')
    else url.searchParams.set('match', f.id)
    window.history.pushState(null, '', url)
    setFixture(f)
  }
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            networkMode: 'always',
            retry: (attempt, error) =>
              attempt < 1 && (!(error instanceof ApiError) || error.status >= 500),
            staleTime: 10000,
            refetchOnWindowFocus: false,
            refetchOnReconnect: false,
          },
        },
      }),
  )
  return (
    <QueryClientProvider client={client}>
      {fixture ? (
        <FixtureContext.Provider value={fixture}>
          <CentrePage key={fixture.id} select={select} />
        </FixtureContext.Provider>
      ) : (
        <main className="shell skeleton" aria-busy="true">
          <span className="sr-only">Loading matches</span>
          <div />
        </main>
      )}
    </QueryClientProvider>
  )
}
