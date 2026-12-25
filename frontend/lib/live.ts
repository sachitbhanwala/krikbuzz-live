import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { compactScore, fixtures, points, type Delivery, type State } from '../../backend/src/cricket'

export type WindowPick = { round: number; innings: number; over: number }
export type Prediction = WindowPick & {
  id: number
  bucket: string
  points: number | null
  actual: number | null
  void: boolean
}
export type User = { id: string; name: string; email: string; role: string }
export type Rank = {
  userId: string
  name: string
  total: number
  correct: number
  accuracy: number
  points: number
  rank: number
}
export type Message = { id: number; user: Pick<User, 'id' | 'name'>; text: string; createdAt: string }
export type Ball = Delivery & { seq: number; commentary: string; ai: boolean; createdAt: string }
export type Summary = { round: number; innings: number; highlights: string[] }
export type Match = { id: string; seq: number; state: State; next: WindowPick }
export type Centre = { match: Match; balls: Ball[]; summary: Summary | null }
type Resume = {
  viewer: string | null
  rankVersion: string
  lastPick: number
  commentary: Pick<Ball, 'seq' | 'commentary'>[]
  summary: Summary | null
  messages: Message[]
}
type Event =
  | { type: 'reset' }
  | ({ type: 'ball'; match?: Match } & Ball)
  | { type: 'ready'; match: Match; sync?: Resume }
  | { type: 'chat'; message: Message }
  | {
      type: 'standings'
      rankVersion: string
      settled?: WindowPick & { actual: number; finished: boolean }
    }
  | { type: 'commentary'; seq: number; commentary: string }
  | { type: 'summary'; summary: Summary }
export const FixtureContext = createContext(fixtures[0])
export function useFixture() {
  const fixture = useContext(FixtureContext)
  return { ...fixture, base: '/api/matches/' + fixture.id }
}
export type Ticker = ReturnType<typeof compactScore>
const storageKey = (id: string) => 'krikbuzz.score.v1' + (id === 'demo' ? '' : '.' + id)
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export function mergeMessages(previous: Message[] = [], incoming: Message[]) {
  const byId = new Map([...previous, ...incoming].map((m) => [m.id, m]))
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-60)
}
export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(10000)
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (res.status === 204) return undefined as T
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new ApiError(res.status, data?.error || 'Please try again.')
  }
  return res.json()
}
declare global {
  interface Window {
    scorePreview?: { id: string; seq: number; stop: () => void }
    initialScore?: { id: string; request: Promise<Centre | null> }
  }
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')
// Another device can add a pick. Otherwise only an over or innings ending
// while disconnected can have changed a pending pick.
function historyChanged(picks: Prediction[], latestId: number, state: State) {
  if ((picks[0]?.id ?? 0) !== latestId) return true
  return picks.some((p) => {
    if (p.void || p.points !== null) return false
    if (p.round !== state.round) return p.round < state.round
    if (p.innings !== state.innings) return p.innings < state.innings
    return state.current.finished || p.over * 6 <= state.current.legalBalls
  })
}
function save(centre: Centre) {
  try {
    localStorage.setItem(storageKey(centre.match.id), JSON.stringify(centre))
  } catch {}
}
function stored(id: string): Centre | null {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey(id)) || 'null')
    return saved?.match?.id === id ? saved : null
  } catch {
    return null
  }
}

