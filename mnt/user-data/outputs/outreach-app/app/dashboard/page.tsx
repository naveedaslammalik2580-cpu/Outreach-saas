'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import styles from './overview.module.css';

interface Metrics {
  sent: number;
  opened: number;
  replied: number;
  bounced: number;
  openRate: number;
  replyRate: number;
}

interface AdminMetrics {
  totalStats: Metrics;
  userMetrics: Array<Metrics & { email: string }>;
}

export default function OverviewPage() {
  const router = useRouter();
  const [metrics, setMetrics] = useState<Metrics | AdminMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<any>(null);

  useEffect(() => {
    const userData = localStorage.getItem('user');
    if (userData) {
      setUser(JSON.parse(userData));
    }
  }, []);

  useEffect(() => {
    const fetchMetrics = async () => {
      try {
        const token = localStorage.getItem('token');
        const response = await fetch('/api/metrics', {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (response.status === 401) {
          router.push('/login');
          return;
        }

        const data = await response.json();
        setMetrics(data);
      } catch (error) {
        console.error('Failed to fetch metrics:', error);
      } finally {
        setLoading(false);
      }
    };

    fetchMetrics();
  }, [router]);

  if (loading) {
    return <div className={styles.loading}>Loading...</div>;
  }

  const isAdmin = user?.role === 'admin';
  const stats = isAdmin ? (metrics as AdminMetrics)?.totalStats : (metrics as Metrics);

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>
          <span>out</span>reach dashboard
        </h1>
        <p className={styles.subtitle}>
          {isAdmin ? 'All team metrics' : 'Your email metrics'}
        </p>
      </div>

      {stats && (
        <div className={styles.statGrid}>
          <div className={styles.statCard}>
            <div className={styles.statLabel}>Emails Sent</div>
            <div className={styles.statValue}>{stats.sent}</div>
          </div>

          <div className={styles.statCard}>
            <div className={styles.statLabel}>Opened</div>
            <div className={styles.statValue}>{stats.opened}</div>
            <div className={styles.statSub}>{stats.openRate}% open rate</div>
          </div>

          <div className={styles.statCard}>
            <div className={styles.statLabel}>Replied</div>
            <div className={styles.statValue}>{stats.replied}</div>
            <div className={styles.statSub}>{stats.replyRate}% reply rate</div>
          </div>

          <div className={styles.statCard}>
            <div className={styles.statLabel}>Bounced</div>
            <div className={styles.statValue}>{stats.bounced}</div>
          </div>
        </div>
      )}

      {isAdmin && (metrics as AdminMetrics)?.userMetrics && (
        <div className={styles.section}>
          <h2 className={styles.sectionTitle}>Team Performance</h2>
          <div className={styles.table}>
            <table>
              <thead>
                <tr>
                  <th>User</th>
                  <th>Sent</th>
                  <th>Opened</th>
                  <th>Open Rate</th>
                  <th>Replied</th>
                  <th>Reply Rate</th>
                </tr>
              </thead>
              <tbody>
                {(metrics as AdminMetrics).userMetrics.map((metric) => (
                  <tr key={metric.email}>
                    <td style={{ fontFamily: 'var(--mono)', fontSize: '12px' }}>
                      {metric.email}
                    </td>
                    <td>{metric.sent}</td>
                    <td>{metric.opened}</td>
                    <td>{metric.openRate}%</td>
                    <td>{metric.replied}</td>
                    <td>{metric.replyRate}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!isAdmin && (
        <div className={styles.quickLinks}>
          <h2 className={styles.sectionTitle}>Quick Actions</h2>
          <div className={styles.links}>
            <a href="/dashboard/sender" className={styles.link}>
              📧 Send Email
            </a>
            <a href="/dashboard/metrics" className={styles.link}>
              📊 View Metrics
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
