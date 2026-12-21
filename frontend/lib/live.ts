import { useEffect, useRef, useState } from 'react'
import { io } from 'socket.io-client'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { points, type Delivery, type State } from '../../backend/src/cricket'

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
export const base = '/api/matches/demo'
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
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')
const key = 'krikbuzz.score.v1'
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
    localStorage.setItem(key, JSON.stringify(centre))
  } catch {}
}
function stored(): Centre | null {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null')
  } catch {
    return null
  }
}

export function useMatch() {
  const [centre, setCentre] = useState<Centre | null>(null)
  const [status, setStatus] = useState<'Connecting' | 'Live' | 'Reconnecting' | 'Offline'>('Connecting')
  const [attempt, setAttempt] = useState(0)
  const [alerts, setAlerts] = useState(false)
  const client = useQueryClient()
  const latest = useRef<Centre | null>(null)
  const rankVersion = useRef<string | null>(null)
  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
    setAlerts(
      !!localStorage.getItem('alerts') &&
        'Notification' in window &&
        Notification.permission === 'granted',
    )
  }, [])
  useEffect(() => {
    let alive = true
    let socket: ReturnType<typeof io> | undefined
    let retry: ReturnType<typeof setTimeout>
    let rankRefresh: ReturnType<typeof setTimeout> | undefined
    let lastAt = Date.now()
    function display(next: Centre) {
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
      const cached = latest.current ?? stored()
      if (cached) {
        latest.current = cached
        setCentre(cached)
      }
      if (!navigator.onLine) return offline()
      // On reload resume at the saved cursor. On first visit fetch only this round.
      let initial = cached
      if (!initial) {
        try {
          initial = await client.fetchQuery<Centre>({
            queryKey: ['initial-match'],
            queryFn: () => api<Centre>(base),
            retry: false,
          })
        } catch {
          if (alive) {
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
      let ready = false
      const resumeQuery = () => {
        const chat = client.getQueryData<Message[]>(['messages'])
        const viewer = client.getQueryData<User>(['user'])
        return {
          matchId: 'demo',
          since: last,
          sync: 1,
          history: viewer && client.getQueryData(['picks', viewer.id]) ? 1 : 0,
          pending: balls.find((b) => !b.ai)?.seq ?? 0,
          ...(chat && { chatSince: chat.at(-1)?.id ?? 0 }),
        }
      }
      function receiveMessages(incoming: Message[]) {
        const state = client.getQueryState(['messages'])
        // Don't seed a partial history before the panel has ever loaded.
        if (state?.data === undefined && state?.fetchStatus !== 'fetching') return
        client.setQueryData<Message[]>(['messages'], (prev) => mergeMessages(prev, incoming))
      }
      socket = io({
        transports: ['websocket'],
        query: resumeQuery(),
        reconnectionDelay: 500,
        reconnectionDelayMax: 4000,
        forceNew: true,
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
        socket!.io.opts.query = resumeQuery()
      })
      const invalidate = (name: string) => void client.invalidateQueries({ queryKey: [name] })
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
              const picks = client.getQueryData<Prediction[]>(['picks', user.id])
              if (picks && historyChanged(picks, e.sync.lastPick, e.match.state)) invalidate('picks')
            }
            if (rankVersion.current !== e.sync.rankVersion) invalidate('ranks')
            rankVersion.current = e.sync.rankVersion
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
            if (ball.wicket && localStorage.getItem('alerts') === 'on' && 'serviceWorker' in navigator) {
              void navigator.serviceWorker.ready
                .then((r) =>
                  r.showNotification('Wicket! ' + ball.batter, {
                    body: ball.commentary,
                    icon: '/icon-192.png',
                    tag: 'ball-' + ball.seq,
                  }),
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
          rankVersion.current = e.rankVersion
          // Don't let an older response overwrite the change. Batch bursts of new entrants
          // and refetch only if the board is still visible and stale.
          const queryKey = ['ranks']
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
          client.setQueriesData<Prediction[]>({ queryKey: ['picks'] }, (picks) =>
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
  }, [attempt, client])
  async function toggle() {
    if (!alerts) {
      if (!('Notification' in window) || !('serviceWorker' in navigator))
        throw Error('This browser doesn’t support alerts.')
      if ((await Notification.requestPermission()) !== 'granted')
        throw Error('Allow notifications in your browser to get wicket alerts.')
    }
    const worker = await navigator.serviceWorker.ready
    if (alerts) {
      if ('pushManager' in worker) {
        const subscription = await worker.pushManager.getSubscription()
        if (subscription) {
          await api(base + '/alerts/remove', subscription.toJSON())
          await subscription.unsubscribe()
        }
      }
      localStorage.removeItem('alerts')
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
      localStorage.setItem('alerts', 'background')
      setAlerts(true)
      return 'Background wicket alerts enabled'
    }
    localStorage.setItem('alerts', 'on')
    setAlerts(true)
    return 'Alerts enabled while connected'
  }
  return { centre, status, retry: () => setAttempt((v) => v + 1), alerts, toggle }
}
export function useFan(live: boolean, showRanks: boolean) {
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
    queryKey: ['picks', user?.id],
    queryFn: () => api<Prediction[]>(base + '/predictions'),
    enabled: live && !!user,
    staleTime: Infinity,
  })
  const board = useQuery({
    queryKey: ['ranks'],
    queryFn: ({ signal }) => api<Rank[]>(base + '/leaderboard', undefined, signal),
    enabled: live && showRanks,
    staleTime: Infinity,
  })
  return { user, history, board }
}
export type Fan = ReturnType<typeof useFan>