export function useMatch() {
  const { id, base, sides } = useFixture()
  const alertKey = id === 'demo' ? 'alerts' : 'alerts.' + id
  const [scores, setScores] = useState<Record<string, Ticker>>({})
  const [centre, setCentre] = useState<Centre | null>(null)
  const [status, setStatus] = useState<'Connecting' | 'Live' | 'Reconnecting' | 'Offline'>('Connecting')
  const [attempt, setAttempt] = useState(0)
  const [alerts, setAlerts] = useState(false)
  const client = useQueryClient()
  const latest = useRef<Centre | null>(null)
  useEffect(() => {
    setAlerts(
      !!localStorage.getItem(alertKey) &&
        'Notification' in window &&
        Notification.permission === 'granted',
    )
  }, [alertKey])
  useEffect(() => {
    const preview = window.scorePreview
    if (preview && preview.id !== id) preview.stop()
    const versionKey = ['rankVersion', id]
    let alive = true
    let socket: ReturnType<typeof io> | undefined
    let retry: ReturnType<typeof setTimeout>
    let rankRefresh: ReturnType<typeof setTimeout> | undefined
    let lastAt = Date.now()
    let ready = false
    function display(next: Centre) {
      // The preview never advances the durable replay cursor.
      if (window.scorePreview && ready && next.match.seq >= window.scorePreview.seq)
        window.scorePreview.stop()
      latest.current = next
      setCentre(next)
      save(next)
    }
    function disconnected() {
      setStatus(navigator.onLine ? 'Reconnecting' : 'Offline')
    }
    const restart = () => {
      if (alive) setAttempt((v) => v + 1)
    }
    function offline() {
      window.scorePreview?.stop()
      setStatus('Offline')
      socket?.disconnect()
    }
    window.addEventListener('online', restart)
    window.addEventListener('offline', offline)
    const watchdog = setInterval(() => {
      // Socket.IO handles connection retries. Only replace a connected but silent socket.
      if (navigator.onLine && socket?.connected && Date.now() - lastAt > 10500) restart()
    }, 4000)
    async function start() {
      const cached = latest.current ?? stored(id)
      if (cached) {
        latest.current = cached
        setCentre(cached)
      }
      if (!navigator.onLine) return offline()
      // Open the transport while the snapshot loads. Join only once we know the cursor.
      socket = io({
        autoConnect: false,
        transports: ['websocket'],
        reconnectionDelay: 500,
        reconnectionDelayMax: 4000,
        forceNew: true,
      })
      socket.io.open()
      // On reload resume at the saved cursor. On first visit fetch only this round.
      let initial = cached
      if (!initial) {
        try {
          initial = await client.fetchQuery<Centre>({
            queryKey: ['initial-match', id],
            queryFn: async () => {
              const early = window.initialScore
              delete window.initialScore
              if (early?.id === id) {
                const score = await early.request
                if (score?.match?.id === id) return score
              }
              return api<Centre>(base)
            },
            retry: false,
          })
        } catch {
          if (alive) {
            socket.disconnect()
            disconnected()
            retry = setTimeout(restart, 3500)
          }
          return
        }
        if (!alive) return
        display(initial)
      }
      if (!navigator.onLine) return offline()
      let last = initial.match.seq
      let balls = initial.balls
      let summary = initial.summary
      const resumeQuery = () => {
        const chat = client.getQueryData<Message[]>(['messages', id])
        const viewer = client.getQueryData<User>(['user'])
        return {
          matchId: id,
          scores: '1',
          since: last,
          sync: '1',
          history: viewer && client.getQueryData(['picks', id, viewer.id]) ? '1' : '0',
          // Locally inferred lines may also receive a late Gemini refinement.
          pending: balls.find((b) => !b.ai)?.seq ?? balls.at(-8)?.seq ?? balls[0]?.seq ?? 0,
          ...(chat && { chatSince: chat.at(-1)?.id ?? 0 }),
        }
      }
      function receiveMessages(incoming: Message[]) {
        const state = client.getQueryState(['messages', id])
        // Don't seed a partial history before the panel has ever loaded.
        if (state?.data === undefined && state?.fetchStatus !== 'fetching') return
        client.setQueryData<Message[]>(['messages', id], (prev) => mergeMessages(prev, incoming))
      }
      socket.auth = resumeQuery()
      socket.connect()
      socket.on('scores', (updates: Ticker[]) => {
        if (!alive) return
        setScores((prev) => {
          const next = { ...prev }
          for (const item of updates)
            if (!prev[item.id] || item.seq >= prev[item.id].seq) next[item.id] = item
          return next
        })
      })
      socket.on('connect', () => {
        lastAt = Date.now()
      })
      socket.on('disconnect', (reason) => {
        ready = false
        disconnected()
        if (reason === 'io server disconnect' && navigator.onLine) retry = setTimeout(restart, 1500)
      })
      socket.on('connect_error', disconnected)
      socket.io.on('reconnect_attempt', () => {
        last = latest.current!.match.seq
        balls = latest.current!.balls
        socket!.auth = resumeQuery()
      })
      const invalidate = (name: string) => void client.invalidateQueries({ queryKey: [name, id] })
      socket.on('event', (e: Event) => {
        lastAt = Date.now()
        if (e.type === 'reset') {
          last = 0
          balls = []
          summary = null
          ready = false
          return
        }
        if (e.type === 'ready') {
          ready = true
          if (e.sync) {
            // These patches are for cached deliveries only. New balls are already replayed.
            const patches = new Map(e.sync.commentary.map((p) => [p.seq, p.commentary]))
            balls = balls.map((b) =>
              patches.has(b.seq) ? { ...b, ai: true, commentary: patches.get(b.seq)! } : b,
            )
            summary = e.sync.summary
            if (e.sync.messages.length) receiveMessages(e.sync.messages)
            const user = client.getQueryData<User | null>(['user'])
            if (!e.sync.viewer) {
              client.setQueryData(['user'], null)
              client.removeQueries({ queryKey: ['picks'] })
            } else if (e.sync.viewer !== user?.id) {
              client.removeQueries({ queryKey: ['picks'] })
              void client.resetQueries({ queryKey: ['user'] })
            } else {
              const picks = client.getQueryData<Prediction[]>(['picks', id, user.id])
              if (picks && historyChanged(picks, e.sync.lastPick, e.match.state)) invalidate('picks')
            }
            if (client.getQueryData(versionKey) !== e.sync.rankVersion) invalidate('ranks')
            client.setQueryData(versionKey, e.sync.rankVersion)
          }
          setStatus('Live')
          display({
            match: e.match,
            balls: balls.filter((b) => b.round === e.match.state.round),
            summary,
          })
        } else if (e.type === 'ball') {
          if (e.seq <= last) return
          if (e.seq !== last + 1) {
            restart()
            return
          }
          last = e.seq
          const { match, type, ...ball } = e
          balls = [...balls.filter((b) => b.round === ball.round), ball]
          if (ready && match) {
            display({ match, balls, summary })
            if (ball.wicket && localStorage.getItem(alertKey) === 'on' && 'serviceWorker' in navigator) {
              void navigator.serviceWorker.ready
                .then((r) =>
                  r.showNotification(
                    sides.map((t) => t.code).join(' v ') + ' · Wicket! ' + ball.batter,
                    {
                      data: { matchId: id },
                      body: ball.commentary,
                      icon: '/icon-192.png',
                      tag: id + '-ball-' + ball.seq,
                    },
                  ),
                )
                .catch(() => {})
            }
          }
        } else if (e.type === 'commentary') {
          balls = balls.map((b) => (b.seq === e.seq ? { ...b, commentary: e.commentary, ai: true } : b))
          if (ready) display({ ...latest.current!, balls })
        } else if (e.type === 'summary') {
          summary = e.summary
          if (ready) display({ ...latest.current!, summary })
        } else if (e.type === 'chat') {
          receiveMessages([e.message])
        } else if (e.type === 'standings') {
          client.setQueryData(versionKey, e.rankVersion)
          // Don't let an older response overwrite the change. Batch bursts of new entrants
          // and refetch only if the board is still visible and stale.
          const queryKey = ['ranks', id]
          void client.cancelQueries({ queryKey })
          void client.invalidateQueries({ queryKey, refetchType: 'none' })
          rankRefresh ??= setTimeout(() => {
            rankRefresh = undefined
            void client.refetchQueries(
              { queryKey, type: 'active', stale: true },
              { cancelRefetch: false },
            )
          }, 250)
          const result = e.settled
          if (!result) return
          client.setQueriesData<Prediction[]>({ queryKey: ['picks', id] }, (picks) =>
            picks?.map((p) => {
              if (
                p.void ||
                p.points !== null ||
                p.round !== result.round ||
                p.innings !== result.innings
              )
                return p
              if (p.over === result.over)
                return { ...p, actual: result.actual, points: points(p.bucket, result.actual) }
              return result.finished && p.over > result.over ? { ...p, void: true } : p
            }),
          )
        }
      })
    }
    void start()
    return () => {
      alive = false
      clearTimeout(retry)
      clearTimeout(rankRefresh)
      clearInterval(watchdog)
      socket?.removeAllListeners()
      socket?.disconnect()
      window.removeEventListener('online', restart)
      window.removeEventListener('offline', offline)
    }
  }, [attempt, client, id, base, alertKey, sides])
  async function toggle() {
    if (!alerts) {
      if (!('Notification' in window) || !('serviceWorker' in navigator))
        throw Error('This browser doesn’t support alerts.')
      if ((await Notification.requestPermission()) !== 'granted')
        throw Error('Allow notifications in your browser to get wicket alerts.')
    }
    // A fan can enable alerts before the first live connection finishes.
    if (!navigator.serviceWorker.controller) await navigator.serviceWorker.register('/sw.js')
    const worker = await navigator.serviceWorker.ready
    if (alerts) {
      if (localStorage.getItem(alertKey) === 'background' && 'pushManager' in worker) {
        const subscription = await worker.pushManager.getSubscription()
        if (subscription) {
          const result = await api<{ remaining: number } | undefined>(
            base + '/alerts/remove',
            subscription.toJSON(),
          )
          if (!result?.remaining) await subscription.unsubscribe()
        }
      }
      localStorage.removeItem(alertKey)
      setAlerts(false)
      return 'Alerts off'
    }
    const { publicKey } =
      client.getQueryData(['user']) && 'pushManager' in worker
        ? await client.fetchQuery({
            queryKey: ['push-key'],
            queryFn: () => api<{ publicKey: string | null }>(base + '/alerts'),
            staleTime: Infinity,
          })
        : { publicKey: null }
    if (publicKey) {
      const subscription = await worker.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      })
      await api(base + '/alerts', subscription.toJSON())
      localStorage.setItem(alertKey, 'background')
      setAlerts(true)
      return 'Background wicket alerts enabled'
    }
    localStorage.setItem(alertKey, 'on')
    setAlerts(true)
    return 'Alerts enabled while connected'
  }
  const strip = status === 'Live' && centre ? { ...scores, [id]: compactScore(centre.match) } : {}
  return { centre, scores: strip, status, retry: () => setAttempt((v) => v + 1), alerts, toggle }
}
export function useFan(live: boolean, showRanks: boolean) {
  const { id, base } = useFixture()
  const query = useQuery({
    queryKey: ['user'],
    enabled: live,
    staleTime: Infinity,
    queryFn: async () => {
      try {
        return (await api<{ user: User }>('/api/auth/me')).user
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null
        throw e
      }
    },
  })
  const user = query.data ?? null
  const history = useQuery({
    queryKey: ['picks', id, user?.id],
    queryFn: () => api<Prediction[]>(base + '/predictions'),
    enabled: live && !!user,
    staleTime: Infinity,
  })
  const board = useQuery({
    queryKey: ['ranks', id],
    queryFn: ({ signal }) => api<Rank[]>(base + '/leaderboard', undefined, signal),
    enabled: live && showRanks,
    staleTime: Infinity,
  })
  return { user, history, board }
}
export type Fan = ReturnType<typeof useFan>
