// An organisation's own answer list for picker questions (T2.10.10).
export interface LookupItem {
  code: string;
  en: string;
  ar?: string | null;
}

export interface LookupListSummary {
  id: number;
  name: string;
  item_count: number;
}

export interface LookupList {
  id: number;
  name: string;
  items: LookupItem[];
  created_at: string;
  updated_at: string;
}

export interface LookupListPayload {
  name: string;
  items: LookupItem[];
}
