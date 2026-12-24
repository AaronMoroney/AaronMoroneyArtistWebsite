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
import { useRouter } from "next/navigation"

import { artworkHref } from "@/components/artwork-origin"
import type { Artwork } from "@/lib/content"
import { cn } from "@/lib/utils"

/* With only a handful of works the bloom looks sparse, so works repeat
   until there are at least this many cards. */
const MIN_CARDS = 26
const DRAG_THRESHOLD = 5
const DRAG_SPEED = 0.006
const IDLE_SPIN = 0.0014
const MAX_PITCH = 1.45

/* The camera sits this many bloom radii from the centre. Below 1 it is
   inside the bloom, among the works. */
const START_DISTANCE = 3.4
const MIN_DISTANCE = 0.35
const MAX_DISTANCE = 6
/* Lens strength: a card at the centre of the bloom is drawn at
   FOCAL / distance times its base size. */
const FOCAL = 3.4
/* Cards closer to the camera than FADE start to fade, and are gone by NEAR. */
const NEAR = 0.3
const FADE = 0.75

const ENTER_DISTANCE = 2.1
const ENTER_DURATION = 700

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
  "bg-(--glass-raised) px-3 py-1.5 font-mono text-[0.6875rem] tracking-[0.14em] uppercase shadow-[0_0_0_1px_var(--hairline)] backdrop-blur-md"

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
 * The Explore bloom: every work hangs on a slowly turning globe.
 *
 * Drag or swipe (or use the arrow keys) to turn it. Scroll, or pinch on a
 * touch screen or trackpad, to move the camera in and out along the Z axis,
 * right through the works. Clicking or tapping a work flies into it and
 * opens its page.
 */
