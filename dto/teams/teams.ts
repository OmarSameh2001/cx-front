// The organisation's own Teams webhook: set, cleared and tested by an admin.
// The address itself is never returned, only a masked hint.
export interface TeamsSettings {
  configured: boolean;
  webhook_masked: string | null;
}

export interface TeamsCheck {
  ok: boolean;
  error: string | null;
}
