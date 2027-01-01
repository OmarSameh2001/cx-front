import toast from "react-hot-toast";
import { CheckCircle, AlertCircle, Info, AlertTriangle, X } from "lucide-react";
import { useTranslations } from "next-intl";

// Toasts render inside the app's NextIntlClientProvider (the <Toaster> is in
// the layout), so their fixed words come from messages/<locale>/common.json.
type ToastWord =
  | "success" | "error" | "info" | "warning" | "confirmTitle" | "confirmMessage"
  | "confirm" | "cancel" | "loading" | "failed" | "dismiss";

function Word({ k }: { k: ToastWord }) {
  const t = useTranslations("common.toast");
  return <>{t(k)}</>;
}

function DismissLabel() {
  const t = useTranslations("common.toast");
  return <span className="sr-only">{t("dismiss")}</span>;
}

export const showSuccessToast = (message: string, duration: number = 4000) => {
  toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-green-500/20 flex items-center justify-center">
          <CheckCircle size={18} className="dark:text-white text-black" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm"><Word k="success" /></p>
          <p className="text-sm opacity-90">{message}</p>
        </div>
        <button
          className="flex-shrink-0 hover:opacity-70 transition-opacity"
          onClick={() => toast.dismiss(t.id)}
        >
          <X size={16} className="dark:text-white text-black" />
          <DismissLabel />
        </button>
      </div>
    ),
    { duration }
  );
};

export const showErrorToast = (message: string, duration: number = 5000) => {
  toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-red-500/20 flex items-center justify-center">
          <AlertCircle size={18} className="dark:text-white text-black" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm"><Word k="error" /></p>
          <p className="text-sm opacity-90">{message}</p>
        </div>
        <button
          className="flex-shrink-0 hover:opacity-70 transition-opacity"
          onClick={() => toast.dismiss(t.id)}
        >
          <X size={16} className="dark:text-white text-black" />
          <DismissLabel />
        </button>
      </div>
    ),
    { duration }
  );
};

export const showInfoToast = (message: string, duration: number = 4000) => {
  toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-blue-500/20 flex items-center justify-center">
          <Info size={18} className="dark:text-white text-black" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm"><Word k="info" /></p>
          <p className="text-sm opacity-90">{message}</p>
        </div>
        <button
          className="flex-shrink-0 hover:opacity-70 transition-opacity"
          onClick={() => toast.dismiss(t.id)}
        >
          <X size={16} className="dark:text-white text-black" />
          <DismissLabel />
        </button>
      </div>
    ),
    { duration }
  );
};

export const showWarningToast = (message: string, duration: number = 4500) => {
  toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-yellow-500/20 flex items-center justify-center">
          <AlertTriangle size={18} className="dark:text-white text-black" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm"><Word k="warning" /></p>
          <p className="text-sm opacity-90">{message}</p>
        </div>
        <button
          className="flex-shrink-0 hover:opacity-70 transition-opacity"
          onClick={() => toast.dismiss(t.id)}
        >
          <X size={16} className="dark:text-white text-black" />
          <DismissLabel />
        </button>
      </div>
    ),
    { duration }
  );
};

interface ConfirmToastOptions {
  message?: string;
  title?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
  confirmText?: string;
  cancelText?: string;
  // for a question asked in answer to another's, whose toast is still leaving
  id?: string;
}

const CONFIRM_TOAST_ID = "confirm";

export const showConfirmToast = ({
  message,
  title,
  onConfirm,
  onCancel,
  confirmText,
  cancelText,
  id = CONFIRM_TOAST_ID,
}: ConfirmToastOptions): string => {
  const toastId = toast.custom(
    (t) => (
      <div
        role="alertdialog"
        aria-modal="false"
        aria-label={title}
        className={`flex flex-col gap-3 px-4 py-3 rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div>
          <p className="font-semibold text-sm">{title ?? <Word k="confirmTitle" />}</p>
          <p className="text-sm opacity-90 mt-1">{message ?? <Word k="confirmMessage" />}</p>
        </div>
        <div className="flex gap-2 justify-end">
          <button
            className="px-4 py-2 rounded-md text-sm font-medium border border-border bg-background text-foreground transition-colors cursor-pointer hover:bg-accent"
            onClick={() => {
              toast.dismiss(toastId);
              onCancel?.();
            }}
          >
            {cancelText ?? <Word k="cancel" />}
          </button>
          <button
            className="px-4 py-2 rounded-md text-sm font-medium bg-primary text-primary-foreground transition-colors cursor-pointer hover:bg-primary/90"
            onClick={() => {
              toast.dismiss(toastId);
              onConfirm?.();
            }}
          >
            {confirmText ?? <Word k="confirm" />}
          </button>
        </div>
      </div>
    ),
    // one question at a time: asking again replaces it
    { duration: 100000, id }
  );
  return toastId;
};

export const showLoadingToast = (message?: string): string => {
  return toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-5 h-5 border-2 border-black dark:border-white border-t-transparent dark:border-t-transparent rounded-full animate-spin"></div>
        <div className="flex-1 min-w-0">
          <p className="text-sm opacity-90">{message || <Word k="loading" />}</p>
        </div>
      </div>
    ),
    { duration: Number.POSITIVE_INFINITY }
  );
};

export const showLoadingSuccess = (
  toastId: string,
  message: string,
  duration: number = 2000
) => {
  toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-green-500/20 flex items-center justify-center">
          <CheckCircle size={18} className="dark:text-white text-black" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm"><Word k="success" /></p>
          <p className="text-sm opacity-90">{message}</p>
        </div>
        <button
          className="flex-shrink-0 hover:opacity-70 transition-opacity"
          onClick={() => toast.dismiss(t.id)}
        >
          <X size={16} className="dark:text-white text-black" />
          <DismissLabel />
        </button>
      </div>
    ),
    { id: toastId, duration }
  );
};

export const showLoadingError = (
  toastId: string,
  message?: string,
  duration: number = 3000
) => {
  toast.custom(
    (t) => (
      <div
        className={`flex items-center gap-3 px-4 py-3 z-[9999] rounded-lg shadow-lg bg-gray-200 dark:bg-[#000000] dark:text-white text-black min-w-[300px] max-w-[500px] ${
          t.visible ? "animate-enter" : "animate-leave"
        }`}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-red-500/20 flex items-center justify-center">
          <AlertCircle size={18} className="dark:text-white text-black" />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm"><Word k="error" /></p>
          <p className="text-sm opacity-90">{message ?? <Word k="failed" />}</p>
        </div>
        <button
          className="flex-shrink-0 hover:opacity-70 transition-opacity"
          onClick={() => toast.dismiss(t.id)}
        >
          <X size={16} className="dark:text-white text-black" />
          <DismissLabel />
        </button>
      </div>
    ),
    { id: toastId, duration }
  );
};
