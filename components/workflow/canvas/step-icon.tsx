import {
  Bell, ClipboardList, Clock, Flag, ListChecks, Split, UserCheck, Wand, Workflow, Zap, type LucideIcon,
} from "lucide-react";

import type { NodeType } from "@/dto/workflow/document";

const ICONS: Record<NodeType, LucideIcon> = {
  trigger: Zap,
  condition: Split,
  approval: UserCheck,
  task: ListChecks,
  form: ClipboardList,
  action: Wand,
  notify: Bell,
  wait: Clock,
  sub_workflow: Workflow,
  end: Flag,
};

export function StepIcon({ type, className = "h-4 w-4 shrink-0" }: { type: NodeType; className?: string }) {
  const Icon = ICONS[type];
  return <Icon className={className} aria-hidden="true" />;
}
