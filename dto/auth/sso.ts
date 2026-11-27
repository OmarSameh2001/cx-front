// Sign-in with Google, Microsoft... (cx-api modules/sso)

export type SSOProvider = {
  name: string; // "google", "microsoft"
  label: string; // "Google"
};

export type SSOProvidersResponse = {
  providers: SSOProvider[];
};

// a Google / Microsoft account linked to the signed-in employee
export type LinkedIdentity = {
  id: number;
  provider: string;
  label: string;
  email: string | null;
  created_at: string;
  last_used_at: string | null;
};

export type SignInSettings = {
  // per provider; a provider not listed is enabled
  providers: Record<string, { enabled: boolean }>;
  allow_personal_accounts: boolean;
  link_by_email: boolean;
  allowed_email_domains: string[];
  trusted_microsoft_tenants: string[];
};

export type SignInSettingsResponse = SignInSettings & {
  available_providers: SSOProvider[];
};

// the error codes the sign-in pages are sent back with (?sso_error=...)
export const SSO_LOGIN_ERRORS = ["failed", "cancelled", "expired", "unavailable", "rate_limited"] as const;
export const SSO_LINK_ERRORS = ["link_failed", "in_use", "already_linked", "cancelled", "unavailable", "rate_limited"] as const;
