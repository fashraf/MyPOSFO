import { clientHeaders } from './clientCode';
import { DATA_SOURCE } from '@/config/env';

/* Only the browser-only demo keeps the logo locally; with a server (hybrid or api) it is always saved on the server. */
const LOCAL_ONLY = DATA_SOURCE === 'mock';
import { api } from './apiClient';
import { companyService } from './companyService';

/**
 * The business logo: uploaded on Company profile, shown on the sign-in screen, the menu and receipts.
 * Stored on the server as a small image (PNG/JPG/WebP, resized in the browser to 256 px). Everyone listening is told
 * when it changes, so it updates everywhere at once.
 */
type Listener = (url: string | null) => void;
const listeners = new Set<Listener>();
let current: string | null | undefined;
let loading: Promise<string | null> | null = null;

const MOCK_KEY = 'pos.logo';

async function read(): Promise<string | null> {
  if (LOCAL_ONLY) {
    try {
      const saved = localStorage.getItem(MOCK_KEY);
      if (saved) return saved;
    } catch {
      /* private mode */
    }
    try {
      return (await companyService.get()).logoUrl ?? null;
    } catch {
      return null;
    }
  }
  try {
    /* Anonymous on purpose: the sign-in screen shows the logo before anyone signs in. */
    const res = await fetch('/api/business/logo', { cache: 'no-cache', headers: clientHeaders('/api/business/logo') });
    if (res.status !== 200) return null;
    return URL.createObjectURL(await res.blob());
  } catch {
    return null;
  }
}

export const logoService = {
  get(): Promise<string | null> {
    if (current !== undefined) return Promise.resolve(current);
    loading ??= read().then((url) => {
      current = url;
      loading = null;
      return url;
    });
    return loading;
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /** Save a data URL (or null to remove). */
  async save(dataUrl: string | null): Promise<void> {
    if (LOCAL_ONLY) {
      try {
        if (dataUrl) localStorage.setItem(MOCK_KEY, dataUrl);
        else localStorage.removeItem(MOCK_KEY);
      } catch {
        /* private mode */
      }
    } else {
      await api.put('/api/business/logo', { dataUrl });
    }
    current = dataUrl;
    listeners.forEach((listener) => listener(dataUrl));
  },
};

/** Read an image file, shrink it to fit 256×256 and return a PNG/WebP data URL (no SVG: it could carry a script). */
export async function fileToLogo(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('type');
  if (file.size > 5 * 1024 * 1024) throw new Error('size');
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const webp = canvas.toDataURL('image/webp', 0.9);
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
}

/** The business name, for showing beside the logo before sign-in. */
export async function businessName(): Promise<{ nameEn: string; nameAr: string } | null> {
  try {
    if (LOCAL_ONLY) {
      const c = await companyService.get();
      return { nameEn: c.nameEn, nameAr: c.nameAr };
    }
    const res = await fetch('/api/business/brand', { headers: clientHeaders('/api/business/brand') });
    if (!res.ok) return null;
    const d = (await res.json()) as { nameEn?: string; nameAr?: string };
    return d.nameEn || d.nameAr ? { nameEn: d.nameEn ?? '', nameAr: d.nameAr ?? d.nameEn ?? '' } : null;
  } catch {
    return null;
  }
}
