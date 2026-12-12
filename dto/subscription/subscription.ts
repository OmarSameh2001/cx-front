// Where an organisation's subscription stands. `end` is its last day
// (inclusive, UTC; null means no end); `days_left` counts down to that day
// (0 on it, negative once expired; null without an end).
export type SubscriptionStatus = {
  end: string | null;
  expired: boolean;
  days_left: number | null;
};

// the plan an organisation is on
export type PlanSummary = {
  id: number;
  name: string;
  benefits: string | null;
};

// a plan in the platform's catalogue (platform admins)
export type Plan = PlanSummary & {
  // how many organisations are on it
  organisations: number;
};

export type PlanInput = {
  name: string;
  benefits?: string | null;
};
