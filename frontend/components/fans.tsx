import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  LockKeyhole,
  MessageCircle,
  Mic,
  Send,
  SendHorizontal,
  Sparkles,
  Target,
  Trophy,
  History,
  CircleHelp,
  LogOut,
} from 'lucide-react'
import { buckets } from '../../backend/src/cricket'
import {
  api,
  ApiError,
  useFixture,
  errorText,
  mergeMessages,
  type WindowPick,
  type Fan,
  type User,
  type Message,
  type Prediction,
} from '../lib/live'
import { Avatar, Button } from './ui'
type Props = { fan: Fan; login: () => void; toast: (msg: string) => void; online: boolean }
export function Predict({ next, fan, login, toast, online }: Props & { next: WindowPick }) {
  const { id, base, sides } = useFixture()
  const [selected, set] = useState('')
  const [info, help] = useState(false)
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const client = useQueryClient()
  const mine = fan.history.data?.find(
    (p) => p.round === next.round && p.innings === next.innings && p.over === next.over,
  )
  const label = mine?.bucket || selected
  async function submit() {
    if (busy || !online || mine || fan.history.isFetching) return
    if (!fan.user) return login()
    if (!selected) return fail('Choose a run range first.')
    working(true)
    fail('')
    try {
      const saved = await api<Prediction>(base + '/predictions', { ...next, bucket: selected })
      client.setQueryData<Prediction[]>(['picks', id, fan.user.id], (old = []) => [
        saved,
        ...old.filter((p) => p.id !== saved.id),
      ])
      toast('Prediction saved for over ' + next.over)
    } catch (e) {
      fail(errorText(e))
      // A conflict or lost response can mean another pick was already saved.
      if (!(e instanceof ApiError) || e.status === 409 || e.status >= 500) void fan.history.refetch()
    } finally {
      working(false)
    }
  }
  return (
    <section className="card predict">
      <div className="row justify-between">
        <h2>
          <Target />
          Predict the over
        </h2>
        <button
          className="muted"
          aria-label="How scoring works"
          aria-expanded={info}
          onClick={() => help(!info)}
        >
          <CircleHelp size={17} />
        </button>
      </div>
      {info && (
        <p className="tip">
          Earn 10 points for an exact pick or 3 for a neighbouring range. Entries close on the first
          delivery, even a wide.
        </p>
      )}
      <p>
        How many runs in <b>over {next.over}</b>?{' '}
        <span className="teamTag">{sides[next.innings - 1].code}</span>
      </p>
      <div className="choices" role="group" aria-label="Runs in next over">
        {buckets.map((v) => (
          <button
            key={v}
            disabled={!!mine || busy || !online}
            aria-pressed={label === v}
            onClick={() => {
              set(v)
              fail('')
            }}
          >
            {v.replace('-', '–')}
            <small>runs</small>
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <Button
        className="w-full"
        onClick={submit}
        disabled={!!mine || busy || !online || fan.history.isFetching}
      >
        {!online ? (
          'Waiting for connection'
        ) : mine ? (
          <>
            <Check size={17} />
            Prediction locked
          </>
        ) : busy ? (
          'Saving…'
        ) : (
          <>
            <LockKeyhole size={15} />
            Lock prediction
          </>
        )}
      </Button>
    </section>
  )
}
export function HistoryList({ fan, login }: Props) {
  const { sides } = useFixture()
  const { history, user } = fan
  return (
    <section className="card">
      <div className="panelTitle">
        <h2>
          <History />
          My predictions
        </h2>
      </div>
      {!user ? (
        <div className="empty">
          <button className="link" onClick={login}>
            Sign in to see your picks
          </button>
        </div>
      ) : history.isError ? (
        <p className="empty">Couldn’t load picks.</p>
      ) : history.isLoading ? (
        <p className="empty">Loading picks…</p>
      ) : !history.data?.length ? (
        <p className="empty">Your first prediction will appear here.</p>
      ) : (
        history.data.map((p) => (
          <div className="pick" key={p.id}>
            <div>
              <b>
                {sides[p.innings - 1].code} · Over {p.over}
              </b>
              <small>
                Match {p.round} · Picked {p.bucket} runs
              </small>
            </div>
            <span>{p.void ? 'Voided' : p.points === null ? 'Locked' : p.actual + ' runs'}</span>
            <strong className="accent">{p.points !== null ? '+' + p.points + ' pts' : '—'}</strong>
          </div>
        ))
      )}
    </section>
  )
}
export function Ranks({ fan }: { fan: Fan }) {
  const { board, user } = fan
  return (
    <section className="card tables ranks">
      <div className="panelTitle">
        <h2>
          <Trophy />
          Leaderboard
        </h2>
        <small>All rounds</small>
      </div>
      {board.isLoading ? (
        <p className="empty">Loading the standings…</p>
      ) : board.isError ? (
        <p className="empty">Couldn’t load standings.</p>
      ) : !board.data?.length ? (
        <p className="empty">No predictions yet. Make the first pick to join the leaderboard.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Rank & fan</th>
              <th>Correct</th>
              <th>Accuracy</th>
              <th>Pts</th>
            </tr>
          </thead>
          <tbody>
            {board.data.map((r) => (
              <tr key={r.userId} className={r.userId === user?.id ? 'self' : ''}>
                <td>
                  <span className="row">
                    #{r.rank}{' '}
                    <span>
                      {r.name}
                      {user?.id === r.userId ? ' (you)' : ''}
                    </span>
                  </span>
                </td>
                <td>
                  {r.correct}/{r.total}
                </td>
                <td>{r.accuracy}%</td>
                <td>{r.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
export function Chat({ fan, login, online, large = false }: Props & { large?: boolean }) {
  const { id, base } = useFixture()
  const [message, set] = useState(''),
    [error, fail] = useState(''),
    [busy, work] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const client = useQueryClient()
  const [visible, setVisible] = useState(large)
  useEffect(() => {
    if (visible || !end.current) return
    if (!('IntersectionObserver' in window)) return setVisible(true)
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setVisible(true)
      },
      { rootMargin: '150px' },
    )
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [visible])
  const messages = useQuery({
    queryKey: ['messages', id],
    enabled: visible && online,
    staleTime: Infinity,
    queryFn: async () => {
      const history = await api<Message[]>(base + '/chat')
      // Preserve messages that arrived by socket while the initial request was in flight.
      return mergeMessages(history, client.getQueryData<Message[]>(['messages', id]) ?? [])
    },
  })
  const list = messages.data ?? []
  useEffect(() => {
    const node = end.current
    if (node) node.scrollTop = node.scrollHeight
  }, [list.at(-1)?.id])
  async function send(e: FormEvent) {
    e.preventDefault()
    if (busy || !online) return
    if (!fan.user) return login()
    if (!message.trim()) return
    work(true)
    fail('')
    try {
      const result = await api<Message>(base + '/chat', { text: message })
      client.setQueryData<Message[]>(['messages', id], (prev) => mergeMessages(prev, [result]))
      set('')
    } catch (e) {
      fail(errorText(e))
    } finally {
      work(false)
    }
  }
  return (
    <section className={'card chat ' + (large ? 'large' : '')}>
      <div className="panelTitle">
        <h2>
          <MessageCircle />
          Fan chat
        </h2>
        <small>{online ? '● Live' : 'Offline'}</small>
      </div>
      <div className="messages" ref={end} role="log" aria-label="Match chat">
        {!list.length && (
          <p className="empty">
            {messages.isError
              ? 'Couldn’t load the chat.'
              : messages.isPending
                ? 'Loading messages…'
                : 'Start the conversation. Who’s your player of the match so far?'}
          </p>
        )}
        {list.map((m) => (
          <article key={m.id} className="row">
            <Avatar name={m.user.name} />
            <div>
              <b>{m.user.name}</b>{' '}
              <time>
                {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </time>
              <p>{m.text}</p>
            </div>
          </article>
        ))}
      </div>
      {error && (
        <p role="alert" className="error px-5">
          {error}
        </p>
      )}
      <form onSubmit={send} className="composer">
        {fan.user ? (
          <>
            <input
              aria-label="Chat message"
              placeholder="Share your thoughts…"
              value={message}
              onChange={(e) => set(e.target.value)}
              maxLength={280}
            />
            <Button aria-label="Send message" disabled={!online || busy || !message.trim()}>
              <Send size={16} />
            </Button>
          </>
        ) : (
          <Button variant="outline" className="w-full" type="button" onClick={login}>
            Sign in to chat <ArrowRight size={15} />
          </Button>
        )}
      </form>
    </section>
  )
}
type SpeechInput = {
  lang: string
  interimResults: boolean
  start: () => void
  abort: () => void
  onresult: (e: { results: { transcript: string }[][] }) => void
  onerror: () => void
  onend: () => void
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechInput
  webkitSpeechRecognition?: new () => SpeechInput
}
const askLanguages = {
  en: {
    label: 'English',
    locale: 'en-IN',
    intro: 'Ask about this match. Answers use recorded deliveries and the scorecard.',
    examples: [
      'Who is the top scorer?',
      'How many wickets have fallen?',
      'How many runs in the last over?',
      'What is the current run rate?',
      'Who is on strike?',
    ],
    placeholder: 'Ask a match question…',
    listening: 'Listening…',
    pending: 'Checking the scorecard…',
    mic: 'Ask by voice',
    stop: 'Stop listening',
    send: 'Ask',
    error: 'Voice input unavailable. Check microphone access or type a question.',
  },
  hi: {
    label: 'हिन्दी',
    locale: 'hi-IN',
    intro: 'इस मैच के बारे में पूछें। जवाब स्कोरकार्ड और दर्ज की गई गेंदों पर आधारित हैं।',
    examples: [
      'सबसे ज़्यादा रन किसने बनाए?',
      'कितने विकेट गिरे हैं?',
      'पिछले ओवर में कितने रन बने?',
      'रन रेट क्या है?',
      'स्ट्राइक पर कौन है?',
    ],
    placeholder: 'मैच के बारे में पूछें…',
    listening: 'सुन रहे हैं…',
    pending: 'स्कोर देख रहे हैं…',
    mic: 'बोलकर पूछें',
    stop: 'सुनना बंद करें',
    send: 'भेजें',
    error: 'माइक्रोफ़ोन की अनुमति जाँचें या सवाल टाइप करें।',
  },
}
type AskLanguage = keyof typeof askLanguages
const languages = Object.keys(askLanguages) as AskLanguage[]
// Format locally when recognition ends, without sending a draft to the match API.
function formatSpokenQuestion(text: string) {
  const words = text
    .trim()
    .replace(/[\s?.,!।]+$/, '')
    .replace(/\btop scalar\b/i, 'top scorer')
    .replace(/\brun red\b/i, 'run rate')
    .replace(/^how many tickets (have )?fallen$/i, 'how many wickets $1fallen')
  if (/^who(?: is|['’]s) (?:the strike|the striker|on the strike)$/i.test(words))
    return 'Who is on strike?'
  const question =
    /^(?:who|what|whats|whos|when|where|which|why|how|is|are|was|were|do|does|did|can|could|will|would|has|have|should)\b/i
  const hindi =
    /(?:^|\s)(?:कौन|कितने|कितनी|कितना|क्या|किसने|किसके|कब|कैसे|क्यों|kaun|kon|kya|kisne|kiske|kitn[aei]|kitney|kab|kaise|kyun)(?:\s|$)/i
  if ((!question.test(words) && !hindi.test(words)) || words.length >= 350) return text
  return words[0].toUpperCase() + words.slice(1) + '?'
}
export function Ask({ online, seq }: { online: boolean; seq?: number }) {
  const [preferred, choose] = useState<AskLanguage | undefined>(() => {
    try {
      const saved = localStorage.getItem('ask.language')
      return languages.find((lang) => lang === saved)
    } catch {
      return undefined
    }
  })
  const language = preferred ?? 'en'
  const copy = askLanguages[language]
  const client = useQueryClient()
  const { id, base } = useFixture()
  const [question, set] = useState(''),
    [pending, work] = useState(false),
    [listening, listen] = useState(false)
  const [thread, chat] = useState<{ q: string; a: string }[]>([])
  const [error, fail] = useState('')
  const draft = useRef<HTMLInputElement>(null)
  const speech = useRef<{ engine: SpeechInput; text: string } | null>(null)
  const currentBall = useRef(seq)
  currentBall.current = seq
  const log = useRef<HTMLDivElement>(null)
  const w = window as SpeechWindow
  const Recognition = w.SpeechRecognition ?? w.webkitSpeechRecognition
  useEffect(
    () => () => {
      const active = speech.current
      speech.current = null
      active?.engine.abort()
    },
    [],
  )
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [thread])
  useEffect(() => {
    const input = draft.current
    if (input && listening) input.scrollLeft = input.scrollWidth
  }, [question, listening])
  async function ask(q: string) {
    if (speech.current) return
    const delivery = currentBall.current
    if (!q.trim() || pending || !online || delivery === undefined) return
    work(true)
    fail('')
    try {
      const { answer } = await client.fetchQuery({
        queryKey: ['ask', id, delivery, preferred, q.trim().toLowerCase().replace(/\s+/g, ' ')],
        queryFn: () => api<{ answer: string }>(base + '/ask', { question: q, language: preferred }),
        retry: false,
        staleTime: Infinity,
        gcTime: 30000,
      })
      chat((old) => [...old, { q, a: answer }])
      set('')
    } catch (e) {
      fail(errorText(e))
    } finally {
      work(false)
    }
  }
  function finishSpeech() {
    const active = speech.current
    speech.current = null
    listen(false)
    if (active?.text) set(formatSpokenQuestion(active.text))
  }
  function record() {
    if (!Recognition) return
    const previous = speech.current
    if (previous) {
      finishSpeech()
      previous.engine.abort()
      return
    }
    function unavailable() {
      speech.current = null
      listen(false)
      fail(copy.error)
    }
    fail('')
    try {
      const engine = new Recognition()
      engine.lang = copy.locale
      engine.interimResults = true
      const session = { engine, text: '' }
      speech.current = session
      const prefix = question.trimEnd().replace(/\?$/, '')
      engine.onresult = (e) => {
        if (speech.current !== session) return
        // Each event contains the whole session, including revised partial words.
        const text = Array.from(e.results, (result) => result[0]?.transcript.trim())
          .filter(Boolean)
          .join(' ')
        if (!text) return
        session.text = [prefix, text].filter(Boolean).join(' ').slice(0, 350)
        set(session.text)
      }
      engine.onerror = () => {
        if (speech.current === session) unavailable()
      }
      engine.onend = () => {
        if (speech.current === session) finishSpeech()
      }
      listen(true)
      engine.start()
    } catch {
      unavailable()
    }
  }
  return (
    <div className="ask">
      <div role="group" aria-label="Question language" className="switch askLanguage">
        {languages.map((lang) => (
          <button
            key={lang}
            type="button"
            lang={lang}
            aria-pressed={language === lang}
            disabled={listening || pending}
            onClick={() => {
              choose(lang)
              fail('')
              try {
                localStorage.setItem('ask.language', lang)
              } catch {
                /* The selection still works in memory. */
              }
            }}
          >
            {askLanguages[lang].label}
          </button>
        ))}
      </div>
      <p lang={language}>{copy.intro}</p>
      <div className="thread" ref={log} role="log" aria-label="Match answers">
        {thread.map((v, i) => (
          <div key={i}>
            <p lang={/\p{Script=Devanagari}/u.test(v.q) ? 'hi' : 'en'}>{v.q}</p>
            <div lang={/\p{Script=Devanagari}/u.test(v.a) ? 'hi' : 'en'}>
              <Sparkles size={17} />
              {v.a}
            </div>
          </div>
        ))}
      </div>
      <span role="status" className="sr-only">
        {listening ? copy.listening : pending ? copy.pending : ''}
      </span>
      <div className="examples" lang={language}>
        {copy.examples.map((q) => (
          <button key={q} onClick={() => ask(q)} disabled={listening || pending || !online}>
            {q}
          </button>
        ))}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          void ask(question)
        }}
      >
        <input
          ref={draft}
          readOnly={listening || pending}
          aria-label="Ask the match"
          value={question}
          onChange={(e) => set(e.target.value)}
          placeholder={listening ? copy.listening : pending ? copy.pending : copy.placeholder}
          maxLength={350}
        />
        {Recognition && (
          <Button
            type="button"
            variant="icon"
            aria-pressed={listening}
            aria-label={listening ? copy.stop : copy.mic}
            onClick={record}
            disabled={pending || !online}
          >
            <Mic size={18} />
          </Button>
        )}
        <Button aria-label={copy.send} disabled={listening || pending || !online || !question.trim()}>
          <SendHorizontal size={17} />
        </Button>
      </form>
      {!online && <p>Reconnect to ask a question.</p>}
    </div>
  )
}
export function Account({ user, finish }: { user: User | null; finish: (message: string) => void }) {
  const { id } = useFixture()
  const [signup, mode] = useState(false),
    [showPassword, setShowPassword] = useState(false),
    [error, fail] = useState(''),
    [pending, work] = useState(false)
  const client = useQueryClient()
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (pending) return
    const body = Object.fromEntries(new FormData(e.currentTarget))
    work(true)
    fail('')
    try {
      if (user) {
        await api('/api/auth/logout', {})
        client.setQueryData(['user'], null)
        client.removeQueries({ queryKey: ['picks'] })
        finish('Signed out')
      } else {
        const result = await api<{ user: User }>('/api/auth/' + (signup ? 'signup' : 'login'), body)
        if (signup) client.setQueryData(['picks', id, result.user.id], [])
        client.setQueryData(['user'], result.user)
        finish('Welcome, ' + result.user.name)
      }
    } catch (e) {
      fail(errorText(e))
    } finally {
      work(false)
    }
  }
  return (
    <form className="account" onSubmit={submit}>
      {user ? (
        <>
          <div className="row">
            <Avatar name={user.name} />
            <div>
              {user.name}
              <small>
                {user.email} · {user.role}
              </small>
            </div>
          </div>
          <Button variant="outline" disabled={pending}>
            <LogOut size={16} /> Sign out
          </Button>
        </>
      ) : (
        <>
          <div className="switch">
            {['Sign in', 'Create account'].map((v, i) => (
              <button
                key={v}
                aria-pressed={signup === !!i}
                type="button"
                onClick={() => {
                  mode(!!i)
                  setShowPassword(false)
                  fail('')
                }}
              >
                {v}
              </button>
            ))}
          </div>
          {signup && (
            <label>
              Display name
              <input required name="name" autoComplete="nickname" maxLength={40} />
            </label>
          )}
          <label>
            Email
            <input name="email" autoComplete="email" type="email" required />
          </label>
          <div>
            <label htmlFor="account-password">Password</label>
            <div className="passwordField">
              <input
                id="account-password"
                name="password"
                autoComplete={signup ? 'new-password' : 'current-password'}
                type={showPassword ? 'text' : 'password'}
                autoCapitalize="none"
                spellCheck={false}
                required
                minLength={8}
                maxLength={72}
                placeholder="At least 8 characters"
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>
          <Button disabled={pending}>
            {pending ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
            <ArrowRight size={16} />
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </form>
  )
}
