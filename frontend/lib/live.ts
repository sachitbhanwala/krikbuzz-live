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
type Event =
  | { type: 'reset' }
  | ({ type: 'ball'; match?: Match } & Ball)
  | { type: 'ready'; match: Match }
  | { type: 'chat'; message: Message }
  | { type: 'standings'; settled?: WindowPick & { actual: number; finished: boolean } }
  | { type: 'commentary'; seq: number; commentary: string }
  | { type: 'summary'; summary: Summary }
export const base = '/api/matches/demo'
export async function api<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  })
  if (res.status === 204) return undefined as T
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Please try again.')
  return data
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Please try again.')
const key = 'krikbuzz.score.v1'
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
  const connectedBefore = useRef(false)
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
      if (navigator.onLine && Date.now() - lastAt > 10500) restart()
    }, 4000)
    async function start() {
      const cached = latest.current ?? stored()
      if (cached) {
        latest.current = cached
        setCentre(cached)
      }
      // On reload resume at the saved cursor. On first visit fetch only this round.
      let initial = cached
      if (!initial) {
        try {
          initial = await api<Centre>(base)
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
      socket = io({
        transports: ['websocket'],
        query: { matchId: 'demo', since: last },
        reconnectionDelay: 500,
        reconnectionDelayMax: 4000,
        forceNew: true,
      })
      socket.on('disconnect', () => {
        ready = false
        disconnected()
      })
      socket.on('connect_error', disconnected)
      socket.io.on('reconnect_attempt', () => {
        socket!.io.opts.query = { matchId: 'demo', since: latest.current!.match.seq }
        last = latest.current!.match.seq
        balls = latest.current!.balls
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
          // The first ready enables the queries. Only reconnects need to recover missed changes.
          const reconnecting = connectedBefore.current
          if (reconnecting) {
            for (const k of ['messages', 'ranks', 'picks', 'user']) invalidate(k)
          }
          connectedBefore.current = true
          setStatus('Live')
          display({
            match: e.match,
            balls: balls.filter((b) => b.round === e.match.state.round),
            summary,
          })
          // Recover commentary and innings summaries that landed during the disconnect.
          if (!reconnecting && !cached && initial.match.seq === last) return
          void api<Centre>(base)
            .then((fresh) => {
              if (!alive || fresh.match.seq < latest.current!.match.seq) return
              if (fresh.match.seq === last) {
                balls = fresh.balls
                summary = fresh.summary
                display(fresh)
              }
            })
            .catch(() => {})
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
          client.setQueryData<Message[]>(['messages'], (prev = []) =>
            [...prev.filter((m) => m.id !== e.message.id), e.message]
              .sort((a, b) => a.id - b.id)
              .slice(-60),
          )
        } else if (e.type === 'standings') {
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
    const { publicKey } = await api<{ publicKey: string | null }>(base + '/alerts')
    if (publicKey && client.getQueryData(['user']) && 'pushManager' in worker) {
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
    queryFn: async () => {
      const res = await fetch('/api/auth/me')
      if (res.status === 401) return null
      if (!res.ok) throw Error('Sign in again.')
      return (await res.json()).user as User
    },
  })
  const user = query.data ?? null
  const history = useQuery({
    queryKey: ['picks', user?.id],
    queryFn: () => api<Prediction[]>(base + '/predictions'),
    enabled: live && !!user,
  })
  const board = useQuery({
    queryKey: ['ranks'],
    queryFn: () => api<Rank[]>(base + '/leaderboard'),
    enabled: live && showRanks,
    staleTime: Infinity,
  })
  const messages = useQuery({
    queryKey: ['messages'],
    queryFn: () => api<Message[]>(base + '/chat'),
    enabled: live,
  })
  return { user, history, board, messages }
}
export type Fan = ReturnType<typeof useFan>
