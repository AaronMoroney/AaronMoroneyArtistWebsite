"use client"

import { useEffect } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"

import { artworkHref } from "@/components/artwork-origin"
import { cn } from "@/lib/utils"

type Sibling = { slug: string; title: string }

const control =
  "flex h-12 cursor-pointer items-center gap-2 px-4 font-mono text-xs tracking-[0.14em] uppercase outline-none transition-colors hover:bg-foreground hover:text-background focus-visible:bg-foreground focus-visible:text-background"

const SWIPE_DISTANCE = 60

/*
 * Shown on an artwork page entered from the Explore bloom: a bar that stays
 * on screen with the way back to the bloom and the previous / next work.
 * Esc goes back, the left and right arrow keys step through the works, and
 * on a touch screen a sideways swipe does the same.
 */
export function BloomControls({
  slug,
  previous,
  next,
  position,
  total,
}: {
  slug: string
  previous: Sibling
  next: Sibling
  position: number
  total: number
}) {
  const router = useRouter()
  const fromExplore = useSearchParams().get("from") === "explore"

  const bloomHref = `/explore?work=${slug}`
  const previousHref = artworkHref(previous.slug, true)
  const nextHref = artworkHref(next.slug, true)

  useEffect(() => {
    if (!fromExplore) return

    /* Leave keys alone while the visitor is typing or a menu is open. */
    const busy = (target: EventTarget | null) =>
      (target instanceof HTMLElement &&
        target.closest("input, textarea, select, [contenteditable]")) ||
      document.querySelector('.site-nav[data-open="true"]')

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (busy(event.target)) return
      const href =
        event.key === "Escape"
          ? bloomHref
          : event.key === "ArrowLeft"
            ? previousHref
            : event.key === "ArrowRight"
              ? nextHref
              : null
      if (!href) return
      event.preventDefault()
      router.push(href)
    }

    let start: { x: number; y: number } | null = null
    const onTouchStart = (event: TouchEvent) => {
      start =
        event.touches.length === 1 && !busy(event.target)
          ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
          : null
    }
    const onTouchEnd = (event: TouchEvent) => {
      if (!start) return
      const touch = event.changedTouches[0]
      const deltaX = touch.clientX - start.x
      const deltaY = touch.clientY - start.y
      start = null
      if (Math.abs(deltaX) < SWIPE_DISTANCE) return
      if (Math.abs(deltaY) > Math.abs(deltaX) * 0.6) return
      router.push(deltaX < 0 ? nextHref : previousHref)
    }

    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("touchstart", onTouchStart, { passive: true })
    window.addEventListener("touchend", onTouchEnd, { passive: true })
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("touchstart", onTouchStart)
      window.removeEventListener("touchend", onTouchEnd)
    }
  }, [fromExplore, router, bloomHref, previousHref, nextHref])

  if (!fromExplore) return null

  const count = (value: number) => String(value).padStart(2, "0")

  return (
    <>
      {/* Room at the end of the page, so the bar never hides the footer. */}
      <div aria-hidden className="h-20" />
      <nav
        aria-label="Explore"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-4 md:left-(--rail)"
      >
        <div
          className={cn(
            "pointer-events-auto flex items-stretch divide-x divide-(--hairline) overflow-hidden rounded-[0.75rem] bg-(--glass-raised)",
            "shadow-[0_0_0_1px_var(--hairline),0_24px_50px_-24px_rgb(26_27_31/0.4)] backdrop-blur-2xl backdrop-saturate-150"
          )}
        >
          <Link href={bloomHref} className={control}>
            <span aria-hidden>←</span> Bloom
          </Link>
          <Link
            href={previousHref}
            aria-label={`Previous work: ${previous.title}`}
            className={control}
          >
            <span aria-hidden>‹</span>
            <span className="hidden sm:inline">Prev</span>
          </Link>
          <span className="flex items-center px-3 font-mono text-xs tracking-[0.14em] text-muted-foreground tabular-nums">
            {count(position)} / {count(total)}
          </span>
          <Link
            href={nextHref}
            aria-label={`Next work: ${next.title}`}
            className={cn(control, "gap-3")}
          >
            <span className="hidden max-w-[12rem] truncate sm:inline">
              {next.title}
            </span>
            <span className="sm:hidden">Next</span>
            <span aria-hidden>›</span>
          </Link>
        </div>
      </nav>
    </>
  )
}
