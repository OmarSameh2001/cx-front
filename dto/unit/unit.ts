// what a unit can be; a branch is a unit of type "branch" (T2.5.2)
export const UNIT_TYPES = ["company", "department", "team", "branch"] as const;
export type UnitType = (typeof UNIT_TYPES)[number];

export type UnitSummary = {
  id: number;
  name: string;
  type: string | null;
  is_active: boolean;
  organisation_id: number;
  parent_unit_id: number | null;
  head_employee_id: number | null;
  head_name: string | null;
  // where it is, for the map of branches: both or neither
  latitude: number | null;
  longitude: number | null;
};

export type UnitRead = {
  id: number;
  external_id: string | null;
  name: string;
  type: string | null;
  contact_info: string | null;
  is_active: boolean;
  organisation_id: number;
  parent_unit_id: number | null;
  head_employee_id: number | null;
  head_name: string | null;
  // where it is, for the map of branches: both or neither
  latitude: number | null;
  longitude: number | null;
};

export type UnitCreate = {
  name: string;
  organisation_id: number;
  type?: string | null;
  contact_info?: string | null;
  is_active?: boolean;
  parent_unit_id?: number | null;
  external_id?: string | null;
  head_employee_id?: number | null;
  latitude?: number | null;
  longitude?: number | null;
};

export type UnitUpdate = {
  name?: string;
  type?: string | null;
  contact_info?: string | null;
  is_active?: boolean;
  parent_unit_id?: number | null;
  external_id?: string | null;
  head_employee_id?: number | null;
  latitude?: number | null;
  longitude?: number | null;
};
