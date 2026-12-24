"use client"

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import Image from "next/image"
import Link from "next/link"

import { ArtworkDetails } from "@/components/artwork-details"
import { artworkHref } from "@/components/artwork-origin"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import type { Artwork } from "@/lib/content"
import { cn } from "@/lib/utils"

/* With only a handful of works the sphere looks sparse, so works repeat
   until there are at least this many cards. */
const MIN_CARDS = 26
const PANEL_WIDTH = 364
const DRAG_THRESHOLD = 5
const DRAG_SPEED = 0.006
const IDLE_SPIN = 0.0016
const MAX_PITCH = 1.45
const MIN_ZOOM = 0.6
const MAX_ZOOM = 1.4
const WIDE_QUERY = "(min-width: 48rem)"

type Card = {
  key: string
  work: Artwork
  /* The first card for each work is the one in the tab order and the
     accessibility tree; repeats are decorative. */
  primary: boolean
  /* Point on the unit sphere. */
  x: number
  y: number
  z: number
  /* Width relative to the base card width. */
  size: number
}

type Drag = {
  pointerId: number
  startX: number
  startY: number
  lastX: number
  lastY: number
  lastTime: number
  moved: boolean
}

type Glide = {
  fromYaw: number
  fromPitch: number
  toYaw: number
  toPitch: number
  started: number
  duration: number
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

const prefersReducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

const chip =
  "bg-(--glass-raised) px-3 py-1.5 font-mono text-[0.6875rem] tracking-[0.14em] uppercase backdrop-blur-md"

const quietLink =
  "font-mono text-xs underline-offset-4 outline-none hover:underline focus-visible:underline"

/* Spreads the cards evenly over a sphere (a Fibonacci lattice). */
function buildCards(works: Artwork[]): Card[] {
  if (works.length === 0) return []
  const count = Math.max(works.length, MIN_CARDS)
  const golden = Math.PI * (3 - Math.sqrt(5))
  const widths = works.map((work) => work.explore.w)
  const smallest = Math.min(...widths)
  const range = Math.max(1, Math.max(...widths) - smallest)

  return Array.from({ length: count }, (_, index) => {
    const work = works[index % works.length]
    const y = 1 - ((index + 0.5) / count) * 2
    const ring = Math.sqrt(1 - y * y)
    const angle = index * golden
    return {
      key: `${work.slug}-${index}`,
      work,
      primary: index < works.length,
      x: Math.cos(angle) * ring,
      y,
      z: Math.sin(angle) * ring,
      size: 0.8 + ((work.explore.w - smallest) / range) * 0.4,
    }
  })
}

/* The yaw and pitch that bring a point on the sphere to the front. */
function facing(card: Card, currentYaw: number) {
  const flat = Math.hypot(card.x, card.z)
  let yaw = Math.atan2(-card.x, card.z)
  /* Take the short way round. */
  yaw += Math.round((currentYaw - yaw) / (Math.PI * 2)) * Math.PI * 2
  const pitch = clamp(Math.atan2(card.y, flat), -MAX_PITCH, MAX_PITCH)
  return { yaw, pitch }
}

/*
 * The Explore sphere: every work hangs on a slowly turning globe. Drag (or
 * use the arrow keys) to spin it, scroll to move closer or further away.
 *
 * Hovering a card lifts it. Clicking turns the globe until that work faces
 * you and opens its details beside it. On a touch screen, or a narrow
 * window, the details open in a sheet from the bottom instead.
 */
export function ExploreCanvas({ works }: { works: Artwork[] }) {
  const [cards] = useState(() => buildCards(works))

  const stageRef = useRef<HTMLDivElement>(null)
  const sphereRef = useRef<HTMLDivElement>(null)
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([])
  const shadeRefs = useRef<(HTMLSpanElement | null)[]>([])

  const yaw = useRef(0.4)
  const pitch = useRef(-0.18)
  const velocity = useRef({ yaw: 0, pitch: 0 })
  const zoom = useRef(1)
  const shift = useRef(0)
  const intro = useRef(0)
  const glide = useRef<Glide | null>(null)
  const drag = useRef<Drag | null>(null)
  const hovering = useRef(false)
  const ignoreClick = useRef(false)
  const pointerType = useRef("mouse")
  const frame = useRef(0)
  const hasMounted = useRef(false)

  const [active, setActive] = useState<string | null>(null)
  /* What the panel shows. Kept after closing so the panel can fade out
     with its content still in it. */
  const [shown, setShown] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [sheet, setSheet] = useState<{ slug: string; open: boolean } | null>(
    null
  )
  const [dragging, setDragging] = useState(false)

  const activeCard = cards.find((card) => card.key === active)
  const activeRef = useRef(activeCard)
  useEffect(() => {
    activeRef.current = activeCard
  }, [activeCard])

  /* ---------- Drawing ---------- */

  const render = useCallback(() => {
    const sphere = sphereRef.current
    if (!sphere) return

    const width = sphere.clientWidth
    const height = sphere.clientHeight
    const radius = Math.min(width, height) * 0.34 * zoom.current
    const spread = radius * easeOut(intro.current)
    const distance = radius * 3.2
    const base = Math.min(width, height) * 0.17 * Math.sqrt(zoom.current)
    const centreX = width / 2 - shift.current
    const centreY = height / 2

    const cosYaw = Math.cos(yaw.current)
    const sinYaw = Math.sin(yaw.current)
    const cosPitch = Math.cos(pitch.current)
    const sinPitch = Math.sin(pitch.current)

    cards.forEach((card, index) => {
      const element = cardRefs.current[index]
      if (!element) return

      const x1 = card.x * cosYaw + card.z * sinYaw
      const z1 = -card.x * sinYaw + card.z * cosYaw
      const y2 = card.y * cosPitch - z1 * sinPitch
      const z2 = card.y * sinPitch + z1 * cosPitch

      /* depth runs from 0 at the back of the sphere to 1 at the front. */
      const depth = (z2 + 1) / 2
      const perspective = distance / (distance - z2 * spread)
      const left = centreX + x1 * spread * perspective
      const top = centreY + y2 * spread * perspective

      element.style.width = `${base * card.size}px`
      element.style.transform = `translate3d(${left}px, ${top}px, 0) translate(-50%, -50%) scale(${perspective})`
      element.style.zIndex = String(Math.round(depth * 1000))
      element.style.opacity = String(clamp(intro.current * 2, 0, 1))

      const shade = shadeRefs.current[index]
      if (shade) shade.style.opacity = String((1 - depth) * 0.72)
    })
  }, [cards])

  const step = useCallback(
    (now: number) => {
      const reduced = prefersReducedMotion()

      if (intro.current < 1) {
        intro.current = reduced ? 1 : Math.min(1, intro.current + 1 / 70)
      }

      const wide =
        window.matchMedia(WIDE_QUERY).matches &&
        pointerType.current === "mouse"
      const targetShift =
        activeRef.current && wide ? (PANEL_WIDTH + 32) / 2 : 0
      shift.current += (targetShift - shift.current) * (reduced ? 1 : 0.12)

      const move = glide.current
      if (move) {
        const progress = reduced
          ? 1
          : Math.min(1, (now - move.started) / move.duration)
        const eased = easeOut(progress)
        yaw.current = move.fromYaw + (move.toYaw - move.fromYaw) * eased
        pitch.current = move.fromPitch + (move.toPitch - move.fromPitch) * eased
        if (progress >= 1) glide.current = null
      } else if (!drag.current?.moved) {
        const v = velocity.current
        yaw.current += v.yaw
        pitch.current = clamp(pitch.current + v.pitch, -MAX_PITCH, MAX_PITCH)
        v.yaw *= 0.94
        v.pitch *= 0.94
        if (Math.abs(v.yaw) < 0.0002) v.yaw = 0
        if (Math.abs(v.pitch) < 0.0002) v.pitch = 0

        const resting = !activeRef.current && !hovering.current && !reduced
        if (resting && v.yaw === 0) yaw.current += IDLE_SPIN
      }

      render()
    },
    [render]
  )

  const turnTo = useCallback((card: Card, duration = 900) => {
    const target = facing(card, yaw.current)
    velocity.current = { yaw: 0, pitch: 0 }
    glide.current = {
      fromYaw: yaw.current,
      fromPitch: pitch.current,
      toYaw: target.yaw,
      toPitch: target.pitch,
      started: performance.now(),
      duration,
    }
  }, [])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    /* Coming back from an artwork page (/explore?work=slug) lands with that
       work facing you. */
    const returningTo = new URLSearchParams(window.location.search).get("work")
    const card = returningTo
      ? cards.find((item) => item.primary && item.work.slug === returningTo)
      : undefined

    if (card) {
      const target = facing(card, yaw.current)
      yaw.current = target.yaw
      pitch.current = target.pitch
      /* Used once, then dropped from the address, so a later return to this
         page does not jump back to the same work. */
      window.history.replaceState(null, "", window.location.pathname)
    }
    /* Next keeps this page alive while other pages are open and runs this
       again on return. Only the first visit plays the opening. */
    if (hasMounted.current) intro.current = 1
    hasMounted.current = true

    /* Non-passive, so scrolling zooms instead of bouncing the page.
       Pinch-zoom (ctrl + wheel) is left to the browser. */
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return
      if ((event.target as HTMLElement).closest("[data-card-panel]")) return
      event.preventDefault()
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      zoom.current = clamp(
        zoom.current * Math.exp(-event.deltaY * scale * 0.0012),
        MIN_ZOOM,
        MAX_ZOOM
      )
    }

    const loop = (now: number) => {
      step(now)
      frame.current = requestAnimationFrame(loop)
    }

    stage.addEventListener("wheel", onWheel, { passive: false })
    frame.current = requestAnimationFrame(loop)

    return () => {
      stage.removeEventListener("wheel", onWheel)
      cancelAnimationFrame(frame.current)
    }
  }, [cards, step])

  /* ---------- Opening and closing a work ---------- */

  const closeActive = useCallback(() => setActive(null), [])

  /* Leaving the page hides it rather than discarding it, so an open panel
     or sheet would still be open on return. Close them on the way out. */
  useLayoutEffect(() => {
    return () => {
      setActive(null)
      setSheet(null)
      hovering.current = false
    }
  }, [])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setActive(null)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [active])

  const onCardClick = (card: Card) => {
    if (ignoreClick.current) return
    turnTo(card)

    const touch = pointerType.current !== "mouse"
    if (touch || !window.matchMedia(WIDE_QUERY).matches) {
      setActive(null)
      setSheet({ slug: card.work.slug, open: true })
      return
    }
    setShown(card.key)
    setActive((current) => (current === card.key ? null : card.key))
  }

  const onCardFocus = (card: Card, button: HTMLElement) => {
    if (!button.matches(":focus-visible")) return
    turnTo(card, 600)
  }

  /* ---------- Dragging ---------- */

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointerType.current = event.pointerType
    ignoreClick.current = false
    if (event.pointerType === "mouse" && event.button !== 0) return
    if ((event.target as HTMLElement).closest("[data-card-panel]")) return

    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      lastTime: event.timeStamp,
      moved: false,
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return

    if (!current.moved) {
      const distance = Math.hypot(
        event.clientX - current.startX,
        event.clientY - current.startY
      )
      if (distance < DRAG_THRESHOLD) return
      current.moved = true
      ignoreClick.current = true
      glide.current = null
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
    }

    const deltaX = event.clientX - current.lastX
    const deltaY = event.clientY - current.lastY
    const elapsed = Math.max(1, event.timeStamp - current.lastTime)
    const frames = elapsed / 16

    yaw.current += deltaX * DRAG_SPEED
    pitch.current = clamp(
      pitch.current - deltaY * DRAG_SPEED,
      -MAX_PITCH,
      MAX_PITCH
    )
    velocity.current = {
      yaw: (deltaX * DRAG_SPEED) / frames,
      pitch: (-deltaY * DRAG_SPEED) / frames,
    }

    current.lastX = event.clientX
    current.lastY = event.clientY
    current.lastTime = event.timeStamp
  }

  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    drag.current = null
    if (!current.moved) return
    setDragging(false)

    /* Let the globe coast, unless the pointer had already paused or the
       visitor has asked for reduced motion. */
    const paused = event.timeStamp - current.lastTime > 90
    if (paused || prefersReducedMotion()) {
      velocity.current = { yaw: 0, pitch: 0 }
    }
  }

  const onBackgroundClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (ignoreClick.current) return
    const target = event.target as HTMLElement
    if (target.closest("[data-card]") || target.closest("[data-card-panel]")) {
      return
    }
    closeActive()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.6 : 0.25
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    }
    const move = moves[event.key]
    if (!move) return
    event.preventDefault()
    const from = glide.current
      ? { yaw: glide.current.toYaw, pitch: glide.current.toPitch }
      : { yaw: yaw.current, pitch: pitch.current }
    velocity.current = { yaw: 0, pitch: 0 }
    glide.current = {
      fromYaw: yaw.current,
      fromPitch: pitch.current,
      toYaw: from.yaw + move[0],
      toPitch: clamp(from.pitch + move[1], -MAX_PITCH, MAX_PITCH),
      started: performance.now(),
      duration: 360,
    }
  }

  const resetView = () => {
    closeActive()
    zoom.current = 1
    velocity.current = { yaw: 0, pitch: 0 }
    glide.current = {
      fromYaw: yaw.current,
      fromPitch: pitch.current,
      toYaw: yaw.current + 0.8,
      toPitch: -0.18,
      started: performance.now(),
      duration: 900,
    }
  }

  const sheetWork = sheet
    ? works.find((work) => work.slug === sheet.slug)
    : undefined
  const panelWork = cards.find((card) => card.key === shown)?.work

  return (
    <div
      ref={stageRef}
      role="application"
      aria-label="Explore sphere. Drag or use the arrow keys to turn it, scroll to zoom."
      className={cn(
        "explore-stage relative isolate mt-(--bar) h-[calc(100dvh-var(--bar))] touch-none overflow-hidden overscroll-none select-none",
        dragging ? "cursor-grabbing" : "cursor-grab"
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClick={onBackgroundClick}
      onKeyDown={onKeyDown}
    >
      <div ref={sphereRef} className="absolute inset-0 md:left-(--rail)">
        {cards.map((card, index) => {
          const isActive = active === card.key
          const isHovered = hovered === card.key
          const dimmed = active !== null && !isActive

          return (
            <button
              key={card.key}
              ref={(element) => {
                cardRefs.current[index] = element
              }}
              type="button"
              data-card
              tabIndex={card.primary ? 0 : -1}
              aria-hidden={card.primary ? undefined : true}
              aria-expanded={card.primary ? isActive : undefined}
              aria-controls={card.primary ? "explore-panel" : undefined}
              aria-label={card.primary ? card.work.title : undefined}
              className="group absolute top-0 left-0 block cursor-pointer text-left opacity-0 outline-none will-change-transform"
              onClick={() => onCardClick(card)}
              onFocus={(event) => onCardFocus(card, event.currentTarget)}
              onPointerEnter={(event) => {
                if (event.pointerType !== "mouse" || drag.current?.moved) return
                hovering.current = true
                setHovered(card.key)
              }}
              onPointerLeave={() => {
                hovering.current = false
                setHovered((current) => (current === card.key ? null : current))
              }}
            >
              <span
                className={cn(
                  "relative block bg-[#f7f6f3] p-[5%] pb-[16%] shadow-[0_24px_60px_-20px_rgb(0_0_0/0.7)] transition-[scale,box-shadow] duration-500 ease-settle group-focus-visible:outline-2 group-focus-visible:outline-offset-4 group-focus-visible:outline-white",
                  isHovered &&
                    "scale-[1.06] shadow-[0_40px_90px_-24px_rgb(0_0_0/0.85)]",
                  isActive &&
                    "scale-[1.2] shadow-[0_40px_90px_-24px_rgb(0_0_0/0.85)]"
                )}
              >
                <Image
                  src={card.work.image.src}
                  alt=""
                  width={card.work.image.width}
                  height={card.work.image.height}
                  sizes="(min-width: 1280px) 340px, (min-width: 768px) 260px, 200px"
                  placeholder={card.work.image.blurDataURL ? "blur" : "empty"}
                  blurDataURL={card.work.image.blurDataURL}
                  draggable={false}
                  className="block h-auto w-full bg-muted"
                />
                <span className="absolute inset-x-[5%] bottom-0 flex h-[16%] items-center justify-between gap-2 overflow-hidden font-mono text-[0.5rem] tracking-[0.14em] text-foreground uppercase md:text-[0.5625rem]">
                  <span className="truncate">{card.work.title}</span>
                  {card.work.year && (
                    <span className="shrink-0 text-muted-foreground">
                      {card.work.year}
                    </span>
                  )}
                </span>
                <span
                  ref={(element) => {
                    shadeRefs.current[index] = element
                  }}
                  aria-hidden
                  className="pointer-events-none absolute inset-0 bg-[#0c0d0f]"
                />
                <span
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute inset-0 bg-[#0c0d0f] transition-opacity duration-500 ease-settle",
                    dimmed ? "opacity-60" : "opacity-0"
                  )}
                />
              </span>
            </button>
          )
        })}
      </div>

      {/* The details panel on wide screens. */}
      <div
        id="explore-panel"
        inert={!activeCard}
        className={cn(
          "absolute top-1/2 right-6 z-[2000] w-[364px] -translate-y-1/2 cursor-auto transition-[opacity,translate] duration-500 ease-settle select-text md:right-8",
          activeCard
            ? "translate-x-0 opacity-100"
            : "pointer-events-none translate-x-8 opacity-0"
        )}
      >
        {panelWork && (
          <div
            data-card-panel
            className="max-h-[min(34rem,calc(100dvh-8rem))] overflow-y-auto rounded-[0.75rem] bg-(--glass-raised) p-6 shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_30px_70px_-24px_rgb(0_0_0/0.6)] backdrop-blur-2xl backdrop-saturate-150"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                {panelWork.type && (
                  <p className="eyebrow text-muted-foreground">
                    {panelWork.type}
                  </p>
                )}
                <h2 className="text-xl leading-snug text-balance">
                  {panelWork.title}
                </h2>
                {panelWork.year && (
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {panelWork.year}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={closeActive}
                className={cn(quietLink, "shrink-0 cursor-pointer pt-1")}
              >
                Close
              </button>
            </div>

            <ArtworkDetails work={panelWork} className="mt-5" />

            <Link
              href={artworkHref(panelWork.slug, true)}
              className={cn(quietLink, "mt-6 inline-block")}
            >
              View work →
            </Link>
          </div>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[2000] pl-(--rail)">
        <div className="flex items-end justify-between gap-4 px-5 pb-5 md:px-8">
          <p className={chip}>
            <span className="md:hidden">Drag to turn · Tap a work</span>
            <span className="hidden md:inline">
              Drag to turn · Scroll to zoom · Click a work
            </span>
          </p>
          <button
            type="button"
            onClick={resetView}
            className={cn(
              chip,
              "pointer-events-auto cursor-pointer outline-none hover:bg-foreground hover:text-background focus-visible:bg-foreground focus-visible:text-background"
            )}
          >
            Reset view
          </button>
        </div>
      </div>

      <Sheet
        open={sheet?.open ?? false}
        onOpenChange={(isOpen) => {
          if (!isOpen) setSheet((value) => value && { ...value, open: false })
        }}
      >
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className="max-h-[88dvh] cursor-auto gap-0 overflow-y-auto rounded-t-[0.75rem] select-text"
        >
          {sheetWork && (
            <>
              {/* The whole image is shown, never cropped, and the top
                  padding keeps the Close button off it. */}
              <div className="flex justify-center bg-muted px-5 pt-13 pb-6">
                <Image
                  key={sheetWork.slug}
                  src={sheetWork.image.src}
                  alt=""
                  width={sheetWork.image.width}
                  height={sheetWork.image.height}
                  sizes="(min-width: 768px) 480px, 75vw"
                  placeholder={sheetWork.image.blurDataURL ? "blur" : "empty"}
                  blurDataURL={sheetWork.image.blurDataURL}
                  draggable={false}
                  className="h-auto max-h-[38dvh] w-auto max-w-full"
                />
              </div>
              <SheetClose
                className={cn(
                  chip,
                  "absolute top-3 right-3 cursor-pointer outline-none hover:bg-foreground hover:text-background focus-visible:bg-foreground focus-visible:text-background"
                )}
              >
                Close
              </SheetClose>

              <SheetHeader className="px-5 pt-5">
                <SheetTitle className="text-xl font-normal">
                  {sheetWork.title}
                </SheetTitle>
                <SheetDescription className="font-mono text-xs">
                  {[sheetWork.type, sheetWork.year].filter(Boolean).join(" · ") ||
                    "Artwork details"}
                </SheetDescription>
              </SheetHeader>
              <div className="px-5 pt-2 pb-8">
                <ArtworkDetails work={sheetWork} />
                <Link
                  href={artworkHref(sheetWork.slug, true)}
                  className={cn(quietLink, "mt-6 inline-block")}
                >
                  View work →
                </Link>
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
