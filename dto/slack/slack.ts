// The organisation's own Slack webhook: set, cleared and tested by an admin.
// The address itself is never returned, only a masked hint.
export interface SlackSettings {
  configured: boolean;
  webhook_masked: string | null;
}

export interface SlackCheck {
  ok: boolean;
  error: string | null;
}