export function ExploreCanvas({ works }: { works: Artwork[] }) {
  const router = useRouter()
  const [cards] = useState(() => buildCards(works))

  const stageRef = useRef<HTMLDivElement>(null)
  const bloomRef = useRef<HTMLDivElement>(null)
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([])
  const shadeRefs = useRef<(HTMLSpanElement | null)[]>([])

  const yaw = useRef(0.4)
  const pitch = useRef(-0.18)
  const velocity = useRef({ yaw: 0, pitch: 0 })
  const distance = useRef(START_DISTANCE)
  const targetDistance = useRef(START_DISTANCE)
  const intro = useRef(0)
  const glide = useRef<Glide | null>(null)
  const drag = useRef<Drag | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ gap: number; distance: number } | null>(null)
  const hovering = useRef(false)
  const entering = useRef(false)
  const ignoreClick = useRef(false)
  const frame = useRef(0)
  const enterTimer = useRef(0)
  const hasMounted = useRef(false)

  const [entered, setEntered] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  /* ---------- Drawing ---------- */

  const render = useCallback(() => {
    const bloom = bloomRef.current
    if (!bloom) return

    const width = bloom.clientWidth
    const height = bloom.clientHeight
    const short = Math.min(width, height)
    const radius = short * 0.36 * easeOut(intro.current)
    const base = short * 0.1
    const camera = distance.current
    const centreX = width / 2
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

      /* How far the card is in front of the camera, in bloom radii. */
      const ahead = camera - z2
      const near = clamp((ahead - NEAR) / (FADE - NEAR), 0, 1)
      if (near === 0) {
        element.style.visibility = "hidden"
        return
      }

      const scale = FOCAL / ahead
      const left = centreX + x1 * radius * scale
      const top = centreY + y2 * radius * scale

      element.style.visibility = "visible"
      element.style.pointerEvents = near < 0.5 ? "none" : ""
      /* Sized rather than scaled, so works stay sharp up close. */
      element.style.width = `${base * card.size * scale}px`
      element.style.transform = `translate3d(${left}px, ${top}px, 0) translate(-50%, -50%)`
      element.style.zIndex = String(Math.round(10000 - ahead * 1000))
      element.style.opacity = String(clamp(intro.current * 2, 0, 1) * near)

      /* Works further from the camera recede into the white. */
      const shade = shadeRefs.current[index]
      if (shade) {
        const nearest = Math.max(camera - 1, FADE)
        shade.style.opacity = String(clamp((ahead - nearest) / 2, 0, 1) * 0.7)
      }
    })
  }, [cards])

  const step = useCallback(
    (now: number) => {
      const reduced = prefersReducedMotion()

      if (intro.current < 1) {
        intro.current = reduced ? 1 : Math.min(1, intro.current + 1 / 70)
      }

      distance.current +=
        (targetDistance.current - distance.current) * (reduced ? 1 : 0.14)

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

        const resting =
          !entering.current && !hovering.current && !pinch.current && !reduced
        if (resting && v.yaw === 0) yaw.current += IDLE_SPIN
      }

      render()
    },
    [render]
  )

  const turnTo = useCallback((card: Card, duration: number) => {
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

  const zoomBy = (factor: number) => {
    targetDistance.current = clamp(
      targetDistance.current * factor,
      MIN_DISTANCE,
      MAX_DISTANCE
    )
  }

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
       again on return. Only the first visit plays the opening, and a
       return pulls the camera back out of the work it flew into. */
    if (hasMounted.current) intro.current = 1
    hasMounted.current = true
    entering.current = false
    targetDistance.current = START_DISTANCE

    /* Scrolling moves the camera along the Z axis. A trackpad pinch
       arrives as ctrl + wheel, and zooms the same way rather than zooming
       the page. */
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (entering.current) return
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
      const speed = event.ctrlKey ? 0.01 : 0.0006
      targetDistance.current = clamp(
        targetDistance.current * Math.exp(event.deltaY * scale * speed),
        MIN_DISTANCE,
        MAX_DISTANCE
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
      window.clearTimeout(enterTimer.current)
    }
  }, [cards, step])

  /* Leaving the page hides it rather than discarding it. Reset what the
     visit changed, so the bloom is whole again on return. */
  useLayoutEffect(() => {
    const active = pointers.current
    return () => {
      setEntered(null)
      setHovered(null)
      setDragging(false)
      hovering.current = false
      drag.current = null
      pinch.current = null
      active.clear()
    }
  }, [])

  /* ---------- Entering a work ---------- */

  const enter = (card: Card) => {
    if (ignoreClick.current || entering.current) return
    const href = artworkHref(card.work.slug, true)

    if (prefersReducedMotion()) {
      router.push(href)
      return
    }

    router.prefetch(href)
    entering.current = true
    setEntered(card.key)
    turnTo(card, ENTER_DURATION)
    targetDistance.current = ENTER_DISTANCE
    enterTimer.current = window.setTimeout(
      () => router.push(href),
      ENTER_DURATION
    )
  }

  /* ---------- Dragging and pinching ---------- */

  const pinchGap = () => {
    const [a, b] = [...pointers.current.values()]
    return Math.hypot(a.x - b.x, a.y - b.y)
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    ignoreClick.current = false
    if (event.pointerType === "mouse" && event.button !== 0) return
    if (entering.current) return

    pointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    })

    if (pointers.current.size === 2) {
      /* A second finger turns the drag into a pinch. */
      drag.current = null
      ignoreClick.current = true
      glide.current = null
      velocity.current = { yaw: 0, pitch: 0 }
      pinch.current = { gap: pinchGap(), distance: targetDistance.current }
      return
    }
    if (pointers.current.size > 2) return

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
    if (pointers.current.has(event.pointerId)) {
      pointers.current.set(event.pointerId, {
        x: event.clientX,
        y: event.clientY,
      })
    }

    if (pinch.current && pointers.current.size === 2) {
      const gap = Math.max(1, pinchGap())
      /* Fingers apart moves the camera in. */
      targetDistance.current = clamp(
        pinch.current.distance * (pinch.current.gap / gap),
        MIN_DISTANCE,
        MAX_DISTANCE
      )
      return
    }

    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return

    if (!current.moved) {
      const moved = Math.hypot(
        event.clientX - current.startX,
        event.clientY - current.startY
      )
      if (moved < DRAG_THRESHOLD) return
      current.moved = true
      ignoreClick.current = true
      glide.current = null
      event.currentTarget.setPointerCapture(event.pointerId)
      setDragging(true)
    }

    const deltaX = event.clientX - current.lastX
    const deltaY = event.clientY - current.lastY
    const frames = Math.max(1, event.timeStamp - current.lastTime) / 16
    /* Turn more gently when the camera is close in. */
    const speed = DRAG_SPEED * clamp(distance.current / START_DISTANCE, 0.35, 1)

    yaw.current += deltaX * speed
    pitch.current = clamp(pitch.current - deltaY * speed, -MAX_PITCH, MAX_PITCH)
    velocity.current = {
      yaw: (deltaX * speed) / frames,
      pitch: (-deltaY * speed) / frames,
    }

    current.lastX = event.clientX
    current.lastY = event.clientY
    current.lastTime = event.timeStamp
  }

  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(event.pointerId)
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null
      return
    }

    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) return
    drag.current = null
    if (!current.moved) return
    setDragging(false)

    /* Let the bloom coast, unless the pointer had already paused or the
       visitor has asked for reduced motion. */
    const paused = event.timeStamp - current.lastTime > 90
    if (paused || prefersReducedMotion()) {
      velocity.current = { yaw: 0, pitch: 0 }
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (entering.current) return
    if (event.key === "+" || event.key === "=") {
      zoomBy(0.8)
      return
    }
    if (event.key === "-" || event.key === "_") {
      zoomBy(1.25)
      return
    }

    const turn = event.shiftKey ? 0.6 : 0.25
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-turn, 0],
      ArrowRight: [turn, 0],
      ArrowUp: [0, turn],
      ArrowDown: [0, -turn],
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
    if (entering.current) return
    targetDistance.current = START_DISTANCE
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

  return (
    <div
      ref={stageRef}
      role="application"
      aria-label="Explore bloom. Drag or use the arrow keys to turn it, scroll or pinch to zoom, and choose a work to open it."
      className={cn(
        "relative isolate mt-(--bar) h-[calc(100dvh-var(--bar))] touch-none overflow-hidden overscroll-none bg-background select-none",
        dragging ? "cursor-grabbing" : "cursor-grab"
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
    >
      <div ref={bloomRef} className="absolute inset-0 md:left-(--rail)">
        {cards.map((card, index) => {
          const isEntered = entered === card.key
          const isHovered = hovered === card.key

          return (
            <button
              key={card.key}
              ref={(element) => {
                cardRefs.current[index] = element
              }}
              type="button"
              tabIndex={card.primary ? 0 : -1}
              aria-hidden={card.primary ? undefined : true}
              aria-label={card.primary ? `Open ${card.work.title}` : undefined}
              className="group invisible absolute top-0 left-0 block cursor-pointer opacity-0 outline-none"
              onClick={() => enter(card)}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) {
                  turnTo(card, 600)
                }
              }}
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
                  "relative block shadow-[0_18px_40px_-20px_rgb(26_27_31/0.45)] transition-[scale,opacity,box-shadow] duration-500 ease-settle group-focus-visible:outline-2 group-focus-visible:outline-offset-4 group-focus-visible:outline-foreground",
                  isHovered &&
                    "scale-[1.06] shadow-[0_30px_60px_-24px_rgb(26_27_31/0.55)]",
                  entered && !isEntered && "opacity-0"
                )}
              >
                <Image
                  src={card.work.image.src}
                  alt=""
                  width={card.work.image.width}
                  height={card.work.image.height}
                  sizes="(min-width: 768px) 720px, 480px"
                  placeholder={card.work.image.blurDataURL ? "blur" : "empty"}
                  blurDataURL={card.work.image.blurDataURL}
                  draggable={false}
                  className="block h-auto w-full bg-muted"
                />
                <span
                  ref={(element) => {
                    shadeRefs.current[index] = element
                  }}
                  aria-hidden
                  className="pointer-events-none absolute inset-0 bg-background"
                />
              </span>
            </button>
          )
        })}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[20000] pl-(--rail)">
        <div className="flex items-end justify-between gap-4 px-5 pb-5 md:px-8">
          <p className={chip}>
            <span className="md:hidden">Swipe · Pinch to zoom · Tap a work</span>
            <span className="hidden md:inline">
              Drag to turn · Scroll to zoom · Click a work to enter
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
    </div>
  )
}
