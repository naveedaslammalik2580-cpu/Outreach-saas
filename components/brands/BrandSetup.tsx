import Link from 'next/link'
import { useAuth } from '@/lib/context/auth-context'

export function BrandSetup() {
  const { isAdmin } = useAuth()
  return (
    <span className="text-sm text-muted">
      {isAdmin ? (
        <>You need an active brand. <Link className="font-medium text-accent underline" href="/settings?tab=brands">Create or restore a brand</Link></>
      ) : 'Ask your workspace admin to assign you to an active brand.'}
    </span>
  )
}
