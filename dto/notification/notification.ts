export type NotificationChannel = "in_app" | "email" | "sms" | "whatsapp" | "slack" | "teams";

export interface NotificationItem {
  id: number;
  template: string;
  title: string;
  body: string;
  // relative to the app, e.g. /form/12
  link: string | null;
  created_at: string;
  read_at: string | null;
}

export interface NotificationPage {
  items: NotificationItem[];
  // pass as before_id for the next page; null on the last one
  next_before_id: number | null;
  unread: number;
}

export interface MarkedRead {
  marked: number;
  unread: number;
}

export interface ChannelInfo {
  channel: NotificationChannel;
  enabled: boolean;
  providers: string[];
  available: string[];
}

export interface ChannelResult {
  channel: NotificationChannel;
  status: "sent" | "failed" | "queued" | "skipped";
  provider: string | null;
  detail: string | null;
}
