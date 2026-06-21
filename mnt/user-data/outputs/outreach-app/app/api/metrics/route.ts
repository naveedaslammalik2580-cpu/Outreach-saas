import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyAuth } from '@/lib/auth';

export async function GET(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    if (user.role === 'admin') {
      // Admin sees metrics for all users
      const allEmails = await prisma.emailLog.groupBy({
        by: ['userId'],
        _count: {
          id: true,
        },
        _sum: {
          opened: true,
          clicked: true,
          bounced: true,
        },
      });

      const metrics = await Promise.all(
        allEmails.map(async (email) => {
          const user = await prisma.user.findUnique({
            where: { id: email.userId },
          });
          const emailLogs = await prisma.emailLog.findMany({
            where: { userId: email.userId },
          });

          const sent = emailLogs.length;
          const opened = emailLogs.filter((e) => e.opened).length;
          const replied = emailLogs.filter((e) => e.clicked).length;
          const bounced = emailLogs.filter((e) => e.bounced).length;

          return {
            email: user?.email,
            sent,
            opened,
            replied,
            bounced,
            openRate: sent > 0 ? Math.round((opened / sent) * 100 * 10) / 10 : 0,
            replyRate: sent > 0 ? Math.round((replied / sent) * 100 * 10) / 10 : 0,
          };
        })
      );

      // Overall stats
      const allEmailLogs = await prisma.emailLog.findMany();
      const totalStats = {
        sent: allEmailLogs.length,
        opened: allEmailLogs.filter((e) => e.opened).length,
        replied: allEmailLogs.filter((e) => e.clicked).length,
        bounced: allEmailLogs.filter((e) => e.bounced).length,
        openRate: allEmailLogs.length > 0 
          ? Math.round((allEmailLogs.filter((e) => e.opened).length / allEmailLogs.length) * 100 * 10) / 10
          : 0,
        replyRate: allEmailLogs.length > 0
          ? Math.round((allEmailLogs.filter((e) => e.clicked).length / allEmailLogs.length) * 100 * 10) / 10
          : 0,
      };

      return NextResponse.json({
        totalStats,
        userMetrics: metrics,
      });
    } else {
      // User sees only their metrics
      const userEmails = await prisma.emailLog.findMany({
        where: { userId: user.id },
      });

      const sent = userEmails.length;
      const opened = userEmails.filter((e) => e.opened).length;
      const replied = userEmails.filter((e) => e.clicked).length;
      const bounced = userEmails.filter((e) => e.bounced).length;

      const metrics = {
        sent,
        opened,
        replied,
        bounced,
        openRate: sent > 0 ? Math.round((opened / sent) * 100 * 10) / 10 : 0,
        replyRate: sent > 0 ? Math.round((replied / sent) * 100 * 10) / 10 : 0,
      };

      return NextResponse.json(metrics);
    }
  } catch (error) {
    console.error('Error fetching metrics:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
