'use client'

import { useEffect, useState } from 'react'

/** Keep previews and past-time validation current while the editor stays open. */
export function useScheduleClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}
