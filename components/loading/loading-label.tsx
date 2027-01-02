import { Loader2 } from "lucide-react";

// "Loading..." with a spinner, so a page or panel waiting on the API looks
// busy rather than frozen. Takes the colours of where it sits.
export function LoadingLabel({ label }: { label: string }) {
    return (
        <span role="status" data-loading="" className="inline-flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {label}
        </span>
    );
}
