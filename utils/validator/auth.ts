// Each check returns the key of its message in messages/<locale>/validation.json
// (translate it with useTranslations("validation")), or undefined when valid.
export type ValidationKey = "emailRequired" | "emailInvalid" | "passwordRequired" | "passwordTooShort";

export const AuthValidator = {
    email(value: string): ValidationKey | undefined {
        if (!value.trim()) return "emailRequired";
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "emailInvalid";
    },

    password(value: string): ValidationKey | undefined {
        if (!value) return "passwordRequired";
        if (value.length < 8) return "passwordTooShort";
    },
};
