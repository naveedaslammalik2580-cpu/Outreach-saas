import type { Metadata } from 'next'
import { Toaster } from 'react-hot-toast'
import { AuthProvider } from '@/lib/context/auth-context'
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
          {children}
          <MockModeBanner />
          <Toaster
            position="bottom-right"
            toastOptions={{
              style: {
                background: '#111118',
                color: '#f0f0f8',
                border: '1px solid rgba(255,255,255,0.12)',
                borderRadius: '10px',
                fontFamily: 'Syne, sans-serif',
                fontSize: '13px',
              },
              success: { iconTheme: { primary: '#10b981', secondary: '#111118' } },
              error: { iconTheme: { primary: '#ef4444', secondary: '#111118' } },
            }}
          />
        </AuthProvider>
      </body>
    </html>
  )
}
