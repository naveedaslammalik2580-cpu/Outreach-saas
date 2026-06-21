# Outreach Dashboard — New User Setup Guide

**Version:** 1.0  
**Applies to:** Outreach Dashboard (Next.js 14, JWT Auth)  
**Audience:** New team members being added to an existing workspace

---

## Table of Contents

1. [How You Get Added to the System](#1-how-you-get-added-to-the-system)
2. [How to Log In for the First Time](#2-how-to-log-in-for-the-first-time)
3. [What You See After Login](#3-what-you-see-after-login)
4. [What You Can Do as a Regular User](#4-what-you-can-do-as-a-regular-user)
5. [What You Cannot Do as a Regular User](#5-what-you-cannot-do-as-a-regular-user)
6. [Step-by-Step: How to Add Your First Lead](#6-step-by-step-how-to-add-your-first-lead)
7. [Step-by-Step: How to Send Your First Email](#7-step-by-step-how-to-send-your-first-email)
8. [Step-by-Step: How to Create a Follow-up](#8-step-by-step-how-to-create-a-follow-up)
9. [Understanding Your Personal Dashboard](#9-understanding-your-personal-dashboard)
10. [Frequently Asked Questions](#10-frequently-asked-questions)

---

## 1. How You Get Added to the System

You **do not register yourself**. Unlike many other apps, you cannot create your own account. Here is how it works:

1. Your workspace admin creates your account in the Settings area
2. The admin gives you your **email address** and a **temporary password** (in person, by message, or by email)
3. You go to the login page and sign in with those credentials
4. You should change your password as soon as possible after your first login (use "Forgot password?" on the login page to set a new one)

> **Did not receive your credentials?**  
> Contact your admin — they have your login email and the password they set for you.

---

## 2. How to Log In for the First Time

1. Open your browser and go to the app URL your admin gave you  
   (For example: `https://yourcompany.outreach.app` or `http://localhost:3000`)
2. You will see the landing page. Click **Login** or go directly to the `/login` page
3. Enter:
   - **Email** — the email address your admin registered for you
   - **Password** — the temporary password your admin gave you
4. Click **Sign In**
5. You will be taken to your personal dashboard

### Change Your Password Right Away

Your admin set a temporary password for you. Change it immediately:

1. On the login page, click **"Forgot password?"**
2. Enter your email address
3. Check your inbox for a password reset email
4. Click the link in the email and set a new password you will remember
5. Log in again with your new password

> **Note:** The reset link expires after 1 hour. If it expires, repeat the steps above.

### Email Verification Banner

After first login, you may see a yellow banner saying your email is not yet verified. 

- Check your inbox for a verification email that was sent when your account was created
- Click the "Verify Email" link in that email
- The banner will disappear once verified
- **You can still use the app without verifying** — verification is just recommended

---

## 3. What You See After Login

After logging in you land on your **personal Dashboard** at `/dashboard`.

### Your Dashboard Shows

**Six metric cards at the top:**

| Card | What It Shows |
|---|---|
| Total Leads | Number of leads you have added |
| Emails Sent | Number of emails you have sent |
| Open Rate % | Percentage of your emails that were opened by recipients |
| Reply Rate % | Percentage of your emails that received a reply |
| Follow-ups Due | Number of follow-ups scheduled for today or earlier |
| Follow-ups Overdue | Number of overdue follow-ups (shown in red — take action on these) |

**Leads by Stage chart (middle of page):**  
A horizontal bar chart showing how your leads are spread across the five pipeline stages.  
This only counts **your own leads** — not your teammates' leads.

**What you do NOT see (unlike admin):**
- No "Total Users" card
- No "Bounce Rate" card  
- No "Top Performer" card
- No team-wide statistics

### Left Sidebar Navigation

You will see these links in the sidebar:

- **Dashboard** — your personal overview (you are here now)
- **Leads** — manage your leads
- **Campaigns** — create and manage your email campaigns
- **Templates** — view and create email templates
- **Sender Accounts** — view available sender accounts (read only)
- **Follow-ups** — your scheduled follow-up reminders
- **Activity** — your personal action history
- *(Settings is NOT shown to regular users)*
- *(Replies is NOT shown to regular users)*

---

## 4. What You Can Do as a Regular User

Here is a full list of everything you are allowed to do:

### Leads
- Add new leads (manually one at a time, or import from CSV)
- View, search, and filter **your own leads**
- Edit any lead you created (update name, company, stage, notes, etc.)
- Delete any lead you created
- Move leads between pipeline stages (NEW → CONTACTED → REPLIED → MEETING → CLOSED)
- Send individual emails to your leads
- Mark a lead as replied / mark reply as handled
- Import leads from a CSV file (up to 500 at a time)

### Campaigns
- Create new campaigns
- View and manage **your own campaigns**
- Edit your campaigns (name, subject, body, daily limit)
- Change campaign status: DRAFT → ACTIVE → PAUSED → COMPLETED
- Add leads to your campaigns
- Manually trigger a campaign send
- Delete your campaigns

### Email Templates
- View **all templates** in the workspace (including templates created by other team members and the admin)
- Create your own templates
- Edit templates you created
- Delete templates you created
- Use any template when sending an email or building a campaign

### Follow-ups
- Create follow-up reminders for your leads
- View **your own follow-ups** (pending and completed)
- Mark follow-ups as done
- Delete follow-ups you created
- Send an email directly from a follow-up reminder

### Activity Log
- View **your own actions** in the activity log
- See a history of every lead you created, every email you sent, every campaign you ran

---

## 5. What You Cannot Do as a Regular User

The following features are restricted to **admin users only**:

| Feature | Why It Is Restricted |
|---|---|
| **See other team members' leads** | Each user's leads are private to them unless you are admin |
| **See other team members' campaigns** | Same reason — campaigns are private to their owner |
| **See other team members' follow-ups** | Same reason |
| **See team-wide activity log** | Admin sees all actions; you see only your own |
| **Access the Settings page** | Settings controls workspace config and team membership — admin only |
| **Add or remove team members** | Only admin can manage who has access |
| **Access the Replies inbox** | The `/replies` page is only available to admins |
| **Read reply text from leads** | The full reply body is visible to admins only |
| **Create or edit sender accounts** | You can view sender accounts but cannot create or delete them |
| **Change email provider settings** | This is a workspace-level setting (admin only) |
| **Manually trigger background jobs** | Admin-only feature |
| **View admin metrics** (Total Users, Bounce Rate, Top Performer) | These are workspace-wide metrics, admin only |

> **What if you need admin access?**  
> Contact your workspace admin and ask them to change your role to ADMIN.

---

## 6. Step-by-Step: How to Add Your First Lead

1. Click **Leads** in the left sidebar
2. Click the **"+ New Lead"** button (top right of the page)
3. A form will appear. Fill in:
   - **First Name** — required
   - **Last Name** — required
   - **Email** — required (must be a valid email, and must not already exist in the workspace)
   - **Company** — required
   - **Phone** — optional
   - **Stage** — optional, defaults to NEW
   - **Notes** — optional, any relevant context about this person
4. Click **Save** (or **"Add Lead"**)
5. The lead now appears in your leads table with stage **NEW**

**Next step:** Send them an email (see Section 7 below) or add them to a campaign.

---

## 7. Step-by-Step: How to Send Your First Email

### Option A — Send a One-Off Email to a Single Lead

1. Go to **Leads** in the sidebar
2. Find the lead you want to email
3. Click the **"Send Email"** button on their row (envelope icon)
4. The Send Email modal opens:
   - **To** — automatically filled with the lead's email
   - **From** — select a sender account from the dropdown (these are set up by your admin)
   - **Subject** — type your email subject line
   - **Body** — type your email message
   - **Use Template** — optionally click this to select a pre-written template
5. Click **Send**

The email is sent immediately. The lead's stage will automatically update to **CONTACTED** (if it was NEW before).

### Option B — Send a Campaign to Multiple Leads

Use campaigns when you want to send the same email to many leads at once (personalised per lead).

**Step 1 — Create your campaign:**
1. Click **Campaigns** in the sidebar
2. Click **"+ New Campaign"**
3. Fill in:
   - **Campaign Name** — your own label, just for reference (e.g., "March SaaS Outreach")
   - **Subject Line** — the email subject leads will see (you can use `{{firstName}}` etc.)
   - **Body** — your email content. Use variables to personalise it (see table below)
   - **From Email** — which email address to send from
   - **Daily Limit** — max emails per day (default: 50)
4. Click **Save** — campaign is created in **DRAFT** status

**Template variables you can use:**
- `{{firstName}}` — lead's first name
- `{{company}}` — lead's company
- `{{senderName}}` — your name (the sender)

**Example subject:** `Hi {{firstName}}, quick question about {{company}}`

**Step 2 — Add leads to your campaign:**
1. Open the campaign by clicking on it
2. Find the "Add Leads" section
3. Select the leads you want to include

**Step 3 — Activate the campaign:**
1. Change the status from DRAFT to **ACTIVE**
2. The campaign will automatically send emails every few minutes (background scheduler)
3. Or click **"Send"** to send manually right now

---

## 8. Step-by-Step: How to Create a Follow-up

Follow-ups are reminders to contact a lead again on a specific date.

1. Click **Follow-ups** in the left sidebar
2. Click **"+ New"** (or "Add Follow-up")
3. Fill in:
   - **Lead** — select which lead this follow-up is for (dropdown list of your leads)
   - **Scheduled Date** — pick the date and time you want to be reminded
   - **Note** — optional note to remind yourself why you are following up
4. Click **Save**

The follow-up now appears in the **Pending** tab on the Follow-ups page.

### When the Follow-up is Due

On the scheduled date, the follow-up will:
- Appear at the top of your Pending list
- Show "Due now" or "Overdue by X days" (in red if past due)

From the follow-up item, you can:
- Click **"Send Email"** — opens the email modal to contact the lead
- Click **"Mark as Done"** — marks it complete and moves it to the Completed tab
- Click **"Delete"** — removes the follow-up (if you no longer need it)

### Automatic Follow-ups from Campaigns

If your campaign has a "Follow-up Days" setting (e.g., 3 days), the system will automatically create a follow-up reminder for each lead 3 days after the initial campaign email is sent. These appear in your Follow-ups list just like manually created ones.

---

## 9. Understanding Your Personal Dashboard

Your dashboard tracks only **your own activity** — it does not show team statistics.

### Reading the Stage Chart

The "Leads by Stage" chart shows how many of your leads are in each stage:

```
NEW         [====================] 40  (53%)
CONTACTED   [============        ] 20  (27%)
REPLIED     [====                ]  8  (11%)
MEETING     [==                  ]  5   (7%)
CLOSED      [=                   ]  2   (3%)
```

A healthy pipeline should have most leads in CONTACTED, with some moving to REPLIED and MEETING. If almost all your leads are stuck in NEW, it means you have not been sending emails yet. If many are in CONTACTED but not REPLIED, your emails may need better subject lines or content.

### Understanding Open Rate and Reply Rate

**Open Rate %** = (Number of opened emails ÷ Total emails sent) × 100

A good open rate is around 20-40%. If yours is below 15%:
- Try a more personalised or attention-grabbing subject line
- Check that your emails are not going to spam (ask your admin to check the sender account warmup status)

**Reply Rate %** = (Number of replied emails ÷ Total emails sent) × 100

A good reply rate is around 5-15%. If yours is below 5%:
- Make your email shorter and more direct
- Ask one clear question at the end of your email
- Personalise the message more (use `{{firstName}}`, `{{company}}` variables)

### Follow-up Cards (Red = Urgent)

- **Follow-ups Due** (blue number) — scheduled for today or earlier, not yet done
- **Follow-ups Overdue** (red number) — past their scheduled date — act on these first

Click either card to go directly to the Follow-ups page.

---

## 10. Frequently Asked Questions

**Q: Can I see what my teammates are doing?**  
A: No. As a regular user you can only see your own leads, campaigns, and activity. Only the admin can see the full workspace.

**Q: Can I use email templates created by someone else?**  
A: Yes. All templates in the workspace are visible and usable by everyone. You can view and use any template, but you can only edit or delete templates you created yourself.

**Q: I sent an email but it is not showing in my leads. What happened?**  
A: The email send is logged in the system. Check your Activity log (`/activity`) to see if the send was recorded. If it shows "FAILED", there may be an issue with the sender account — contact your admin.

**Q: How do I know if a lead opened or replied to my email?**  
A: The system tracks this automatically (via email webhooks):
- If a lead **opens** your email, their email log updates to OPENED
- If a lead **replies**, a green "Replied" badge appears next to their name in the Leads table
- Your dashboard Open Rate and Reply Rate stats update accordingly

**Q: Why can I see sender accounts but cannot add or edit them?**  
A: Sender accounts are managed by the admin to ensure the team uses approved, properly configured email accounts. If you need a new sender account set up, ask your admin.

**Q: What does "unsubscribed" mean on a lead?**  
A: If a lead clicks the unsubscribe link at the bottom of one of your emails, they are automatically marked as unsubscribed. The system will stop sending any emails to them, and they will not receive future campaigns. This is to comply with email best practices and legal requirements.

**Q: Can I delete a lead that someone else added?**  
A: No. You can only delete leads that you created. If you need a lead removed that belongs to someone else, ask your admin.

**Q: My password does not work. What do I do?**  
A: Go to the login page, click "Forgot password?", enter your email address, and follow the reset link in the email. If you do not receive the email within a few minutes, check your spam folder. If it still does not arrive, contact your admin to confirm your email address is correct in the system.

**Q: Can I change my own role from USER to ADMIN?**  
A: No. Only an existing admin can change your role. Ask your admin if you need elevated access.

**Q: How many leads can I import at once?**  
A: Up to 500 leads per CSV file. If you have more, split them into multiple files and import each one separately.

**Q: Will my teammates see the emails I send to leads?**  
A: Regular users cannot see each other's emails. The admin can see all email logs. Your email activity is visible in the workspace Activity log, which only the admin can view in full.

---

## Quick Reference Card

| Task | Where to Go | How |
|---|---|---|
| Add a lead | Leads → + New Lead | Fill form, click Save |
| Import leads | Leads → Import CSV | Upload CSV, map columns, confirm |
| Send an email | Leads → Send Email button | Fill modal, click Send |
| Create a campaign | Campaigns → + New Campaign | Fill form, save, activate |
| Create a template | Templates → + New Template | Fill form, use `{{variables}}` |
| Schedule a follow-up | Follow-ups → + New | Pick lead + date, save |
| Mark follow-up done | Follow-ups → Mark as Done button | Click done on the item |
| Check your stats | Dashboard | View metric cards |
| Change your password | Login page → Forgot password | Reset via email link |
| View your history | Activity | Scroll through log |

---

*If you have a question not covered in this guide, contact your workspace administrator.*
