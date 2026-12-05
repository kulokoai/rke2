/** Pull the first image off a paste or drop. Text on the clipboard is ignored. */
export function imageFileFromClipboard(data: DataTransfer | null): File | null {
  if (!data) return null;
  const items = data.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) return file;
      }
    }
  }
  const files = data.files;
  if (files) {
    for (let i = 0; i < files.length; i++) {
      if (files[i].type.startsWith("image/")) return files[i];
    }
  }
  return null;
}
