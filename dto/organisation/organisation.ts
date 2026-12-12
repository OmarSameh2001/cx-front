import type { PlanSummary, SubscriptionStatus } from "../subscription/subscription";

export type OrganisationSummary = {
  id: number;
  name: string;
  industry: string | null;
  subscription_end: string | null;
  subscription_plan_id: number | null;
  subscription?: SubscriptionStatus | null;
};

// the organisation's colours on its respondent pages (T2.10.16)
export type OrganisationBranding = {
  primary_color?: string | null;
  background_color?: string | null;
};

export type OrganisationRead = {
  id: number;
  external_id: string | null;
  name: string;
  // a short-lived link to the uploaded logo, else an external URL
  logo: string | null;
  logo_file_id: number | null;
  logo_thumb: string | null;
  industry: string | null;
  contact_info: string | null;
  subscription_end: string | null;
  subscription_plan_id: number | null;
  // the plan's name and benefits, and where the subscription stands
  subscription_plan?: PlanSummary | null;
  subscription?: SubscriptionStatus | null;
  branding: OrganisationBranding;
};

export type OrganisationCreate = {
  name: string;
  logo?: string | null;
  industry?: string | null;
  contact_info?: string | null;
  subscription_end?: string | null;
  subscription_plan_id?: number | null;
  external_id?: string | null;
};

export type OrganisationUpdate = Partial<OrganisationCreate> & {
  // an uploaded org_logo file; null removes the uploaded logo
  logo_file_id?: number | null;
  // replaces the colours; {} goes back to the app's own
  branding?: OrganisationBranding;
};
