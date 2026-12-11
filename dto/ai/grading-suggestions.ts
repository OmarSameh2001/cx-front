// POST /ai/submissions/{id}/grading-suggestions (T2.10.25): suggested points
// with a reason for written answers and uploads. Nothing is saved: the grader
// accepts each one into their marks and saves them as usual.

export interface GradingSuggestionsRequest {
  // left out: the questions waiting for a grader
  field_ids?: number[];
}

export interface GradingSuggestion {
  field_id: number;
  // null: the AI couldn't judge it (an upload it can't read)
  points: number | null;
  max_points: number;
  reason: string;
}

export interface GradingSuggestionsResponse {
  suggestions: GradingSuggestion[];
}
