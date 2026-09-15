import type { Metadata } from 'next'
import { Inter } from 'next/font/google'
import { Toaster } from 'react-hot-toast'
import { BrandProvider } from '@/lib/context/brand-context'
import { AuthProvider } from '@/lib/context/auth-context'
import { PendingDashboardShell } from '@/components/layout/PendingDashboardShell'
import { MockModeBanner } from '@/components/dev/MockModeBanner'
import './globals.css'

/**
 * Inter, the application typeface. `next/font` downloads it at build time and
 * serves it from this origin, so there is no request to Google at runtime and
 * no layout shift while it loads. Exposed as `--font-inter`, which Tailwind's
 * `font-sans` (the default) reads.
 */
const inter = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-inter' })

export const metadata: Metadata = {
  title: 'Outreach Dashboard',
  description: 'Professional email outreach management platform',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="font-sans text-sm">
        <AuthProvider>
          <BrandProvider pendingShell={<PendingDashboardShell />}>{children}</BrandProvider>
          <MockModeBanner />
          <Toaster
            position="bottom-right"
            toastOptions={{
              style: {
                background: 'rgb(var(--color-bg2))',
                color: 'rgb(var(--color-ink))',
                border: '1px solid rgb(var(--color-border))',
                borderRadius: '10px',
                fontFamily: 'inherit',
                fontSize: '14px',
              },
              success: { iconTheme: { primary: 'rgb(var(--color-success))', secondary: 'rgb(var(--color-bg2))' } },
              error: { iconTheme: { primary: 'rgb(var(--color-danger))', secondary: 'rgb(var(--color-bg2))' } },
            }}
          />
        </AuthProvider>
      </body>
    </html>
  )
}
