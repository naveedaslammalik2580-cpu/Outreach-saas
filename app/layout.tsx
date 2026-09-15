import type { Metadata } from 'next'
import { Toaster } from 'react-hot-toast'
import { BrandProvider } from '@/lib/context/brand-context'
import { AuthProvider } from '@/lib/context/auth-context'
import { PendingDashboardShell } from '@/components/layout/PendingDashboardShell'
import { MockModeBanner } from '@/components/dev/MockModeBanner'
import './globals.css'

export const metadata: Metadata = {
  title: 'Outreach Dashboard',
  description: 'Professional email outreach management platform',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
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
                fontFamily: 'Syne, sans-serif',
                fontSize: '13px',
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
