'use client'
import { useEffect, useState } from 'react'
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
  ArrowRight,
} from 'lucide-react'
import { ApiError, useFan, useMatch, errorText } from '../lib/live'
import { Avatar, Button, Logo, Modal } from '../components/ui'
import { Commentary, Hero, ScoreTable, Stats } from '../components/score'
import { Account, Ask, Chat, HistoryList, Predict, Ranks } from '../components/fans'

const tabs = ['Overview', 'Scorecard', 'Commentary', 'Stats'] as const
const nav = ['Home', 'Live matches', 'Predictions', 'Leaderboard', 'Community'] as const
type Tab = (typeof tabs)[number]
type Page = (typeof nav)[number]
type Overlay = 'Profile' | 'Ask the match' | 'Live matches' | 'Wicket alerts' | null
function CentrePage() {
  const { centre, status, retry, alerts, toggle } = useMatch()
  const [page, setPage] = useState<Page>('Home')
  const [tab, setTab] = useState<Tab>('Overview')
  const [overlay, open] = useState<Overlay>(null)
  const [notice, toast] = useState('')
  const [updatingAlerts, setUpdatingAlerts] = useState(false)
  const fan = useFan(status === 'Live', page === 'Leaderboard' || page === 'Predictions')
  const props = { fan, login: () => open('Profile'), toast, online: status === 'Live' }
  const s = centre?.match.state
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => toast(''), 3400)
      return () => clearTimeout(timer)
    }
  }, [notice])
  function go(p: Page) {
    if (p === 'Live matches') return open(p)
    setPage(p)
    setTab('Overview')
    window.scrollTo({ top: 0 })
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
        Match {centre.summary.round} · {centre.summary.innings === 1 ? 'India' : 'Australia'}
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
      <a href="#main" className="sr-only focus:not-sr-only">
        Skip to scoreboard
      </a>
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
            <Hero centre={centre} status={status} />
            <div className="subnav row justify-between">
              {page === 'Home' ? (
                <nav className="row" aria-label="Match views">
                  {tabs.map((t, i) => {
                    const Icon = [LayoutDashboard, ClipboardList, List, ChartNoAxesColumn][i]
                    return (
                      <button
                        key={t}
                        aria-current={tab === t ? 'page' : undefined}
                        onClick={() => setTab(t)}
                      >
                        <Icon size={17} />
                        {t}
                      </button>
                    )
                  })}
                </nav>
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
              <div className="stack">
                {page === 'Home' && (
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
                        onAll={() => {
                          setTab('Commentary')
                          window.scrollTo({ top: 0 })
                        }}
                      />
                    )}
                  </>
                )}
                {page === 'Predictions' && (
                  <>
                    {predict}
                    <HistoryList {...props} />
                  </>
                )}
                {page === 'Leaderboard' && <Ranks fan={fan} />}
                {page === 'Community' && <Chat {...props} large />}
              </div>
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
          {overlay === 'Live matches' && (
            <button
              className="fixture row justify-between"
              onClick={() => {
                go('Home')
                open(null)
              }}
            >
              <span>
                <b>India vs Australia</b>
                <small>{status} · T20 · Wankhede Stadium</small>
              </span>
              <ArrowRight />
            </button>
          )}
          {overlay === 'Wicket alerts' && (
            <div className="alerts">
              <p>
                Get a notification for each wicket while connected. Signed-in fans can also get
                background alerts when Web Push is available.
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
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
    </>
  )
}
export default function Page() {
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
      <CentrePage />
    </QueryClientProvider>
  )
}
