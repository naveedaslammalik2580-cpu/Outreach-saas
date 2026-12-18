'use client'

import { useEffect } from 'react'

/**
 * Homepage motion: scroll-reveal for `.home-reveal` sections (with staggered
 * cards) and count-up for `[data-count]` dashboard numbers. Renders nothing;
 * all styling lives in globals.css under the `home-` prefix. Honours
 * prefers-reduced-motion by revealing everything immediately.
 */
export function HomeMotion() {
  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const sections = Array.from(document.querySelectorAll<HTMLElement>('.home-reveal'))
    const counters = Array.from(document.querySelectorAll<HTMLElement>('[data-count]'))

    const finishCounters = () => {
      counters.forEach((el) => {
        el.textContent = el.dataset.count ?? el.textContent
      })
    }

    if (reduced) {
      sections.forEach((el) => el.classList.add('home-in'))
      finishCounters()
      return
    }

    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('home-in')
            io.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.12 },
    )
    sections.forEach((el) => io.observe(el))

    const timers = counters.map((el) => {
      const end = Number(el.dataset.count ?? 0)
      let n = 0
      const step = Math.max(1, Math.round(end / 36))
      return window.setInterval(() => {
        n += step
        if (n >= end) {
          n = end
          window.clearInterval(timers[counters.indexOf(el)])
        }
        el.textContent = String(n)
      }, 28)
    })

    return () => {
      io.disconnect()
      timers.forEach((t) => window.clearInterval(t))
    }
  }, [])

  return null
}
