import { useEffect, useState } from 'react';
import { Button } from './Button';

/** How long the spinner may turn before we offer a reload. */
const SLOW_AFTER_MS = 8000;

/**
 * Full-screen "bijleer.school wordt geladen..." spinner. If loading hangs
 * (network trouble, a stuck login refresh), it no longer spins forever:
 * after 8 seconds it says so and offers a reload.
 */
export function AppLoading() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div className="min-h-screen bg-gray-50 flex items-center justify-center p-4">
      <div className="text-center max-w-sm">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-600 mx-auto mb-4"></div>
        <p className="text-gray-600">bijleer.school wordt geladen...</p>
        {slow && (
          <div className="mt-6" role="status">
            <p className="text-gray-600 mb-4">
              Dit duurt langer dan normaal. Controleer je internetverbinding en herlaad de pagina.
            </p>
            <Button onClick={() => window.location.reload()}>Pagina herladen</Button>
          </div>
        )}
      </div>
    </div>
  );
}
