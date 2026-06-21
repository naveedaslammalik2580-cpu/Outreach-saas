'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import styles from './dashboard.module.css';

interface User {
  id: string;
  email: string;
  role: 'admin' | 'user';
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('');

  useEffect(() => {
    const userStr = localStorage.getItem('user');
    const token = localStorage.getItem('token');

    if (!token || !userStr) {
      router.push('/login');
      return;
    }

    try {
      const userData = JSON.parse(userStr);
      setUser(userData);
      setLoading(false);
    } catch {
      router.push('/login');
    }
  }, [router]);

  const handleLogout = () => {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    router.push('/login');
  };

  if (loading) {
    return (
      <div className={styles.loadingContainer}>
        <div className={styles.spinner}></div>
        <p>Loading...</p>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  const adminNav = [
    { id: 'overview', label: 'Overview', href: '/dashboard' },
    { id: 'pipeline', label: 'Pipeline', href: '/dashboard/pipeline' },
    { id: 'leads', label: 'Leads', href: '/dashboard/leads' },
    { id: 'metrics', label: 'Metrics', href: '/dashboard/metrics' },
    { id: 'followup', label: 'Follow-ups', href: '/dashboard/followup' },
    { id: 'sender', label: 'Send Email', href: '/dashboard/sender' },
  ];

  const userNav = [
    { id: 'sender', label: 'Send Email', href: '/dashboard/sender' },
    { id: 'metrics', label: 'My Metrics', href: '/dashboard/metrics' },
  ];

  const navItems = user.role === 'admin' ? adminNav : userNav;

  return (
    <div className={styles.app}>
      <aside className={styles.sidebar}>
        <div className={styles.logo}>
          out<span className={styles.accent}>reach</span>
          <span className={styles.badge}>{user.role}</span>
        </div>

        <nav className={styles.nav}>
          {navItems.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              className={styles.navItem}
              onClick={() => setActiveTab(item.id)}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className={styles.userInfo}>
          <div className={styles.userEmail}>{user.email}</div>
          <div className={styles.userRole}>
            {user.role === 'admin' ? 'Administrator' : 'User Account'}
          </div>
          <button className={styles.logoutBtn} onClick={handleLogout}>
            Logout
          </button>
        </div>
      </aside>

      <main className={styles.main}>
        {children}
      </main>
    </div>
  );
}
