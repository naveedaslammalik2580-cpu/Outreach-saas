import type { Metadata } from 'next'
import { Suspense } from 'react'
import { pageMetadata } from '@/lib/marketing/metadata'

import LoginForm from './LoginForm'
export const metadata: Metadata = pageMetadata({
  title: 'Log in — Tetramagnet',
  description: 'Log in to your Tetramagnet workspace.',
  path: '/login',
})

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  )
}
