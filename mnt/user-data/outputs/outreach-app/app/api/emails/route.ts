import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { verifyAuth } from '@/lib/auth';

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const { to, from, subject, body: emailBody } = body;

    if (!to || !subject || !emailBody) {
      return NextResponse.json(
        { error: 'Missing required fields' },
        { status: 400 }
      );
    }

    // Create email log record for tracking
    const emailLog = await prisma.emailLog.create({
      data: {
        to,
        from,
        subject,
        body: emailBody,
        userId: user.id,
      },
    });

    // In a real application, you would send the email here using a service like SendGrid, Mailgun, etc.
    // For now, we're just logging it
    console.log(`Email sent from ${from} to ${to} with subject "${subject}"`);

    return NextResponse.json(
      {
        success: true,
        message: 'Email sent with tracking enabled',
        emailId: emailLog.id,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('Error sending email:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
