// FontAwesome class for a file attachment card, chosen from its extension.
// Shared by the composer rail and the persisted transcript.

export function attachmentIconClass(name: string): string {
  const extension = name.toLowerCase().split('.').pop() ?? '';
  if (['csv', 'tsv'].includes(extension)) return 'fa-solid fa-file-csv';
  if (['xls', 'xlsx'].includes(extension)) return 'fa-solid fa-file-excel';
  if (extension === 'pdf') return 'fa-solid fa-file-pdf';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'heic'].includes(extension)) return 'fa-solid fa-file-image';
  if (['zip', 'rar', '7z', 'gz', 'tar'].includes(extension)) return 'fa-solid fa-file-zipper';
  if (['doc', 'docx'].includes(extension)) return 'fa-solid fa-file-word';
  if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'json', 'md', 'txt', 'html', 'css', 'sql', 'sh', 'ps1', 'yaml', 'yml', 'xml'].includes(extension)) {
    return 'fa-solid fa-file-code';
  }
  return 'fa-solid fa-file-lines';
}
