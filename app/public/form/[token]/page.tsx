"use client";

import { use } from "react";

import { FormLanguageProvider } from "@/components/form/answer/form-language";
import { PublicFormView } from "@/components/form/answer/public-form-view";

export default function PublicFormPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = use(params);
  return (
    <FormLanguageProvider>
      <PublicFormView token={token} />
    </FormLanguageProvider>
  );
}
