import * as Dialog from '@radix-ui/react-dialog'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { X } from 'lucide-react'
import { useRef, type ReactNode, type ComponentProps } from 'react'

const variants = cva('btn', {
  variants: { variant: { default: 'primary', outline: 'outlineBtn', ghost: 'ghost', icon: 'iconBtn' } },
  defaultVariants: { variant: 'default' },
})
export function Button({
  asChild = false,
  variant,
  className,
  ...props
}: ComponentProps<'button'> & VariantProps<typeof variants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : 'button'
  return <Comp className={twMerge(clsx(variants({ variant }), className))} {...props} />
}
export function Modal({
  title,
  children,
  close,
}: {
  title: ReactNode
  children: ReactNode
  close: () => void
}) {
  const opener = useRef(typeof document === 'undefined' ? null : document.activeElement)
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="overlay" />
        <Dialog.Content
          className="modal card"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (opener.current instanceof HTMLElement && opener.current.isConnected) {
              event.preventDefault()
              opener.current.focus()
            }
          }}
        >
          <div className="row justify-between">
            <Dialog.Title className="heading">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button variant="icon" aria-label="Close">
                <X size={19} />
              </Button>
            </Dialog.Close>
          </div>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
export function Bat({ size = 19 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      <path d="m3 16 10-10 5 5L8 21q-1 1-2 0l-3-3q-1-1 0-2Z" />
      <path d="m16 8 5-5m-2 1 1 1M6 15l3 3" />
      <circle cx="18.5" cy="18.5" r="2.5" />
    </svg>
  )
}
export function Logo() {
  return (
    <span className="wordmark">
      <svg viewBox="0 0 54 40" width="47" height="37" fill="currentColor" aria-hidden>
        <path d="M21 7 4 11h14l-2 4L0 19h15v4L5 27h12A18 18 0 0 1 21 7Z" />
        <g transform="rotate(32 34 20)">
          <circle cx="34" cy="20" r="17" />
          <path d="M31 3v34m6-34v34" stroke="#0b111a" strokeWidth="2.2" strokeDasharray="3 1.5" />
          <path d="M34 3v34" stroke="#0b111a" strokeWidth="1.4" />
        </g>
      </svg>
      <strong>
        Krikbuzz<span>Live</span>
      </strong>
    </span>
  )
}
export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" aria-hidden>
      {name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((v) => v[0])
        .join('')
        .toUpperCase()}
    </span>
  )
}
