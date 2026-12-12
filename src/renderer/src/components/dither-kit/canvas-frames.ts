import type { RefObject } from "react"

export type FrameRequest = RefObject<(() => void) | null>

/**
 * Coalesce context updates. A paint requests another frame only while animating.
 * Once settled, hidden or offscreen, the chart holds no pending frame.
 */
export function bindCanvasFrames(
  canvas: HTMLCanvasElement,
  wake: FrameRequest,
  draw: (now: number) => boolean | undefined,
) {
  let frame: number | undefined
  let disposed = false
  let visible = typeof IntersectionObserver === "undefined"

  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }

  function request() {
    if (disposed || !visible || document.hidden) {
      cancel()
      return
    }
    if (frame === undefined) frame = requestAnimationFrame(paint)
  }

  function paint(now: number) {
    frame = undefined
    if (!disposed && visible && !document.hidden && draw(now)) request()
  }

  const observer = visible ? undefined : new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting
    request()
  })
  observer?.observe(canvas)
  wake.current = request
  document.addEventListener("visibilitychange", request)
  request()

  return () => {
    disposed = true
    cancel()
    wake.current = null
    observer?.disconnect()
    document.removeEventListener("visibilitychange", request)
  }
}
