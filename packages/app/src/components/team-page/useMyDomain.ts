import { useEffect, useState } from 'react';
import type { TeamApi } from '../../lib/team';

/** My verified own domain, or null (also on an older backend that cannot say). */
export function useMyDomain(api: Pick<TeamApi, 'myDomain'> | undefined): { address: string; host: string } | null {
  const [domain, setDomain] = useState<{ address: string; host: string } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() => api?.myDomain?.())
      .then((d) => live && setDomain(d ?? null))
      .catch(() => live && setDomain(null));
    return () => {
      live = false;
    };
  }, [api]);
  return domain;
}
