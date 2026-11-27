@AGENTS.md

# cx-front

## Project rules
- "Read the relevant guide" applies only when using a Next.js API: routing, layouts, server components, data fetching, caching, proxy, metadata, images or fonts. Plain React components, state and styling don't need it.
- Colours come only from app/globals.css, through bg-background, bg-card, bg-muted, text-foreground, text-muted-foreground, border-border, bg-primary with text-primary-foreground, text-destructive, and hover:bg-accent. No raw gray, white, black or blue classes, and no `dark:` classes: the theme colours switch by themselves.
- Every button and link has a hover. While its action runs it's disabled and shows a spinner (Loader2) or a "Saving…" label. Loading pages and panels use `<LoadingLabel>`.
- Never use alert or confirm; use utils/toaster. A destructive action asks with showConfirmToast, then shows showLoadingToast followed by showLoadingSuccess or showLoadingError.
- Every piece of text goes in messages/<locale>/<category>.json in both en and ar.
- API calls go through a service in services/ that extends HttpService.
- Pages work on mobile, and tables scroll sideways.
