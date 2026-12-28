// The organisation's own Slack webhook: set, cleared and tested by an admin.
// The address itself is never returned, only a masked hint.
export interface SlackSettings {
  configured: boolean;
  webhook_masked: string | null;
  // whether the server really sends on the Slack channel; a test goes out either way
  channel_on?: boolean;
}

export interface SlackCheck {
  ok: boolean;
  error: string | null;
}
