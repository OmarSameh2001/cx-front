/** Saves a file made or fetched in the browser to the person's downloads. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  // the download reads the link after the click: free it a moment later
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
