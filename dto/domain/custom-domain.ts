// An organisation's own domain for its public form links (T2.10.17).
export interface DnsRecord {
  type: string;
  name: string;
  value: string;
}

export interface CustomDomain {
  id: number;
  hostname: string;
  status: "pending" | "verified";
  records: DnsRecord[];
  created_at: string;
  checked_at: string | null;
  verified_at: string | null;
}
