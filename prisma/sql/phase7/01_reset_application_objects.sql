-- Phase 7 preparation only. NOT EXECUTED in Phase 6B.
-- Run inventory and obtain explicit approval before this destructive script.
-- Refuses nonempty application tables or ANY Prisma migration history.
-- A single RESTRICT drop permits dependencies inside this explicit list, but
-- fails on external dependants. No CASCADE, schema drop, function drop, extension
-- change, or Supabase-managed object is authorized by this file.
BEGIN;
DO $$
DECLARE t text; n bigint;
BEGIN
  FOREACH t IN ARRAY ARRAY['Workspace', 'User', 'Brand', 'BrandMembership', 'SenderAccount', 'EmailTemplate', 'Lead', 'Campaign', 'CampaignLead', 'EmailLog', 'FollowUpSequence', 'FollowUp', 'ActivityLog', 'RefreshToken', 'EmailRetry', 'EmailDeadLetter', 'EmailUsage', 'EmailSuppression', 'LeadReply', 'WebhookLog', 'JobLock', 'RateLimit', 'OutreachBatch', 'BatchStep', 'BatchApproval', 'BatchRecipient', 'BatchRecipientStep', 'SendWorkItem', 'SenderDayUsage', 'Notification', 'LeadImportPreview', 'WebhookEvent', '_prisma_migrations'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      -- Prevent concurrent inserts between the emptiness check and DROP.
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', t);
      IF EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
        AND d.objid = to_regclass(format('public.%I', t)) AND d.deptype = 'e') THEN
        RAISE EXCEPTION 'Refusing extension-owned object: %', t;
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I', t) INTO n;
      IF n > 0 THEN RAISE EXCEPTION 'BLOCKED: % contains % rows; nothing was dropped', t, n; END IF;
    END IF;
  END LOOP;
END $$;

DROP TABLE IF EXISTS
  public."Workspace",
  public."User",
  public."Brand",
  public."BrandMembership",
  public."SenderAccount",
  public."EmailTemplate",
  public."Lead",
  public."Campaign",
  public."CampaignLead",
  public."EmailLog",
  public."FollowUpSequence",
  public."FollowUp",
  public."ActivityLog",
  public."RefreshToken",
  public."EmailRetry",
  public."EmailDeadLetter",
  public."EmailUsage",
  public."EmailSuppression",
  public."LeadReply",
  public."WebhookLog",
  public."JobLock",
  public."RateLimit",
  public."OutreachBatch",
  public."BatchStep",
  public."BatchApproval",
  public."BatchRecipient",
  public."BatchRecipientStep",
  public."SendWorkItem",
  public."SenderDayUsage",
  public."Notification",
  public."LeadImportPreview",
  public."WebhookEvent",
  public."_prisma_migrations"
RESTRICT;

DROP TYPE IF EXISTS public."Role" RESTRICT;
DROP TYPE IF EXISTS public."Plan" RESTRICT;
DROP TYPE IF EXISTS public."Stage" RESTRICT;
DROP TYPE IF EXISTS public."CampaignStatus" RESTRICT;
DROP TYPE IF EXISTS public."CampaignLeadStatus" RESTRICT;
DROP TYPE IF EXISTS public."EmailStatus" RESTRICT;
DROP TYPE IF EXISTS public."WarmupStatus" RESTRICT;
DROP TYPE IF EXISTS public."BrandStatus" RESTRICT;
DROP TYPE IF EXISTS public."LeadQualification" RESTRICT;
DROP TYPE IF EXISTS public."ReplySource" RESTRICT;
DROP TYPE IF EXISTS public."EmailSource" RESTRICT;
DROP TYPE IF EXISTS public."SendOutcome" RESTRICT;
DROP TYPE IF EXISTS public."BatchState" RESTRICT;
DROP TYPE IF EXISTS public."RecipientStepState" RESTRICT;
DROP TYPE IF EXISTS public."WorkItemState" RESTRICT;
COMMIT;
-- public.rls_auto_enable and every other function are deliberately untouched.
-- Their ownership and permissions must be inventoried by the Phase 7 operator.
