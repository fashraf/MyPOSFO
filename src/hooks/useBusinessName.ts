import { useEffect, useState } from 'react';
import { SERVER_CORE } from '@/config/env';
import { useDataVersion } from '@/services/dataVersion';
import { companyService } from '@/services/companyService';
import { tenantById } from '@/services/mock/tenants';

/** The business's name: from its own company profile when connected to a server (never a demo name), else the demo tenant. */
export function useBusinessName(tenantId: string | null | undefined): { nameAr: string; nameEn: string } | null {
  const version = useDataVersion('branches');
  const [own, setOwn] = useState<{ nameAr: string; nameEn: string } | null>(null);
  useEffect(() => {
    if (!SERVER_CORE) return;
    let alive = true;
    void companyService.get().then((c) => alive && setOwn({ nameAr: c.nameAr || c.nameEn, nameEn: c.nameEn || c.nameAr })).catch(() => undefined);
    return () => { alive = false; };
  }, [tenantId, version]);
  if (SERVER_CORE) return own;
  const demo = tenantById(tenantId);
  return demo ? { nameAr: demo.nameAr, nameEn: demo.nameEn } : null;
}
