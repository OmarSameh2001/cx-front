/* eslint-disable @typescript-eslint/no-explicit-any */

// A message whose key is only known at run time (an audit action or a field
// name sent by the API), with the API's own words as the fallback, so
// something new on the server still shows before it is translated here.
export function translated(t: any, key: string, fallback: string): string {
  return t.has(key) ? t(key) : fallback;
}

// The locale for dates and numbers. Arabic keeps Latin digits (0-9), like the
// rest of the app's numbers.
export function formatLocale(locale: string): string {
  return locale === "ar" ? "ar-u-nu-latn" : locale;
}
