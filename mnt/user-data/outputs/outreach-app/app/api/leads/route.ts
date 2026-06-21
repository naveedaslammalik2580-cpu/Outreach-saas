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

    let leads;

    if (user.role === 'admin') {
      // Admin sees all leads
      leads = await prisma.lead.findMany({
        include: {
          owner: {
            select: { email: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
    } else {
      // User sees only their leads
      leads = await prisma.lead.findMany({
        where: { ownerId: user.id },
        include: {
          owner: {
            select: { email: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
    }

    return NextResponse.json(leads);
  } catch (error) {
    console.error('Error fetching leads:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}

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
    const { name, email, company, stage, score, tags } = body;

    const lead = await prisma.lead.create({
      data: {
        name,
        email,
        company,
        stage: stage || 'New',
        score: score || 50,
        tags: tags || [],
        ownerId: user.id, // Always assign to current user
      },
      include: {
        owner: {
          select: { email: true },
        },
      },
    });

    return NextResponse.json(lead, { status: 201 });
  } catch (error) {
    console.error('Error creating lead:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
