// Data retention (T2.10.24): what an organisation does with old responses.
export type RetentionAction = "delete" | "anonymise";

export interface RetentionSettings {
  // null keeps responses for ever
  retention_days: number | null;
  retention_action: RetentionAction;
}
