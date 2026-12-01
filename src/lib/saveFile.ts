import { downloadInApp, isNativeApp } from './nativeApp';

/** Save a text file: a normal download in a browser, the share sheet inside the Nazad POS app. */
export async function saveTextFile(filename: string, mimeType: string, content: string): Promise<void> {
  if (isNativeApp()) return downloadInApp(filename, mimeType, content);
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
