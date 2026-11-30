export interface LookupResult {
  id: number;
  name: string;
}

export interface UnitLookupResult extends LookupResult {
  type?: string | null;
}

export interface PersonLookupResult extends LookupResult {
  email: string;
  unit_name?: string | null;
}
