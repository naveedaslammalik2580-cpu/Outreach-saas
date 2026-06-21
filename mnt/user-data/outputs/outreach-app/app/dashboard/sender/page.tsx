'use client';

import { useState } from 'react';
import styles from './sender.module.css';

export default function EmailSenderPage() {
  const [form, setForm] = useState({
    to: '',
    subject: '',
    body: '',
    from: localStorage.getItem('user') 
      ? JSON.parse(localStorage.getItem('user') || '{}').email 
      : 'you@yourdomain.com',
  });
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState('');

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!form.to || !form.subject || !form.body) {
      setMessage('All fields are required');
      return;
    }

    setSending(true);
    setMessage('');

    try {
      const token = localStorage.getItem('token');
      const response = await fetch('/api/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(form),
      });

      if (!response.ok) {
        throw new Error('Failed to send email');
      }

      setMessage('✓ Email sent with tracking enabled');
      setForm({ ...form, to: '', subject: '', body: '' });

      setTimeout(() => setMessage(''), 3000);
    } catch (error) {
      setMessage('✗ Failed to send email. Please try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>Email Sender</h1>
        <p className={styles.subtitle}>Send a tracked email with delivery & engagement metrics</p>
      </div>

      <form onSubmit={handleSend} className={styles.form}>
        <div className={styles.grid}>
          <div className={styles.card}>
            <div className={styles.formGroup}>
              <label className={styles.label}>From</label>
              <input
                type="email"
                name="from"
                value={form.from}
                disabled
                style={{ opacity: 0.6 }}
              />
            </div>

            <div className={styles.formGroup}>
              <label className={styles.label}>To</label>
              <input
                type="email"
                name="to"
                placeholder="recipient@company.com"
                value={form.to}
                onChange={handleChange}
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label className={styles.label}>Subject</label>
              <input
                type="text"
                name="subject"
                placeholder="Quick question about..."
                value={form.subject}
                onChange={handleChange}
                required
              />
            </div>

            <div className={styles.actions}>
              <button
                type="submit"
                className={styles.sendBtn}
                disabled={sending}
              >
                {sending ? 'Sending...' : '📧 Send with Tracking'}
              </button>
              <button
                type="button"
                className={styles.scheduleBtn}
                disabled={sending}
              >
                ⏰ Schedule
              </button>
            </div>
          </div>

          <div className={styles.card}>
            <div className={styles.formGroup} style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
              <label className={styles.label}>Body</label>
              <textarea
                name="body"
                placeholder="Hi {firstName},&#10;&#10;I noticed that..."
                value={form.body}
                onChange={handleChange}
                required
                style={{ minHeight: 200 }}
              />
            </div>

            <div className={styles.variables}>
              <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 12 }}>Template Variables</div>
              <code>{'{'}{'{firstName}'}{'}'}  {'{'}{'company}'}{'}'}  {'{'}{'lastName}'}{'}'}}</code>
            </div>
          </div>
        </div>

        {message && (
          <div className={`${styles.message} ${message.startsWith('✓') ? styles.success : styles.error}`}>
            {message}
          </div>
        )}
      </form>

      <div className={styles.features}>
        <h2 className={styles.featuresTitle}>Features</h2>
        <div className={styles.featureGrid}>
          <div className={styles.feature}>
            <div className={styles.featureIcon}>📊</div>
            <div className={styles.featureName}>Open Tracking</div>
            <div className={styles.featureDesc}>See when emails are opened</div>
          </div>

          <div className={styles.feature}>
            <div className={styles.featureIcon}>🔗</div>
            <div className={styles.featureName}>Link Tracking</div>
            <div className={styles.featureDesc}>Track clicks and engagement</div>
          </div>

          <div className={styles.feature}>
            <div className={styles.featureIcon}>⏰</div>
            <div className={styles.featureName}>Schedule Emails</div>
            <div className={styles.featureDesc}>Send at optimal times</div>
          </div>

          <div className={styles.feature}>
            <div className={styles.featureIcon}>📝</div>
            <div className={styles.featureName}>Email Templates</div>
            <div className={styles.featureDesc}>Pre-built templates available</div>
          </div>
        </div>
      </div>
    </div>
  );
}
