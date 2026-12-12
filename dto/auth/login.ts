import { Permission } from "../permission/permissions";
import type { SubscriptionStatus } from "../subscription/subscription";

export type UserResponse = {
  id: number;
  organisation_id: number;
  first_name: string;
  last_name: string;
  email: string;
  role_id: number;
  role: string;
  unit_id: number;
  assigned_unit_ids: number[];
  permissions: string[];
  // organisation admin (holds the system role) and platform admin flags
  is_admin?: boolean;
  is_platform_admin?: boolean;
  // the language saved on the account (null: not chosen yet)
  locale?: string | null;
  // where the organisation's subscription stands
  subscription?: SubscriptionStatus | null;
};

export type LoginResponse = {
  user: UserResponse;
};
