import { Heart, Star, ThumbsUp, type LucideIcon } from "lucide-react";

import type { RatingIcon } from "@/dto/form/question-config";

// How a rating question's levels look (T2.10.8); the points are the same.
const ICONS: Record<RatingIcon, LucideIcon> = { star: Star, heart: Heart, thumb: ThumbsUp };

export function ratingIcon(icon: string | null | undefined): LucideIcon {
  return ICONS[icon as RatingIcon] ?? Star;
}
